import { useStripe } from '@stripe/stripe-react-native';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { BRAND } from '../../src/brand';
import { errorMessage } from '../../src/core';
import { fn } from '../../src/lib/api';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, H1, P, Screen } from '../../src/ui';

export default function AddCard() {
  const router = useRouter();
  const { initPaymentSheet, presentPaymentSheet } = useStripe();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function add() {
    setBusy(true); setErr(null);
    try {
      const s = await fn<{ setupIntentClientSecret: string; customerId: string; ephemeralKeySecret: string }>('rider-payment-setup');
      const init = await initPaymentSheet({
        merchantDisplayName: BRAND.name,
        customerId: s.customerId,
        customerEphemeralKeySecret: s.ephemeralKeySecret,
        setupIntentClientSecret: s.setupIntentClientSecret,
        returnURL: `${BRAND.scheme}://stripe-redirect`,
      });
      if (init.error) throw new Error(init.error.message);
      const res = await presentPaymentSheet();
      if (res.error) {
        if (res.error.code !== 'Canceled') throw new Error(res.error.message);
        return;
      }
      // The Stripe webhook stores the card on setup_intent.succeeded; wait for it (up to ~15 s).
      for (let i = 0; i < 10; i++) {
        const { data } = await supabase.from('profiles').select('default_payment_method_id').maybeSingle();
        if ((data as { default_payment_method_id?: string } | null)?.default_payment_method_id) return router.back();
        await new Promise((r) => setTimeout(r, 1500));
      }
      setErr('Your card was saved with Stripe but is still syncing. Try again in a moment.');
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return (
    <Screen>
      <H1>Payment card</H1>
      <P dim>When a driver accepts, your fare is held on this card. It's charged automatically when the trip ends.</P>
      {err && <Banner tone="danger" text={err} />}
      <Button title="Add or change card" onPress={add} busy={busy} />
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
