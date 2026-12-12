import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { BRAND, colors } from '../../src/brand';
import { BLOCKERS, errorMessage } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { goOffline, goOnline } from '../../src/lib/driver';
import { usePoll } from '../../src/lib/hooks';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, Card, H1, H2, P, Pill, Screen, Spinner } from '../../src/ui';

interface Veh { id: string; make: string; model: string; plate: string }

export default function DriverHome() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const { data: s, reload } = usePoll(async () => {
    const [blockers, vehicles, loc, trip] = await Promise.all([
      rpc<string[]>('my_online_blockers'),
      supabase.from('vehicles').select('id,make,model,plate').eq('is_active', true),
      supabase.from('driver_locations').select('is_online').maybeSingle(),
      supabase.from('trips').select('id').in('status', ['ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS']).limit(1),
    ]);
    return {
      blockers,
      vehicles: (vehicles.data ?? []) as Veh[],
      online: !!(loc.data as { is_online?: boolean } | null)?.is_online,
      tripId: (trip.data?.[0] as { id: string } | undefined)?.id ?? null,
    };
  }, 8000);

  useEffect(() => {
    if (s?.tripId) router.replace({ pathname: '/(driver)/trip/[id]', params: { id: s.tripId } });
  }, [s?.tripId, router]);

  if (!s) return <Screen><Spinner /></Screen>;
  const cleared = s.blockers.length === 0;
  const todo = s.blockers.filter((b) => b !== 'MARKET_NOT_LIVE');

  async function toggle() {
    if (!s) return;
    setBusy(true); setErr(null);
    const res = s.online ? await goOffline() : await goOnline(s.vehicles[0]?.id);
    if (!res.ok) setErr(errorMessage({ message: res.reason }));
    await reload();
    setBusy(false);
  }

  return (
    <Screen>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <H1>{BRAND.name} Driver</H1>
        <View style={{ flexDirection: 'row', gap: 16 }}>
          <Pressable onPress={() => router.push('/(driver)/earnings')}><Text style={{ color: colors.brand, fontWeight: '700' }}>Earnings</Text></Pressable>
          <Pressable onPress={() => router.push('/(driver)/account')}><Text style={{ color: colors.brand, fontWeight: '700' }}>Account</Text></Pressable>
        </View>
      </View>
      {err && <Banner tone="danger" text={err} />}
      {s.blockers.includes('MARKET_NOT_LIVE') && <Banner text="Your state is on the waitlist. You can finish setup now; we will tell you the day it opens." />}

      {cleared ? (
        <Card>
          <H2>{s.online ? 'You are online' : 'You are offline'}</H2>
          <Pill text={s.online ? 'Receiving rides' : 'Browsing only'} tone={s.online ? 'ok' : 'neutral'} />
          <P dim>Passing on a ride never counts against you. There is no acceptance rate.</P>
          <Button title={s.online ? 'Go offline' : 'Go online'} kind={s.online ? 'secondary' : 'primary'} onPress={toggle} busy={busy} />
        </Card>
      ) : (
        <Card>
          <H2>Finish setup to start driving</H2>
          {todo.map((b) => (
            <View key={b} style={{ gap: 2 }}>
              <Text style={{ fontWeight: '700', color: colors.ink }}>• {BLOCKERS[b]?.title ?? b}</Text>
              <P dim>{BLOCKERS[b]?.hint ?? ''}</P>
            </View>
          ))}
          <Button title="Continue setup" onPress={() => router.push('/(driver)/onboarding')} />
        </Card>
      )}

      <Button title="Open the ride board" kind="secondary" onPress={() => router.push('/(driver)/board')} />
    </Screen>
  );
}
