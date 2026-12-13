import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { BRAND, colors } from '../../src/brand';
import { decodePolyline, dollars, duration, errorMessage, miles, offerSteps, snapOffer } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { currentFix, Fix } from '../../src/lib/geo';
import { autocomplete, newSearchSession, placeDetail, Place, PlaceDetail, reverseGeocode, route, Route } from '../../src/lib/maps';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, Card, Chips, Field, H1, H2, P, Row, Screen, Spinner } from '../../src/ui';
import { WheelchairAlternatives, WheelchairToggle } from '../../src/components/WheelchairAccess';

interface Breakdown { fare_cents: number; processing_fee_cents: number; insurance_fee_cents: number; platform_profit_cents: number; driver_net_cents: number }
interface Mkt { market_id: string | null; status: string; name?: string }

export default function RiderHome() {
  const router = useRouter();
  const [fix, setFix] = useState<Fix | null>(null);
  const [pickup, setPickup] = useState<PlaceDetail | null>(null);
  const [market, setMarket] = useState<Mkt | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Place[]>([]);
  const [drop, setDrop] = useState<PlaceDetail | null>(null);
  const [trip, setTrip] = useState<Route | null>(null);
  const [floor, setFloor] = useState(0);
  const [suggested, setSuggested] = useState(0);
  const [offer, setOffer] = useState(0);
  const [tip, setTip] = useState(0);
  const [br, setBr] = useState<Breakdown | null>(null);
  const [hasCard, setHasCard] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wav, setWav] = useState(false);
  const searchSeq = useRef(0);
  // Google bills a search session (typing + pick) as one lookup; new session after each pick.
  const session = useRef(newSearchSession());

  // Resume whatever is already in flight, then locate the rider.
  useEffect(() => {
    (async () => {
      const { data: t } = await supabase.from('trips').select('id').in('status', ['ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS']).limit(1);
      if (t?.[0]) return router.replace({ pathname: '/(rider)/trip/[id]', params: { id: t[0].id } });
      const { data: r } = await supabase.from('ride_requests').select('id').eq('status', 'OPEN').gt('expires_at', new Date().toISOString()).limit(1);
      if (r?.[0]) return router.replace({ pathname: '/(rider)/request/[id]', params: { id: r[0].id } });
      const { data: p } = await supabase.from('profiles').select('default_payment_method_id').maybeSingle();
      setHasCard(!!(p as { default_payment_method_id?: string } | null)?.default_payment_method_id);
      const f = await currentFix();
      if (!f) return setErr('LOCATION_STALE');
      setFix(f);
      try {
        const [pk, m] = await Promise.all([reverseGeocode(f.lat, f.lng), rpc<Mkt>('market_at', { p_lat: f.lat, p_lng: f.lng })]);
        setPickup(pk); setMarket(m);
      } catch (e) { setErr(errorMessage(e)); }
    })();
  }, [router]);

  // Destination search (debounced, newest request wins).
  useEffect(() => {
    if (q.trim().length < 3 || drop) { setHits([]); return; }
    const seq = ++searchSeq.current;
    const t = setTimeout(async () => {
      try {
        const r = await autocomplete(q, fix?.lat, fix?.lng, session.current);
        if (seq === searchSeq.current) setHits(r);
      } catch { /* ignore */ }
    }, 300);
    return () => clearTimeout(t);
  }, [q, drop, fix]);

  const choose = useCallback(async (p: Place) => {
    setHits([]); setQ(p.text); setBusy(true); setErr(null);
    try {
      const d = await placeDetail(p.placeId, session.current);
      session.current = newSearchSession();
      setDrop(d);
      if (!pickup) return;
      const rt = await route({ lat: pickup.lat, lng: pickup.lng }, { lat: d.lat, lng: d.lng });
      const mk = market?.market_id ?? null;
      const [fl, sg] = await Promise.all([
        rpc<number>('min_bid_floor_cents', { p_est_miles: rt.miles, p_market: mk }),
        rpc<number>('suggested_bid_cents', { p_est_miles: rt.miles, p_market: mk }),
      ]);
      setTrip(rt); setFloor(fl); setSuggested(sg); setOffer(sg);
    } catch (e) { setErr(errorMessage(e)); setDrop(null); }
    setBusy(false);
  }, [pickup, market]);

  // Show where the money goes whenever the offer changes.
  useEffect(() => {
    if (!trip || !offer) return;
    let live = true;
    rpc<Breakdown>('fare_breakdown', { p_fare_cents: offer, p_billable_miles: trip.miles, p_market: market?.market_id ?? null })
      .then((b) => live && setBr(b)).catch(() => {});
    return () => { live = false; };
  }, [offer, trip, market]);

  const steps = useMemo(() => (floor ? offerSteps(floor, suggested) : []), [floor, suggested]);
  const bump = (d: number) => setOffer((o) => snapOffer(o + d, floor, steps[steps.length - 1] ?? o));
  const live = market?.status === 'LIVE';

  async function post() {
    if (!pickup || !drop || !trip) return;
    setBusy(true); setErr(null);
    try {
      const id = await rpc<string>('create_ride_request', {
        p_pickup_lat: pickup.lat, p_pickup_lng: pickup.lng, p_pickup_address: pickup.address, p_pickup_area: pickup.area,
        p_dropoff_lat: drop.lat, p_dropoff_lng: drop.lng, p_dropoff_address: drop.address, p_dropoff_area: drop.area,
        p_est_miles: trip.miles, p_est_minutes: trip.minutes, p_bid_cents: offer, p_seats: 1, p_note: null,
      });
      if (tip > 0) await rpc('set_request_tip', { p_request_id: id, p_tip_cents: tip }).catch(() => {});
      router.replace({ pathname: '/(rider)/request/[id]', params: { id } });
    } catch (e) {
      const m = errorMessage(e);
      setErr(m);
      if (/PAYMENT_METHOD_REQUIRED/.test(String((e as Error).message))) router.push('/(rider)/card');
    }
    setBusy(false);
  }

  const poly = trip ? decodePolyline(trip.polyline) : [];
  return (
    <Screen>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <H1>{BRAND.name}</H1>
        <View style={{ flexDirection: 'row', gap: 16 }}>
          <Pressable onPress={() => router.push('/(rider)/history')}><Text style={{ color: colors.brand, fontWeight: '700' }}>Trips</Text></Pressable>
          <Pressable onPress={() => router.push('/(rider)/account')}><Text style={{ color: colors.brand, fontWeight: '700' }}>Account</Text></Pressable>
        </View>
      </View>

      {err && <Banner tone="danger" text={errorMessage(new Error(err))} />}
      {market && !live && (
        <Banner text={`We have not launched in ${market.name ?? 'this area'} yet.`} />
      )}
      {market && !live && <Button title="Join the waitlist" kind="secondary" onPress={() => router.push('/(auth)/waitlist')} />}
      {hasCard === false && <Banner text="Add a card to request rides. You are only charged after the trip." />}

      {fix && (
        <MapView style={{ height: 220, borderRadius: 14 }}
          region={{ latitude: fix.lat, longitude: fix.lng, latitudeDelta: trip ? 0.08 : 0.02, longitudeDelta: trip ? 0.08 : 0.02 }}>
          {pickup && <Marker coordinate={{ latitude: pickup.lat, longitude: pickup.lng }} title="Pickup" />}
          {drop && <Marker coordinate={{ latitude: drop.lat, longitude: drop.lng }} title="Drop-off" pinColor={colors.accent} />}
          {poly.length > 0 && <Polyline coordinates={poly} strokeWidth={4} strokeColor={colors.brand} />}
        </MapView>
      )}
      {!fix && !err && <Spinner />}

      <Card>
        <P dim>Pickup</P>
        <P>{pickup?.address ?? 'Finding you…'}</P>
      </Card>

      <WheelchairToggle value={wav} onChange={setWav} />
      {wav && pickup && (
        <WheelchairAlternatives lat={pickup.lat} lng={pickup.lng} area={pickup.area} onUseRegular={() => setWav(false)} />
      )}

      {!wav && <Field label="Where to?" value={q} onChangeText={(t) => { setQ(t); if (drop) { setDrop(null); setTrip(null); setBr(null); } }} placeholder="Search a place or address" />}
      {!wav && hits.map((h) => (
        <Pressable key={h.placeId} onPress={() => choose(h)} style={{ padding: 12, backgroundColor: colors.card, borderRadius: 10 }}>
          <Text style={{ color: colors.ink }}>{h.text}</Text>
        </Pressable>
      ))}
      {busy && !trip && <Spinner />}

      {!wav && trip && (
        <Card>
          <H2>{miles(trip.miles)} · about {duration(trip.minutes)}</H2>
          <P dim>Set your price. Drivers see it and choose whether to take it.</P>
          <View style={{ alignItems: 'center', gap: 8 }}>
            <Text style={{ fontSize: 44, fontWeight: '800', color: colors.ink }}>{dollars(offer)}</Text>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Button title="−50¢" kind="secondary" onPress={() => bump(-50)} disabled={offer <= floor} />
              <Button title="+50¢" kind="secondary" onPress={() => bump(50)} />
              <Button title="+$2" kind="secondary" onPress={() => bump(200)} />
            </View>
            <P dim>Minimum {dollars(floor)} · suggested {dollars(suggested)}</P>
          </View>
          <H2>Add a tip up front (optional)</H2>
          <Chips value={tip} onChange={setTip} options={[0, 100, 200, 500].map((c) => ({ value: c, label: c ? dollars(c) : 'None' }))} />
          {br && (
            <View style={{ gap: 4 }}>
              <Row left="Driver keeps" right={dollars(br.driver_net_cents + tip)} bold />
              <Row left="Card processing" right={dollars(br.processing_fee_cents)} />
              <Row left="Trip insurance" right={dollars(br.insurance_fee_cents)} />
              <Row left="Booking fee" right={dollars(br.platform_profit_cents)} />
            </View>
          )}
          <Row left="You pay" right={dollars(offer + tip)} bold />
        </Card>
      )}

      {!wav && trip && <Button title={`Request ride · ${dollars(offer + tip)}`} onPress={post} busy={busy} disabled={!live || hasCard === null} />}
      {hasCard === false && <Button title="Add a card" kind="secondary" onPress={() => router.push('/(rider)/card')} />}
    </Screen>
  );
}
