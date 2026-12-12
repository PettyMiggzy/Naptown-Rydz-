import { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { useRouter } from 'expo-router';
import { errorMessage } from '../../src/core/format';
import { supabase } from '../../src/lib/supabase';
import { lockReason, netLine, offerLine, sortBoard, type BoardRow } from '../../src/core/board';

// The driver-first bid board: exact net pay and $/mile on every card. Neighborhoods only;
// street addresses are released after Accept. There is no acceptance rate: pass on anything.
export default function Board() {
  const [rows, setRows] = useState<BoardRow[]>([]);
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    // Offline browse uses the phone's position; online, the server uses its own GPS fix.
    let pos: { lat?: number; lng?: number } = {};
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.granted) {
      const p = await Location.getLastKnownPositionAsync();
      if (p) pos = { lat: p.coords.latitude, lng: p.coords.longitude };
    }
    const { data, error } = await supabase.rpc('ride_board', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null });
    if (error) setErr(error.message);
    else {
      setErr(null);
      setRows(sortBoard((data as BoardRow[]) ?? []));
    }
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

  const accept = async (id: string) => {
    setBusy(id);
    const { data, error } = await supabase.rpc('accept_ride_request', { p_request_id: id });
    setBusy(null);
    if (error) { Alert.alert('Could not accept', errorMessage(error)); load(); }
    else router.replace({ pathname: '/(driver)/trip/[id]', params: { id: data as string } });
  };

  return (
    <View style={styles.c}>
      {err && <Text style={styles.err}>{err}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.request_id}
        onRefresh={load}
        refreshing={false}
        ListEmptyComponent={<Text style={styles.sub}>No open rides nearby right now.</Text>}
        renderItem={({ item: r }) => {
          const lock = lockReason(r, true);
          return (
            <View style={[styles.card, !r.can_accept && styles.locked]}>
              <Text style={styles.net}>{netLine(r)}</Text>
              <Text style={styles.sub}>
                {offerLine(r)} · {r.est_miles} mi · {r.est_minutes} min
              </Text>
              <Text>
                {r.pickup_area} → {r.dropoff_area}
              </Text>
              <Text style={styles.sub}>{r.pickup_miles} mi to pickup</Text>
              <Pressable
                disabled={!r.can_accept || busy === r.request_id}
                onPress={() => accept(r.request_id)}
                style={[styles.btn, !r.can_accept && styles.btnOff]}>
                <Text style={styles.btnText}>{lock ?? (busy === r.request_id ? 'Accepting…' : 'Accept')}</Text>
              </Pressable>
            </View>
          );
        }}
      />
      <Text style={styles.foot}>
        Net = offer minus card fees, insurance miles and the booking fee. Passing on a ride never counts against you.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  c: { flex: 1, padding: 16, gap: 8 },
  card: { borderWidth: 1, borderColor: '#ddd', borderRadius: 12, padding: 14, marginBottom: 10, gap: 4 },
  locked: { opacity: 0.6 },
  net: { fontSize: 22, fontWeight: '700' },
  sub: { color: '#666' },
  btn: { marginTop: 8, backgroundColor: '#111', borderRadius: 8, padding: 12, alignItems: 'center' },
  btnOff: { backgroundColor: '#999' },
  btnText: { color: '#fff', fontWeight: '600' },
  err: { color: '#b00020' },
  foot: { color: '#888', fontSize: 12 },
});
