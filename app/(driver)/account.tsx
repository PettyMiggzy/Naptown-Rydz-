import { useRouter } from 'expo-router';
import { useState } from 'react';
import { errorMessage } from '../../src/core';
import { goOffline } from '../../src/lib/driver';
import { useAuth } from '../../src/lib/auth';
import { Banner, Button, Card, H1, P, Screen } from '../../src/ui';

export default function DriverAccount() {
  const router = useRouter();
  const { session, signOut, setRole } = useAuth();
  const [err, setErr] = useState<string | null>(null);

  async function out() {
    const r = await goOffline();
    if (!r.ok && !/NOT_ONLINE/.test(r.reason)) return setErr(errorMessage({ message: r.reason }));
    await signOut();
  }
  return (
    <Screen>
      <H1>Driver account</H1>
      {err && <Banner tone="danger" text={err} />}
      <Card><P dim>{session?.user.email}</P></Card>
      <Button title="Setup checklist" kind="secondary" onPress={() => router.push('/(driver)/onboarding')} />
      <Button title="Switch to riding" kind="secondary" onPress={async () => { await setRole('RIDER'); router.replace('/(rider)'); }} />
      <Button title="Sign out" kind="danger" onPress={out} />
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
