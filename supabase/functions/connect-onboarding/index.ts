// Driver payouts: creates the driver's Stripe Express account on first call and returns a
// Stripe-hosted onboarding link. Once onboarded, returns a link to their Express dashboard.
// account.updated (stripe-webhook) flips driver_profiles.payouts_enabled.
import { admin, stripe, userClient } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' });
  const asUser = userClient(req);
  const { data: auth } = await asUser.auth.getUser();
  const user = auth?.user;
  if (!user) return json(401, { error: 'NOT_AUTHENTICATED' });

  // RLS: a driver can read only their own driver profile.
  const { data: driver } = await asUser
    .from('driver_profiles')
    .select('stripe_account_id, payouts_enabled')
    .eq('user_id', user.id)
    .maybeSingle();
  if (!driver) return json(403, { error: 'NOT_A_DRIVER' });

  let accountId = driver.stripe_account_id as string | null;
  if (!accountId) {
    const account = await stripe.accounts.create(
      {
        type: 'express',
        country: 'US',
        email: user.email,
        business_type: 'individual',
        capabilities: { transfers: { requested: true } },
        metadata: { user_id: user.id },
      },
      { idempotencyKey: `connect:${user.id}` },
    );
    accountId = account.id;
    const { error } = await admin.rpc('_set_driver_stripe_account', { p_user: user.id, p_account_id: accountId });
    if (error) return json(409, { error: error.message });
  }

  if (driver.payouts_enabled) {
    const login = await stripe.accounts.createLoginLink(accountId);
    return json(200, { url: login.url, kind: 'dashboard' });
  }

  // Stripe requires https URLs: CONNECT_RETURN_URL / CONNECT_REFRESH_URL point at
  // https://gocruz.app/connect/return and /connect/refresh, which redirect into the app (gocruz://...).
  const link = await stripe.accountLinks.create({
    account: accountId,
    type: 'account_onboarding',
    refresh_url: env('CONNECT_REFRESH_URL'),
    return_url: env('CONNECT_RETURN_URL'),
  });
  return json(200, { url: link.url, kind: 'onboarding' });
});
