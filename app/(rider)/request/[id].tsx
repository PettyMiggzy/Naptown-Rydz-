import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Card, Banner, Button, Chips, H1, H2, P, Row, Screen, Spinner } from '../../../src/ui';
import { raiseOptions } from '../../../src/core/board';
import { countdown, dollars, errorMessage } from '../../../src/core';
import { rpc } from '../../../src/lib/api';
import { usePoll, useNow } from '../../../src/lib/hooks';
import { supabase } from '../../../src/lib/supabase';

interface Req { id: string; status: string; bid_cents: number; tip_cents: number; original_bid_cents: number | null;
  pickup_area: string | null; dropoff_area: string | null; est_miles: number; expires_at: string; created_at: string; bid_raised_at: string | null; raise_count: number }
interface Cfg { bid_raise_after_minutes: number; request_revive_window_minutes: number }

export default function Waiting() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [raiseTo, setRaiseTo] = useState<number | null>(null);

  const { data: req, reload } = usePoll<Req | null>(async () => {
    const { data } = await supabase.from('ride_requests')
      .select('id,status,bid_cents,tip_cents,original_bid_cents,pickup_area,dropoff_area,est_miles,expires_at,created_at,bid_raised_at,raise_count').eq('id', id).maybeSingle();
    if (data?.status === 'ACCEPTED') {
      const { data: t } = await supabase.from('trips').select('id').eq('request_id', id).neq('status', 'CANCELLED').limit(1);
      if (t?.[0]) router.replace({ pathname: '/(rider)/trip/[id]', params: { id: t[0].id } });
    }
    return data as Req | null;
  }, 4000);
  const { data: cfg } = usePoll<Cfg>(async () =>
    (await supabase.from('platform_config').select('bid_raise_after_minutes,request_revive_window_minutes').limit(1).single()).data as Cfg, 600000);

  if (!req) return <Screen><Spinner /></Screen>;
  const expired = req.status === 'EXPIRED' || (req.status === 'OPEN' && new Date(req.expires_at).getTime() <= now);
  const canRaise = cfg ? now - new Date(req.bid_raised_at ?? req.created_at).getTime() >= cfg.bid_raise_after_minutes * 60000 || expired : false;
  const opts = raiseOptions(req.bid_cents);

  async function run(f: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await f(); await reload(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }

  if (req.status === 'CANCELLED') {
    return (
      <Screen>
        <H1>Request cancelled</H1>
        <Button title="Back" onPress={() => router.replace('/(rider)')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <H1>{expired ? 'Nobody picked this up' : 'Finding a driver'}</H1>
      {err && <Banner tone="danger" text={err} />}
      <Card>
        <Row left="Your offer" right={dollars(req.bid_cents)} bold />
        {req.original_bid_cents != null && <P dim>Raised from {dollars(req.original_bid_cents)}</P>}
        {req.tip_cents > 0 && <Row left="Tip" right={dollars(req.tip_cents)} />}
        <P dim>{req.pickup_area ?? 'Pickup'} → {req.dropoff_area ?? 'Drop-off'} · {req.est_miles} mi</P>
        {!expired && <P>Open for {countdown(req.expires_at, now)}</P>}
      </Card>

      {canRaise ? (
        <Card>
          <H2>{expired ? 'Raise your offer to try again' : 'Not getting takers? Raise your offer'}</H2>
          <Chips value={raiseTo} onChange={setRaiseTo} options={opts.map((c) => ({ value: c, label: dollars(c) }))} />
          <Button title={raiseTo ? `Raise to ${dollars(raiseTo)}` : 'Pick a new amount'} disabled={!raiseTo} busy={busy}
            onPress={() => run(async () => { await rpc('raise_ride_request', { p_request_id: id, p_new_bid_cents: raiseTo }); setRaiseTo(null); })} />
        </Card>
      ) : (
        !expired && cfg && <P dim>You can raise your offer if nobody accepts within {cfg.bid_raise_after_minutes} minutes.</P>
      )}

      {expired ? (
        <Button title="Start a new request" kind="secondary" onPress={() => router.replace('/(rider)')} />
      ) : (
        <Button title="Cancel request" kind="danger" busy={busy} onPress={() => run(async () => { await rpc('cancel_ride_request', { p_request_id: id }); router.replace('/(rider)'); })} />
      )}
    </Screen>
  );
}
