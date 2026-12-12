import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { BRAND } from '../../src/brand';
import { errorMessage } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { useAuth } from '../../src/lib/auth';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, Card, Chips, H1, H2, P, Pill, Screen } from '../../src/ui';

interface Market { id: string; name: string; status: string }

export default function Role() {
  const { setRole, refresh } = useAuth();
  const router = useRouter();
  const [picking, setPicking] = useState(false);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [market, setMarket] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!picking) return;
    supabase.from('markets').select('id,name,status').eq('kind', 'STATE').neq('status', 'DISABLED').order('name')
      .then(({ data }) => setMarkets((data as Market[]) ?? []));
  }, [picking]);

  async function rider() {
    await setRole('RIDER');
  }
  async function driver() {
    if (!market) return;
    setBusy(true); setErr(null);
    try {
      await rpc('become_driver', { p_home_market: market });
      await refresh();
      await setRole('DRIVER');
      if (markets.find((m) => m.id === market)?.status !== 'LIVE') router.replace('/(auth)/waitlist');
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }

  const chosen = markets.find((m) => m.id === market);
  return (
    <Screen>
      <H1>Welcome to {BRAND.name}</H1>
      {err && <Banner tone="danger" text={err} />}
      {!picking ? (
        <>
          <Card>
            <H2>I need a ride</H2>
            <P dim>Set your own price. Nearby drivers can accept it.</P>
            <Button title="Continue as rider" onPress={rider} />
          </Card>
          <Card>
            <H2>I want to drive</H2>
            <P dim>Keep what you earn after fees, with the math shown on every ride.</P>
            <Button title="Continue as driver" kind="secondary" onPress={() => setPicking(true)} />
          </Card>
        </>
      ) : (
        <>
          <H2>Which state will you drive in?</H2>
          <P dim>Driver rules (insurance, background checks) depend on the state. States marked “Waitlist” are not open yet; you can sign up and upload documents now.</P>
          <Chips options={markets.map((m) => ({ value: m.id, label: m.name + (m.status === 'LIVE' ? '' : ' ·') }))} value={market} onChange={setMarket} />
          {chosen && <Pill text={chosen.status === 'LIVE' ? 'Open now' : 'Waitlist'} tone={chosen.status === 'LIVE' ? 'ok' : 'warn'} />}
          <Button title="Become a driver" onPress={driver} busy={busy} disabled={!market} />
          <Button title="Back" kind="ghost" onPress={() => setPicking(false)} />
        </>
      )}
    </Screen>
  );
}
