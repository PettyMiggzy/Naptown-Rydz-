// Stripe webhook. Deploy with JWT verification off (see supabase/config.toml); authenticity
// comes from the Stripe signature instead.
import Stripe from 'npm:stripe@17';
import { admin, stripe } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';
import { ensureCheckrInvitation } from '../_shared/screening.ts';

const cryptoProvider = Stripe.createSubtleCryptoProvider();

Deno.serve(async (req) => {
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      raw, req.headers.get('stripe-signature') ?? '', env('STRIPE_WEBHOOK_SECRET'), undefined, cryptoProvider,
    );
  } catch {
    return json(400, { error: 'BAD_SIGNATURE' });
  }

  try {
    if (event.type === 'payment_intent.succeeded') {
      const pi = event.data.object as Stripe.PaymentIntent;
      if (pi.metadata?.purpose === 'driver_screening' && pi.metadata.driver_id) {
        const { error } = await admin.rpc('_mark_screening_paid', {
          p_driver: pi.metadata.driver_id,
          p_payment_intent: pi.id,
          p_amount_cents: pi.amount_received,
        });
        if (error) throw error;
        // Runs on every delivery until the invitation exists, so a Checkr outage self-heals
        // through Stripe's automatic webhook retries.
        await ensureCheckrInvitation(pi.metadata.driver_id);
      }
    }
    // Trip payments, Connect account updates and Billing events are added in the payments phase.
    return json(200, { received: true });
  } catch (e) {
    console.error('stripe-webhook', event.type, event.id, e);
    return json(500, { error: 'HANDLER_FAILED' }); // non-2xx => Stripe retries
  }
});
