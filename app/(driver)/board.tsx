import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import { useRouter } from 'expo-router';
import { night as n } from '../../src/brand';
import { errorMessage } from '../../src/core/format';
import { supabase } from '../../src/lib/supabase';
import { dollars, isSample, lockReason, rideTags, sampleBoard, sortBoard, type BoardRow } from '../../src/core/board';

// The driver-first ride board: exact net pay and $/mile on every card, best $/mile first.
// Neighborhoods only; street addresses are released after Accept. No acceptance rate.
// Drivers who aren't approved yet (or face an empty board) can open clearly labelled sample rides.
export default function Board() {
  const router = useRouter();
  const [rows, setRows] = useState<BoardRow[]>([]);
  const [online, setOnline] = useState(false);
  const [notReady, setNotReady] = useState(false);
  const [samples, setSamples] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    // Offline browse uses the phone's position; online, the server uses its own GPS fix.
    let pos: { lat?: number; lng?: number } = {};
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.granted) {
      const p = await Location.getLastKnownPositionAsync();
      if (p) pos = { lat: p.coords.latitude, lng: p.coords.longitude };
    }
    const [board, loc] = await Promise.all([
      supabase.rpc('ride_board', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null }),
      supabase.from('driver_locations').select('is_online').maybeSingle(),
    ]);
    setOnline(!!(loc.data as { is_online?: boolean } | null)?.is_online);
    setLoaded(true);
    if (board.error) {
      if (board.error.message.includes('NOT_ELIGIBLE')) { setNotReady(true); setSamples(true); setErr(null); }
      else setErr(errorMessage(board.error));
      return;
    }
    setNotReady(false);
    setErr(null);
    const list = sortBoard((board.data as BoardRow[]) ?? []);
    // "New" = appeared since the last refresh (nothing is new on the first load).
    const ids = new Set(list.map((r) => r.request_id));
    setFresh(seen.current ? new Set([...ids].filter((id) => !seen.current!.has(id))) : new Set());
    seen.current = ids;
    setRows(list);
  }, []);

  useEffect(() => {
    load();
    // Board pings carry no data; re-query on each one (plus a slow poll as a fallback).
    const channel = supabase.channel('ride-board').on('broadcast', { event: 'board_changed' }, load).subscribe();
    const timer = setInterval(load, 15000);
    return () => {
      clearInterval(timer);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const accept = async (r: BoardRow) => {
    if (isSample(r.request_id)) {
      Alert.alert('Sample ride', 'When you’re approved and online, Accept locks this ride in for you and shows the rider’s exact pickup address.');
      return;
    }
    setBusy(r.request_id);
    const { data, error } = await supabase.rpc('accept_ride_request', { p_request_id: r.request_id });
    setBusy(null);
    if (error) { Alert.alert('Could not accept', errorMessage(error)); load(); }
    else router.replace({ pathname: '/(driver)/trip/[id]', params: { id: data as string } });
  };

  const showing = samples ? sampleBoard() : rows;
  const takeable = showing.filter((r) => r.can_accept).length;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <StatusBar style="light" />
      <View style={s.head}>
        <Pressable onPress={() => router.back()} hitSlop={12}><Text style={s.back}>‹</Text></Pressable>
        <Text style={s.title}>Ride board</Text>
        <View style={[s.status, online && s.statusOn]}>
          <View style={[s.dot, online && s.dotOn]} />
          <Text style={[s.statusText, online && s.statusTextOn]}>{online ? 'Online' : 'Offline'}</Text>
        </View>
      </View>
      <Text style={s.lede}>
        {showing.length ? `${showing.length} ride${showing.length === 1 ? '' : 's'} · ${takeable} within reach · best $/mile first` : 'Best $/mile first. Accept within 5 miles.'}
      </Text>

      {samples && (
        <View style={s.note}>
          <Text style={s.noteText}>
            <Text style={s.noteBold}>Sample rides. </Text>
            {notReady ? 'Finish driver setup to see real riders near you. ' : ''}These show how the board works with real pricing; none of them are real riders.
          </Text>
          {!notReady && <Pressable onPress={() => setSamples(false)}><Text style={s.link}>Back to live rides</Text></Pressable>}
        </View>
      )}
      {err && <Text style={s.err}>{err}</Text>}

      <FlatList
        data={showing}
        keyExtractor={(r) => r.request_id}
        onRefresh={load}
        refreshing={false}
        contentContainerStyle={{ gap: 10, paddingBottom: 12 }}
        ListEmptyComponent={loaded && !samples ? (
          <View style={s.empty}>
            <Text style={s.emptyTitle}>No open rides nearby right now.</Text>
            <Text style={s.sub}>New offers pop in here the moment a rider posts one.</Text>
            <Pressable onPress={() => setSamples(true)}><Text style={s.link}>See sample rides</Text></Pressable>
          </View>
        ) : undefined}
        renderItem={({ item: r }) => {
          const lock = isSample(r.request_id) ? (r.can_accept ? null : `Get ${r.miles_to_unlock.toFixed(1)} mi closer to unlock`) : lockReason(r, online);
          const tags = rideTags(r, fresh.has(r.request_id));
          return (
            <View style={[s.card, !r.can_accept && s.locked]}>
              {tags.length > 0 && (
                <View style={s.tags}>
                  {tags.map((t) => (
                    <Text key={t} style={[s.pill, t === 'New' && s.pillNew, t === 'Raised' && s.pillUp, t.endsWith('tip') && s.pillTip]}>{t}</Text>
                  ))}
                </View>
              )}
              <Text style={[s.net, !r.can_accept && { color: n.sub }]}>
                {dollars(r.est_driver_net_cents)}
                <Text style={s.netSmall}>  net{r.cents_per_mile != null ? ` · $${r.cents_per_mile.toFixed(2)}/mi` : ''}</Text>
              </Text>
              <Text style={s.offer}>
                Rider offers {dollars(r.bid_cents)}
                {r.raised_from_cents != null && <Text style={s.strike}> {dollars(r.raised_from_cents)}</Text>}
                {r.tip_cents > 0 ? ` + ${dollars(r.tip_cents)} tip` : ''}
              </Text>
              <Text style={s.route}>{r.pickup_area} → {r.dropoff_area}</Text>
              <Text style={s.meta}>{r.est_miles} mi · {r.est_minutes} min · {r.pickup_miles} mi to pickup</Text>
              <Pressable
                disabled={!!lock || busy === r.request_id}
                onPress={() => accept(r)}
                style={({ pressed }) => [s.btn, !!lock && s.btnOff, pressed && { opacity: 0.85 }]}>
                <Text style={[s.btnText, !!lock && s.btnTextOff]}>{lock ?? (busy === r.request_id ? 'Accepting…' : 'Accept')}</Text>
              </Pressable>
            </View>
          );
        }}
      />
      <Text style={s.foot}>
        Net is what you keep: the offer minus card fees, insurance (pickup + trip miles) and the Crüz fee, plus any tip. Passing on a ride never counts against you.
      </Text>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: n.bg, paddingHorizontal: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 6 },
  back: { color: n.ink, fontSize: 34, lineHeight: 36, marginTop: -4 },
  title: { flex: 1, color: n.ink, fontSize: 24, fontWeight: '800', letterSpacing: -0.5 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: n.line2 },
  statusOn: { borderColor: 'rgba(60,207,158,0.4)', backgroundColor: 'rgba(60,207,158,0.08)' },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: n.mute },
  dotOn: { backgroundColor: n.teal },
  statusText: { color: n.sub, fontSize: 13, fontWeight: '600' },
  statusTextOn: { color: n.teal },
  lede: { color: n.mute, fontSize: 13, marginTop: 6, marginBottom: 12 },
  note: { backgroundColor: n.amberSoft, borderColor: 'rgba(255,183,3,0.3)', borderWidth: 1, borderRadius: 14, padding: 12, gap: 6, marginBottom: 10 },
  noteText: { color: n.ink, fontSize: 13, lineHeight: 18 },
  noteBold: { fontWeight: '700', color: n.amber },
  link: { color: n.amber, fontWeight: '700', fontSize: 14 },
  err: { color: n.danger, marginBottom: 8 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 48 },
  emptyTitle: { color: n.ink, fontSize: 17, fontWeight: '700' },
  sub: { color: n.sub, textAlign: 'center' },
  card: { backgroundColor: n.card, borderColor: n.line, borderWidth: 1, borderRadius: 18, padding: 16, gap: 5 },
  locked: { opacity: 0.7 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 2 },
  pill: { fontSize: 11, fontWeight: '700', color: n.sub, backgroundColor: n.card2, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden' },
  pillNew: { color: n.teal, backgroundColor: 'rgba(60,207,158,0.12)' },
  pillUp: { color: n.amber, backgroundColor: n.amberSoft },
  pillTip: { color: n.ink, backgroundColor: 'rgba(255,255,255,0.08)' },
  net: { color: n.ink, fontSize: 30, fontWeight: '800', letterSpacing: -1 },
  netSmall: { color: n.sub, fontSize: 14, fontWeight: '600', letterSpacing: 0 },
  offer: { color: n.sub, fontSize: 13 },
  strike: { color: n.mute, textDecorationLine: 'line-through' },
  route: { color: n.ink, fontSize: 15, fontWeight: '600', marginTop: 2 },
  meta: { color: n.mute, fontSize: 12.5 },
  btn: { marginTop: 10, backgroundColor: n.amber, borderRadius: 12, height: 46, alignItems: 'center', justifyContent: 'center' },
  btnOff: { backgroundColor: 'rgba(255,255,255,0.07)' },
  btnText: { color: n.amberInk, fontWeight: '800', fontSize: 15 },
  btnTextOff: { color: n.mute, fontWeight: '600' },
  foot: { color: n.mute, fontSize: 11.5, lineHeight: 16, paddingVertical: 8 },
});
