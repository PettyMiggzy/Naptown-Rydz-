// Creates the Stripe PaymentIntent for the driver's one-time screening fee.
// The app presents it with Stripe PaymentSheet; the stripe-webhook function does the rest.
import { admin, stripe, userClient } from '../_shared/clients.ts';
import { json } from '../_shared/env.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });

  const asUser = userClient(req);
  const { data: auth } = await asUser.auth.getUser();
  const user = auth?.user;
  if (!user) return json(401, { error: 'NOT_AUTHENTICATED' });

  const { data: status, error } = await asUser.rpc('screening_status');
  if (error) return json(400, { error: error.message });
  if (status.paid) return json(409, { error: 'ALREADY_PAID' });
  if (status.prerequisites.length > 0) return json(400, { error: 'PREREQUISITES', missing: status.prerequisites });
  if (status.fee_cents === 0) return json(400, { error: 'NO_FEE_CONFIGURED' });

  // Reuse or create the Stripe customer so receipts and history line up.
  const { data: profile } = await admin.from('profiles').select('stripe_customer_id, full_name').eq('id', user.id).single();
  let customerId = profile?.stripe_customer_id as string | null;
  if (!customerId) {
    const customer = await stripe.customers.create(
      { email: user.email, name: profile?.full_name ?? undefined, metadata: { user_id: user.id } },
      { idempotencyKey: `customer:${user.id}` },
    );
    customerId = customer.id;
    await admin.from('profiles').update({ stripe_customer_id: customerId }).eq('id', user.id);
  }

  // Same key for the same driver + price, so retries after a declined card reuse one intent.
  const intent = await stripe.paymentIntents.create(
    {
      amount: status.fee_cents,
      currency: 'usd',
      customer: customerId,
      automatic_payment_methods: { enabled: true },
      description: 'Naptown Rydz driver safety & background screening (one-time, non-refundable)',
      receipt_email: user.email,
      metadata: { purpose: 'driver_screening', driver_id: user.id },
    },
    { idempotencyKey: `screening:${user.id}:${status.fee_cents}` },
  );

  return json(200, { clientSecret: intent.client_secret, amountCents: status.fee_cents });
});
