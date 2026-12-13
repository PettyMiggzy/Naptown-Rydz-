import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { colors } from '../../../src/brand';
import { dollars, errorMessage, TRIP_STATUS_LABEL } from '../../../src/core';
import { rpc } from '../../../src/lib/api';
import { autoNavigateOnce, navigate } from '../../../src/lib/navigation';
import { usePoll, useNow } from '../../../src/lib/hooks';
import { supabase } from '../../../src/lib/supabase';
import { Banner, Button, Card, Chips, Field, H1, H2, P, Row, Screen, Spinner } from '../../../src/ui';

interface Waybill {
  pickup_address: string; dropoff_address: string; fare_cents: number;
  pickup_lat?: number | null; pickup_lng?: number | null; dropoff_lat?: number | null; dropoff_lng?: number | null;
  rider: { first_name: string | null; rating: number | null };
}
interface Trip { id: string; status: string; fare_cents: number; tip_cents: number; driver_payout_cents: number | null; no_show_at?: string | null; cancellation_fee_cents: number | null; cancel_kind: string | null }
interface Progress { approaching: boolean; no_show_fee_available_at: string | null }

const pickupOf = (w: Waybill) => ({ lat: w.pickup_lat, lng: w.pickup_lng, address: w.pickup_address });
const dropoffOf = (w: Waybill) => ({ lat: w.dropoff_lat, lng: w.dropoff_lng, address: w.dropoff_address });

export default function DriverTrip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const now = useNow();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'danger' | 'ok' | 'warn'; text: string } | null>(null);
  const [stars, setStars] = useState<number | null>(null);
  const [rated, setRated] = useState(false);

  const { data: trip, reload } = usePoll<Trip | null>(async () =>
    (await supabase.from('trips').select('id,status,fare_cents,tip_cents,driver_payout_cents,cancellation_fee_cents,cancel_kind').eq('id', id).maybeSingle()).data as Trip | null, 4000);
  const active = !!trip && ['ACCEPTED', 'ARRIVED_AT_PICKUP'].includes(trip.status);
  const { data: wb } = usePoll<Waybill>(() => rpc<Waybill>('get_waybill', { p_trip_id: id }), 60000);
  const { data: prog } = usePoll<Progress>(() => rpc<Progress>('trip_progress', { p_trip_id: id }), 8000, active);

  // Hand off to the driver's navigation app as soon as they accept, and again once the rider is in.
  const status = trip?.status;
  useEffect(() => {
    if (!wb || !status) return;
    if (status === 'ACCEPTED') void autoNavigateOnce(id, 'pickup', pickupOf(wb), 'Directions to pickup');
    if (status === 'IN_PROGRESS') void autoNavigateOnce(id, 'dropoff', dropoffOf(wb), 'Directions to drop-off');
  }, [id, status, wb]);

  if (!trip || !wb) return <Screen><Spinner /></Screen>;

  async function run(f: () => Promise<void>) {
    setBusy(true); setMsg(null);
    try { await f(); await reload(); } catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); }
    setBusy(false);
  }
  const advance = (to: string, p?: string) => run(async () => {
    const r = await rpc<{ ok: boolean; error?: string; attempts_left?: number; meters_away?: number }>('advance_trip', { p_trip_id: id, p_to: to, p_pin: p ?? null });
    if (!r.ok) {
      const extra = r.error === 'PIN_INVALID' ? ` ${r.attempts_left} tries left.` : r.error === 'NOT_AT_PICKUP' ? ` You are ${Math.round(r.meters_away ?? 0)} m away.` : '';
      setMsg({ tone: 'danger', text: errorMessage(new Error(r.error)) + extra });
    } else setPin('');
  });
  const cancel = () => Alert.alert('Cancel this trip?', 'The rider is told you cancelled. Frequent cancels are reviewed.', [
    { text: 'Keep trip', style: 'cancel' },
    { text: 'Cancel trip', style: 'destructive', onPress: () => run(async () => { await rpc('cancel_trip', { p_trip_id: id }); }) },
  ]);
  const noShow = () => run(async () => {
    const r = await rpc<{ fee_cents: number }>('report_no_show', { p_trip_id: id });
    setMsg({ tone: 'ok', text: `No-show recorded. You earn a ${dollars(r.fee_cents)} fee.` });
  });
  const waitDone = prog?.no_show_fee_available_at ? now >= new Date(prog.no_show_fee_available_at).getTime() : false;
  const net = trip.driver_payout_cents != null ? trip.driver_payout_cents + trip.tip_cents : null;

  if (trip.status === 'CANCELLED') {
    return (
      <Screen>
        <H1>Trip cancelled</H1>
        {(trip.cancellation_fee_cents ?? 0) > 0 && <Banner tone="ok" text={`You earn a ${dollars(trip.cancellation_fee_cents!)} fee.`} />}
        <Button title="Back to the board" onPress={() => router.replace('/(driver)')} />
      </Screen>
    );
  }
  if (trip.status === 'COMPLETED') {
    return (
      <Screen>
        <H1>Trip complete</H1>
        {msg && <Banner tone={msg.tone === 'danger' ? 'danger' : 'ok'} text={msg.text} />}
        <Card>
          <H2>You earned</H2>
          <P>{net != null ? dollars(net) : 'Calculating…'}</P>
          <P dim>Fare {dollars(trip.fare_cents)}{trip.tip_cents ? ` + ${dollars(trip.tip_cents)} tip` : ''}, after card fees, insurance and the booking fee.</P>
        </Card>
        {!rated && (
          <Card>
            <H2>Rate {wb.rider.first_name ?? 'the rider'}</H2>
            <Chips value={stars} onChange={setStars} options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: '★'.repeat(n) }))} />
            <Button title="Submit" disabled={!stars} busy={busy} onPress={() => run(async () => { await rpc('rate_trip', { p_trip_id: id, p_stars: stars }); setRated(true); })} />
          </Card>
        )}
        <Button title="Done" kind="secondary" onPress={() => router.replace('/(driver)')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <H1>{TRIP_STATUS_LABEL[trip.status] ?? trip.status}</H1>
      {msg && <Banner tone={msg.tone} text={msg.text} />}
      {prog && trip.status === 'ACCEPTED' && !prog.approaching && (
        <Banner text="Head to the pickup now. If you are not getting closer, the rider can cancel for free and the ride goes back on the board." />
      )}
      <Card>
        <H2>{wb.rider.first_name ?? 'Rider'}{wb.rider.rating ? ` · ${Number(wb.rider.rating).toFixed(2)}★` : ''}</H2>
        <Row left="Fare" right={dollars(wb.fare_cents + trip.tip_cents)} bold />
        <P dim>Pickup</P><P>{wb.pickup_address}</P>
        <P dim>Drop-off</P><P>{wb.dropoff_address}</P>
      </Card>

      {trip.status === 'ACCEPTED' && (
        <>
          <Button title="Navigate to pickup" onPress={() => navigate(pickupOf(wb), 'Directions to pickup')} />
          <Button title="I have arrived" kind="secondary" onPress={() => advance('ARRIVED_AT_PICKUP')} busy={busy} />
          <Button title="Cancel trip" kind="danger" onPress={cancel} />
        </>
      )}
      {trip.status === 'ARRIVED_AT_PICKUP' && (
        <>
          <Card>
            <H2>Ask the rider for their 4-digit PIN</H2>
            <Field label="PIN" value={pin} onChangeText={setPin} keyboardType="number-pad" maxLength={4} />
            <Button title="Start trip" onPress={() => advance('IN_PROGRESS', pin)} busy={busy} disabled={pin.length !== 4} />
          </Card>
          <Button title={waitDone ? 'Rider did not show up' : 'No-show available after the wait time'} kind="secondary" onPress={noShow} disabled={!waitDone} />
          <Button title="Cancel trip" kind="danger" onPress={cancel} />
        </>
      )}
      {trip.status === 'IN_PROGRESS' && (
        <>
          <Button title="Navigate to drop-off" onPress={() => navigate(dropoffOf(wb), 'Directions to drop-off')} />
          <Button title="Complete trip" onPress={() => advance('COMPLETED')} busy={busy} />
        </>
      )}
    </Screen>
  );
}
