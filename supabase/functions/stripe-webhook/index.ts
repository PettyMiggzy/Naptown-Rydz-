// Stripe webhook. Deploy with JWT verification off (see supabase/config.toml); authenticity
// comes from the Stripe signature instead.
import Stripe from 'npm:stripe@17';
import { admin, stripe } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';
import { ensureCheckrInvitation } from '../_shared/screening.ts';

const cryptoProvider = Stripe.createSubtleCryptoProvider();

async function rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

Deno.serve(async (req) => {
  const raw = await req.text();
  // Two endpoints can point here: the platform endpoint (payments, setup intents) and the
  // Connect endpoint (driver account.updated). Each has its own signing secret.
  const secrets = [env('STRIPE_WEBHOOK_SECRET'), Deno.env.get('STRIPE_CONNECT_WEBHOOK_SECRET')].filter(Boolean) as string[];
  let event: Stripe.Event | null = null;
  for (const secret of secrets) {
    try {
      event = await stripe.webhooks.constructEventAsync(
        raw, req.headers.get('stripe-signature') ?? '', secret, undefined, cryptoProvider,
      );
      break;
    } catch {
      // try the next secret
    }
  }
  if (!event) return json(400, { error: 'BAD_SIGNATURE' });

  try {
    switch (event.type) {
      case 'payment_intent.succeeded': {
        const pi = event.data.object as Stripe.PaymentIntent;
        if (pi.metadata?.purpose === 'driver_screening' && pi.metadata.driver_id) {
          await rpc('_mark_screening_paid', {
            p_driver: pi.metadata.driver_id, p_payment_intent: pi.id, p_amount_cents: pi.amount_received,
          });
          // Runs on every delivery until the invitation exists, so a Checkr outage self-heals
          // through Stripe's automatic webhook retries.
          await ensureCheckrInvitation(pi.metadata.driver_id);
        } else if (pi.metadata?.trip_id) {
          await rpc('_record_trip_payment', { p_trip_id: pi.metadata.trip_id, p_payment_intent_id: pi.id, p_status: 'CAPTURED' });
        }
        break;
      }
      case 'payment_intent.amount_capturable_updated': {
        // Backup for the worker's synchronous result: a hold now exists on a trip.
        const pi = event.data.object as Stripe.PaymentIntent;
        if (pi.metadata?.trip_id) {
          const tripStatus = await rpc('_record_trip_payment', {
            p_trip_id: pi.metadata.trip_id, p_payment_intent_id: pi.id, p_status: 'AUTHORIZED',
          });
          if (tripStatus === 'CANCELLED') {
            await stripe.paymentIntents.cancel(pi.id, {}, { idempotencyKey: `trip:${pi.metadata.trip_id}:cancel` });
          }
        }
        break;
      }
      case 'payment_intent.canceled': {
        const pi = event.data.object as Stripe.PaymentIntent;
        if (pi.metadata?.trip_id) {
          await rpc('_record_trip_payment', { p_trip_id: pi.metadata.trip_id, p_payment_intent_id: pi.id, p_status: 'CANCELED' });
        }
        break;
      }
      case 'setup_intent.succeeded': {
        const si = event.data.object as Stripe.SetupIntent;
        if (si.metadata?.purpose === 'rider_default_card' && si.metadata.user_id && si.payment_method) {
          const pmId = typeof si.payment_method === 'string' ? si.payment_method : si.payment_method.id;
          const pm = await stripe.paymentMethods.retrieve(pmId);
          const summary = pm.card ? `${pm.card.brand} •••• ${pm.card.last4}` : pm.type;
          await rpc('_set_rider_payment_method', { p_user: si.metadata.user_id, p_payment_method_id: pmId, p_summary: summary });
        }
        break;
      }
      case 'account.updated': {
        // Connect webhook: only drivers whose account can actually receive transfers go online.
        const acct = event.data.object as Stripe.Account;
        await rpc('_set_payouts_enabled', {
          p_account_id: acct.id,
          p_enabled: Boolean(acct.payouts_enabled && acct.capabilities?.transfers === 'active'),
        });
        break;
      }
    }
    return json(200, { received: true });
  } catch (e) {
    console.error('stripe-webhook', event.type, event.id, e);
    return json(500, { error: 'HANDLER_FAILED' }); // non-2xx => Stripe retries
  }
});
