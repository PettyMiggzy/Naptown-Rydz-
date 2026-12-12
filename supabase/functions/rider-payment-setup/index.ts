// Returns what Stripe PaymentSheet (setup mode) needs to save a rider's card for off-session
// trip charges. The stripe-webhook function stores the card on setup_intent.succeeded.
import { stripe, userClient } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';
import { ensureStripeCustomer } from '../_shared/customers.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });
  const { data: auth } = await userClient(req).auth.getUser();
  const user = auth?.user;
  if (!user) return json(401, { error: 'NOT_AUTHENTICATED' });

  const customerId = await ensureStripeCustomer(user.id, user.email);
  const setupIntent = await stripe.setupIntents.create({
    customer: customerId,
    usage: 'off_session',
    automatic_payment_methods: { enabled: true },
    metadata: { user_id: user.id, purpose: 'rider_default_card' },
  });
  // PaymentSheet needs an ephemeral key minted for the API version the mobile SDK expects.
  const ephemeralKey = await stripe.ephemeralKeys.create(
    { customer: customerId },
    { apiVersion: env('STRIPE_MOBILE_API_VERSION') },
  );

  return json(200, {
    setupIntentClientSecret: setupIntent.client_secret,
    customerId,
    ephemeralKeySecret: ephemeralKey.secret,
  });
});
