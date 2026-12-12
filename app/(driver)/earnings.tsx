import { useRouter } from 'expo-router';
import { dollars } from '../../src/core';
import { usePoll } from '../../src/lib/hooks';
import { supabase } from '../../src/lib/supabase';
import { Button, Card, H1, H2, P, Row, Screen, Spinner } from '../../src/ui';

interface T { id: string; completed_at: string; fare_cents: number; driver_payout_cents: number | null; tip_cents: number; tip_fee_cents: number; post_tip_cents: number | null; post_tip_fee_cents: number }

export default function Earnings() {
  const router = useRouter();
  const { data } = usePoll<T[]>(async () =>
    ((await supabase.from('trips').select('id,completed_at,fare_cents,driver_payout_cents,tip_cents,tip_fee_cents,post_tip_cents,post_tip_fee_cents')
      .eq('status', 'COMPLETED').order('completed_at', { ascending: false }).limit(100)).data ?? []) as T[], 60000);
  if (!data) return <Screen><Spinner /></Screen>;
  const net = (t: T) => (t.driver_payout_cents ?? 0) + t.tip_cents - t.tip_fee_cents + (t.post_tip_cents ?? 0) - t.post_tip_fee_cents;
  const cutoff = Date.now() - 7 * 86400000;
  const week = data.filter((t) => new Date(t.completed_at).getTime() >= cutoff);
  const sum = (a: T[]) => a.reduce((s, t) => s + net(t), 0);
  return (
    <Screen>
      <H1>Earnings</H1>
      <Card>
        <Row left="Last 7 days" right={dollars(sum(week))} bold />
        <Row left="Trips" right={String(week.length)} />
        <Row left="All time" right={dollars(sum(data))} />
        <P dim>Paid out to your bank by Stripe. Amounts are after card fees, insurance miles and the booking fee.</P>
      </Card>
      <H2>Recent trips</H2>
      {data.length === 0 && <P dim>No completed trips yet.</P>}
      {data.map((t) => (
        <Card key={t.id}>
          <Row left={new Date(t.completed_at).toLocaleDateString()} right={dollars(net(t))} bold />
          <P dim>Fare {dollars(t.fare_cents)}{t.tip_cents + (t.post_tip_cents ?? 0) > 0 ? ` · tips ${dollars(t.tip_cents + (t.post_tip_cents ?? 0))}` : ''}</P>
        </Card>
      ))}
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
