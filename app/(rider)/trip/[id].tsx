import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, Share, Text, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { BRAND, colors } from '../../../src/brand';
import { dollars, errorMessage, TRIP_STATUS_LABEL } from '../../../src/core';
import { rpc } from '../../../src/lib/api';
import { usePoll } from '../../../src/lib/hooks';
import { supabase } from '../../../src/lib/supabase';
import { Banner, Button, Card, Chips, Field, H1, H2, P, Pill, Row, Screen, Spinner } from '../../../src/ui';

interface Waybill {
  status: string; fare_cents: number; pickup_address: string; dropoff_address: string;
  driver: { first_name: string; rating: number | null };
  vehicle: { make: string; model: string; year: number; color: string; plate: string; plate_state: string };
  dashcam: { model: string | null; records_audio: boolean | null } | null;
}
interface Trip { id: string; status: string; share_token: string; fare_cents: number; tip_cents: number; post_tip_cents: number | null; cancellation_fee_cents: number | null; cancel_kind: string | null }
interface Progress { rider_free_cancel: boolean; free_cancel_reason: string; rider_cancel_fee_cents: number; approaching: boolean }
interface Shared { driver_location: { lat: number; lng: number } | null }
interface Receipt { line_items: { items: { label: string; cents: number }[] }; total_cents: number }

export default function RiderTrip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stars, setStars] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [tip, setTip] = useState<number | null>(null);
  const [done, setDone] = useState<{ rated?: boolean; tipped?: boolean }>({});

  const { data: trip, reload } = usePoll<Trip | null>(async () =>
    (await supabase.from('trips').select('id,status,share_token,fare_cents,tip_cents,post_tip_cents,cancellation_fee_cents,cancel_kind').eq('id', id).maybeSingle()).data as Trip | null, 4000);
  const active = !!trip && ['ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS'].includes(trip.status);
  const { data: wb } = usePoll<Waybill>(() => rpc<Waybill>('get_waybill', { p_trip_id: id }), 30000);
  const { data: pin } = usePoll<string | null>(async () =>
    ((await supabase.from('trip_secrets').select('pickup_pin').eq('trip_id', id).maybeSingle()).data as { pickup_pin: string } | null)?.pickup_pin ?? null, 15000, active);
  const { data: prog } = usePoll<Progress>(() => rpc<Progress>('trip_progress', { p_trip_id: id }), 8000, active);
  const { data: loc } = usePoll<Shared | null>(async () => trip ? rpc<Shared>('get_shared_trip', { p_share_token: trip.share_token }) : null, 5000, active && !!trip);
  const { data: receipt } = usePoll<Receipt | null>(async () =>
    (await supabase.from('receipts').select('line_items,total_cents').eq('trip_id', id).maybeSingle()).data as Receipt | null, 10000, trip?.status === 'COMPLETED');

  if (!trip || !wb) return <Screen><Spinner /></Screen>;
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); await reload(); } catch (e) { setErr(errorMessage(e)); } setBusy(false); };

  function cancel() {
    const fee = prog && !prog.rider_free_cancel ? ` A ${dollars(prog.rider_cancel_fee_cents)} fee goes to your driver.` : ' It is free.';
    Alert.alert('Cancel this trip?', `${prog?.free_cancel_reason === 'DRIVER_NOT_APPROACHING' ? 'Your driver is not heading to you. ' : ''}${fee}`, [
      { text: 'Keep trip', style: 'cancel' },
      { text: 'Cancel trip', style: 'destructive', onPress: () => run(async () => { await rpc('cancel_trip', { p_trip_id: id }); }) },
    ]);
  }
  const share = () => Share.share({ message: `Follow my ride: ${BRAND.scheme}://t/${trip.share_token}` });
  const sos = () => Alert.alert('Emergency', 'Call 911 if you are in danger.', [
    { text: 'Call 911', style: 'destructive', onPress: () => Linking.openURL('tel:911') },
    { text: 'Report a problem', onPress: () => router.push({ pathname: '/(rider)/report', params: { id } }) },
    { text: 'Close', style: 'cancel' },
  ]);

  if (trip.status === 'CANCELLED') {
    return (
      <Screen>
        <H1>Trip cancelled</H1>
        {(trip.cancellation_fee_cents ?? 0) > 0 && <P>A cancellation fee of {dollars(trip.cancellation_fee_cents!)} applies.</P>}
        {trip.cancel_kind === 'DRIVER' || trip.cancel_kind === 'GHOST_DRIVER' ? <P dim>You were not charged.</P> : null}
        <Button title="Request another ride" onPress={() => router.replace('/(rider)')} />
      </Screen>
    );
  }

  if (trip.status === 'COMPLETED') {
    return (
      <Screen>
        <H1>Trip complete</H1>
        {err && <Banner tone="danger" text={err} />}
        <Card>
          <H2>Receipt</H2>
          {receipt ? receipt.line_items.items.map((l, i) => <Row key={i} left={l.label} right={dollars(l.cents)} />) : <Spinner />}
          {receipt && <Row left="Total" right={dollars(receipt.total_cents)} bold />}
        </Card>
        {!done.rated && (
          <Card>
            <H2>Rate {wb.driver.first_name}</H2>
            <Chips value={stars} onChange={setStars} options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: '★'.repeat(n) }))} />
            <Field label="Comment (optional)" value={comment} onChangeText={setComment} />
            <Button title="Submit rating" disabled={!stars} busy={busy} onPress={() => run(async () => { await rpc('rate_trip', { p_trip_id: id, p_stars: stars, p_comment: comment || null }); setDone((d) => ({ ...d, rated: true })); })} />
          </Card>
        )}
        {!done.tipped && !trip.post_tip_cents && (
          <Card>
            <H2>Tip your driver</H2>
            <P dim>Drivers keep 100% of tips.</P>
            <Chips value={tip} onChange={setTip} options={[100, 200, 500, 1000].map((c) => ({ value: c, label: dollars(c) }))} />
            <Button title={tip ? `Send ${dollars(tip)} tip` : 'Pick an amount'} disabled={!tip} busy={busy} onPress={() => run(async () => { await rpc('tip_trip', { p_trip_id: id, p_tip_cents: tip }); setDone((d) => ({ ...d, tipped: true })); })} />
          </Card>
        )}
        <Button title="Done" kind="secondary" onPress={() => router.replace('/(rider)')} />
      </Screen>
    );
  }

  const v = wb.vehicle;
  const d = loc?.driver_location;
  return (
    <Screen>
      <H1>{TRIP_STATUS_LABEL[trip.status] ?? trip.status}</H1>
      {err && <Banner tone="danger" text={err} />}
      {prog && trip.status === 'ACCEPTED' && !prog.approaching && prog.free_cancel_reason === 'DRIVER_NOT_APPROACHING' && (
        <Banner text="Your driver does not seem to be heading to you. You can cancel for free." />
      )}
      {d && (
        <MapView style={{ height: 220, borderRadius: 14 }} region={{ latitude: d.lat, longitude: d.lng, latitudeDelta: 0.03, longitudeDelta: 0.03 }}>
          <Marker coordinate={{ latitude: d.lat, longitude: d.lng }} title={wb.driver.first_name} pinColor={colors.brand} />
        </MapView>
      )}
      {trip.status !== 'IN_PROGRESS' && pin && (
        <Card style={{ alignItems: 'center' }}>
          <P dim>Give this PIN to your driver when you get in</P>
          <Text style={{ fontSize: 56, fontWeight: '800', letterSpacing: 10, color: colors.ink }}>{pin}</Text>
        </Card>
      )}
      <Card>
        <H2>{wb.driver.first_name}{wb.driver.rating ? ` · ${Number(wb.driver.rating).toFixed(2)}★` : ''}</H2>
        <P>{v.color} {v.make} {v.model} ({v.year})</P>
        <Text style={{ fontSize: 24, fontWeight: '800' }}>{v.plate_state} {v.plate}</Text>
        <P dim>Check the plate matches before you get in.</P>
        {wb.dashcam && <Pill text={wb.dashcam.records_audio ? 'Dashcam: video + audio' : 'Dashcam: video only'} tone="warn" />}
      </Card>
      <Card>
        <Row left="From" right="" />
        <P>{wb.pickup_address}</P>
        <Row left="To" right="" />
        <P>{wb.dropoff_address}</P>
        <Row left="Fare" right={dollars(wb.fare_cents + trip.tip_cents)} bold />
      </Card>
      <View style={{ gap: 10 }}>
        <Button title="Share my trip" kind="secondary" onPress={share} />
        <Button title="Safety / 911" kind="secondary" onPress={sos} />
        {trip.status !== 'IN_PROGRESS' && <Button title="Cancel trip" kind="danger" onPress={cancel} busy={busy} />}
      </View>
    </Screen>
  );
}
