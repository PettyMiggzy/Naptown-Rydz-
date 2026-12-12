import { useRouter } from 'expo-router';
import { useState } from 'react';
import { errorMessage } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { useAuth } from '../../src/lib/auth';
import { currentFix } from '../../src/lib/geo';
import { Banner, Button, H1, P, Screen } from '../../src/ui';

// Shown when someone is in a state we have not launched in yet.
export default function Waitlist() {
  const { role } = useAuth();
  const router = useRouter();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function join() {
    setBusy(true); setErr(null);
    try {
      const fix = await currentFix();
      if (!fix) throw new Error('LOCATION_STALE');
      await rpc('join_waitlist', { p_role: role ?? 'RIDER', p_lat: fix.lat, p_lng: fix.lng });
      setDone(true);
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }

  return (
    <Screen>
      <H1>Coming to your state</H1>
      <P dim>We are launching in Indiana first. Join the waitlist and we will let you know the day we open where you are.</P>
      {err && <Banner tone="danger" text={err} />}
      {done ? <Banner tone="ok" text="You are on the list." /> : <Button title="Join the waitlist" onPress={join} busy={busy} />}
      <Button title="Continue" kind="ghost" onPress={() => router.replace(role === 'DRIVER' ? '/(driver)' : '/(rider)')} />
    </Screen>
  );
}
