import { useState } from 'react';
import { BRAND } from '../../src/brand';
import { errorMessage } from '../../src/core';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, Field, H1, P, Screen } from '../../src/ui';

// Passwordless: we email a 6-digit code. Works with no SMS provider.
export default function SignIn() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function send() {
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim().toLowerCase(), options: { shouldCreateUser: true } });
    setBusy(false);
    if (error) setErr(errorMessage(error)); else setSent(true);
  }
  async function verify() {
    setBusy(true); setErr(null);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim().toLowerCase(), token: code.trim(), type: 'email' });
    setBusy(false);
    if (error) setErr('That code did not work. Check it and try again.');
  }

  return (
    <Screen>
      <H1>{BRAND.name}</H1>
      <P dim>{BRAND.tagline}</P>
      {err && <Banner tone="danger" text={err} />}
      {!sent ? (
        <>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" placeholder="you@example.com" />
          <Button title="Email me a code" onPress={send} busy={busy} disabled={!/.+@.+\..+/.test(email)} />
        </>
      ) : (
        <>
          <P>We sent a code to {email}.</P>
          <Field label="6-digit code" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={8} autoComplete="one-time-code" />
          <Button title="Sign in" onPress={verify} busy={busy} disabled={code.trim().length < 6} />
          <Button title="Use a different email" kind="ghost" onPress={() => { setSent(false); setCode(''); }} />
        </>
      )}
    </Screen>
  );
}
