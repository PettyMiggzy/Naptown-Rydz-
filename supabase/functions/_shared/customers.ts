import { admin, stripe } from './clients.ts';

/** The user's Stripe Customer id, created on first use. */
export async function ensureStripeCustomer(userId: string, email: string | undefined): Promise<string> {
  const { data: profile, error } = await admin
    .from('profiles')
    .select('stripe_customer_id, full_name')
    .eq('id', userId)
    .single();
  if (error) throw error;
  if (profile.stripe_customer_id) return profile.stripe_customer_id as string;

  const customer = await stripe.customers.create(
    { email, name: profile.full_name ?? undefined, metadata: { user_id: userId } },
    { idempotencyKey: `customer:${userId}` },
  );
  const { error: upErr } = await admin.from('profiles').update({ stripe_customer_id: customer.id }).eq('id', userId);
  if (upErr) throw upErr;
  return customer.id;
}
