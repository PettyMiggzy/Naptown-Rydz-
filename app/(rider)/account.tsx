import { useRouter } from 'expo-router';
import { useState } from 'react';
import { BRAND } from '../../src/brand';
import { errorMessage } from '../../src/core';
import { useAuth } from '../../src/lib/auth';
import { supabase } from '../../src/lib/supabase';
import { contactSupport } from '../../src/lib/support';
import { usePoll } from '../../src/lib/hooks';
import { Banner, Button, Card, Field, H1, H2, P, Screen } from '../../src/ui';

export default function Account() {
  const router = useRouter();
  const { session, signOut, setRole, isDriver } = useAuth();
  const { data: p, reload } = usePoll(async () =>
    (await supabase.from('profiles').select('first_name,default_payment_method_id,rider_rating_avg').maybeSingle()).data as
      { first_name: string | null; default_payment_method_id: string | null; rider_rating_avg: number | null } | null, 30000);
  const [name, setName] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function save() {
    const { error } = await supabase.from('profiles').update({ first_name: name, full_name: name }).eq('id', session!.user.id);
    setMsg(error ? errorMessage(error) : 'Saved.');
    reload();
  }
  return (
    <Screen>
      <H1>Account</H1>
      {msg && <Banner tone="ok" text={msg} />}
      <Card>
        <P dim>{session?.user.email}</P>
        {p?.rider_rating_avg ? <P>Your rider rating: {Number(p.rider_rating_avg).toFixed(2)}★</P> : null}
        <Field label="First name" value={name ?? p?.first_name ?? ''} onChangeText={setName} />
        <Button title="Save name" kind="secondary" onPress={save} disabled={name == null} />
      </Card>
      <Card>
        <H2>Payment</H2>
        <P dim>{p?.default_payment_method_id ? 'Card on file' : 'No card yet'}</P>
        <Button title={p?.default_payment_method_id ? 'Change card' : 'Add card'} kind="secondary" onPress={() => router.push('/(rider)/card')} />
      </Card>
      <Card>
        <H2>Help</H2>
        <P dim>Questions, a problem with a ride, or a charge that looks wrong? Email {BRAND.supportEmail} and a real person will get back to you.</P>
        <Button title="Email support" kind="secondary" onPress={() => contactSupport('Rider help', `Account: ${session?.user.email ?? ''}\n\n`)} />
      </Card>
      {isDriver && <Button title="Switch to driving" kind="secondary" onPress={async () => { await setRole('DRIVER'); router.replace('/(driver)'); }} />}
      <Button title="Sign out" kind="danger" onPress={signOut} />
      <P dim>{BRAND.name}</P>
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
