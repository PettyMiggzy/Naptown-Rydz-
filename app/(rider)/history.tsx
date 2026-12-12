import { useRouter } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { colors } from '../../src/brand';
import { dollars } from '../../src/core';
import { usePoll } from '../../src/lib/hooks';
import { supabase } from '../../src/lib/supabase';
import { Button, Card, H1, P, Pill, Screen, Spinner } from '../../src/ui';

interface Row { id: string; status: string; fare_cents: number; accepted_at: string; ride_requests: { pickup_area: string | null; dropoff_area: string | null } | null }

export default function History() {
  const router = useRouter();
  const { data } = usePoll<Row[]>(async () =>
    ((await supabase.from('trips').select('id,status,fare_cents,accepted_at,ride_requests(pickup_area,dropoff_area)')
      .order('accepted_at', { ascending: false }).limit(50)).data ?? []) as unknown as Row[], 60000);
  return (
    <Screen>
      <H1>Your trips</H1>
      {!data && <Spinner />}
      {data?.length === 0 && <P dim>No trips yet.</P>}
      {data?.map((t) => (
        <Pressable key={t.id} onPress={() => router.push({ pathname: '/(rider)/trip/[id]', params: { id: t.id } })}>
          <Card>
            <Text style={{ fontWeight: '700', color: colors.ink }}>{t.ride_requests?.pickup_area ?? 'Pickup'} → {t.ride_requests?.dropoff_area ?? 'Drop-off'}</Text>
            <P dim>{new Date(t.accepted_at).toLocaleString()} · {dollars(t.fare_cents)}</P>
            <Pill text={t.status} tone={t.status === 'COMPLETED' ? 'ok' : t.status === 'CANCELLED' ? 'neutral' : 'warn'} />
          </Card>
        </Pressable>
      ))}
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
