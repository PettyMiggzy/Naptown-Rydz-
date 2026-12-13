import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { errorMessage, NAV_APP_LABEL, NavApp } from '../../src/core';
import { goOffline } from '../../src/lib/driver';
import { useAuth } from '../../src/lib/auth';
import { contactSupport } from '../../src/lib/support';
import { BRAND } from '../../src/brand';
import { availableNavApps, getAutoNav, getNavApp, setAutoNav, setNavApp } from '../../src/lib/navigation';
import { Banner, Button, Card, Chips, H1, H2, P, Screen } from '../../src/ui';

export default function DriverAccount() {
  const router = useRouter();
  const { session, signOut, setRole } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  const [navApp, setNavAppState] = useState<NavApp | null>(null);
  const [autoNav, setAutoNavState] = useState(true);
  useEffect(() => { void getNavApp().then(setNavAppState); void getAutoNav().then(setAutoNavState); }, []);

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
      <Card>
        <H2>Navigation</H2>
        <P dim>Directions open in this app when you accept a ride and when the trip starts.</P>
        <Chips value={navApp} onChange={(a: NavApp) => { setNavAppState(a); void setNavApp(a); }}
          options={availableNavApps().map((a) => ({ value: a, label: NAV_APP_LABEL[a] }))} />
        <Chips value={autoNav ? 'auto' : 'tap'} onChange={(v) => { const on = v === 'auto'; setAutoNavState(on); void setAutoNav(on); }}
          options={[{ value: 'auto', label: 'Open automatically' }, { value: 'tap', label: 'Only when I tap' }]} />
      </Card>
      <Card>
        <H2>Help</H2>
        <P dim>Pay, a trip, your documents or your membership: email {BRAND.supportEmail} and a real person will get back to you.</P>
        <Button title="Email support" kind="secondary" onPress={() => contactSupport('Driver help', `Account: ${session?.user.email ?? ''}\n\n`)} />
      </Card>
      <Button title="Setup checklist" kind="secondary" onPress={() => router.push('/(driver)/onboarding')} />
      <Button title="Switch to riding" kind="secondary" onPress={async () => { await setRole('RIDER'); router.replace('/(rider)'); }} />
      <Button title="Sign out" kind="danger" onPress={out} />
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
