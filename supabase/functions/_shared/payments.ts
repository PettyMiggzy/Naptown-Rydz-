// Payment job processing. Pure logic over two small ports (Stripe, database) so every money
// path can be unit-tested with fakes. The payment-worker Edge Function wires in the real ones.

export type JobAction = 'AUTHORIZE' | 'CAPTURE' | 'CANCEL' | 'PAY_CREDIT' | 'TIP';

/** Shape returned by public._payment_job_context(). */
export interface JobContext {
  job_id: number;
  action: JobAction;
  trip_id: string | null;
  credit_id: string | null;
  trip_status: string | null;
  payment_status: string | null;
  payment_intent_id: string | null;
  fare_cents: number | null;
  /** The card hold: fare + pre-tip. Older contexts without it fall back to fare_cents. */
  authorize_cents?: number | null;
  /** What the driver receives from this trip's charge (payout + pre-tip less its card fees). */
  driver_payout_cents: number | null;
  /** Crüz Points credit taken off the rider's charge. Crüz funds it, never the driver. */
  credit_cents?: number | null;
  /** Amount to capture: the fare, or only the fee when the trip was cancelled with a fee. */
  capture_cents: number | null;
  /** Tip added after the ride: its own charge, 100% to the driver unless card fees are passed on. */
  tip_charge_cents: number | null;
  tip_fee_cents: number | null;
  tip_status: string | null;
  customer_id: string | null;
  payment_method_id: string | null;
  driver_account_id: string | null;
  credit_amount_cents: number | null;
  credit_status: string | null;
  credit_reason: string | null;
}

export interface PaymentIntentLike {
  id: string;
  status: string;
}

export interface StripePort {
  createPaymentIntent(params: Record<string, unknown>, idempotencyKey: string): Promise<PaymentIntentLike>;
  capturePaymentIntent(id: string, params: Record<string, unknown>, idempotencyKey: string): Promise<PaymentIntentLike>;
  cancelPaymentIntent(id: string, idempotencyKey: string): Promise<PaymentIntentLike>;
  retrievePaymentIntent(id: string): Promise<PaymentIntentLike>;
  createTransfer(params: Record<string, unknown>, idempotencyKey: string): Promise<{ id: string }>;
}

/** Calls a database function; throws on error. */
export interface DbPort {
  rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T>;
}

export type Outcome = { ok: true; note?: string } | { ok: false; retry: boolean; error: string };

const ok = (note?: string): Outcome => ({ ok: true, note });
const retry = (error: string): Outcome => ({ ok: false, retry: true, error });
const giveUp = (error: string): Outcome => ({ ok: false, retry: false, error });

type StripeishError = { type?: string; code?: string; message?: string };

/** A decline the rider has to fix; retrying the same card won't help. */
export function isCardDecline(e: unknown): boolean {
  const err = e as StripeishError;
  return err?.type === 'StripeCardError' || err?.code === 'authentication_required';
}

function describe(e: unknown): string {
  const err = e as StripeishError;
  return err?.code ?? err?.message ?? String(e);
}

export async function processJob(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  switch (ctx.action) {
    case 'AUTHORIZE':
      return authorize(ctx, stripe, db);
    case 'CAPTURE':
      return capture(ctx, stripe, db);
    case 'CANCEL':
      return cancel(ctx, stripe, db);
    case 'PAY_CREDIT':
      return payCredit(ctx, stripe, db);
    case 'TIP':
      return payTip(ctx, stripe, db);
  }
}

async function failAuthorization(ctx: JobContext, db: DbPort, reason: string): Promise<Outcome> {
  await db.rpc('_payment_authorization_failed', { p_trip_id: ctx.trip_id, p_reason: reason });
  return ok(`authorization failed: ${reason}`);
}

async function authorize(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  if (ctx.payment_intent_id && ctx.payment_status !== 'NONE' && ctx.payment_status !== 'FAILED') return ok('already authorized');
  if (ctx.trip_status === 'CANCELLED') return ok('trip cancelled before authorization');
  if (!ctx.customer_id || !ctx.payment_method_id) return failAuthorization(ctx, db, 'NO_PAYMENT_METHOD');
  if (!ctx.driver_account_id) return failAuthorization(ctx, db, 'DRIVER_PAYOUT_ACCOUNT_MISSING');

  let pi: PaymentIntentLike;
  try {
    pi = await stripe.createPaymentIntent(
      {
        amount: ctx.authorize_cents ?? ctx.fare_cents,
        currency: 'usd',
        customer: ctx.customer_id,
        payment_method: ctx.payment_method_id,
        off_session: true,
        confirm: true,
        capture_method: 'manual',
        transfer_data: { destination: ctx.driver_account_id },
        description: 'Trip fare',
        metadata: { trip_id: ctx.trip_id },
      },
      `trip:${ctx.trip_id}:authorize`,
    );
  } catch (e) {
    if (isCardDecline(e)) return failAuthorization(ctx, db, describe(e));
    return retry(describe(e));
  }

  if (pi.status !== 'requires_capture') {
    // e.g. requires_action (3-D Secure) — impossible to complete off-session.
    await stripe.cancelPaymentIntent(pi.id, `trip:${ctx.trip_id}:authorize-abandon`).catch(() => undefined);
    return failAuthorization(ctx, db, pi.status.toUpperCase());
  }

  const tripStatus = await db.rpc<string>('_record_trip_payment', {
    p_trip_id: ctx.trip_id, p_payment_intent_id: pi.id, p_status: 'AUTHORIZED',
  });
  if (tripStatus === 'CANCELLED') {
    // The trip was cancelled while we were authorizing: release the hold now.
    await stripe.cancelPaymentIntent(pi.id, `trip:${ctx.trip_id}:cancel`);
    await db.rpc('_record_trip_payment', { p_trip_id: ctx.trip_id, p_payment_intent_id: pi.id, p_status: 'CANCELED' });
    return ok('authorized after cancel; hold released');
  }
  return ok();
}

async function capture(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  if (ctx.payment_status === 'CAPTURED') return ok('already captured');
  if (!ctx.payment_intent_id) return retry('NO_PAYMENT_INTENT_YET');
  if (ctx.capture_cents == null || ctx.driver_payout_cents == null) return retry('TRIP_NOT_SETTLED');

  // Destination charge: the driver receives the captured amount - application fee = their
  // payout. Capturing less than the hold (a cancellation fee, or Crüz Points credit) releases
  // the remainder. When credit makes the charge smaller than the driver's payout, the fee is 0
  // and Crüz tops the driver up from the platform balance, so the driver never pays for it.
  const applicationFee = Math.max(0, ctx.capture_cents - ctx.driver_payout_cents);
  const topUp = Math.max(0, ctx.driver_payout_cents - ctx.capture_cents);
  if (topUp > 0 && !ctx.driver_account_id) return retry('DRIVER_ACCOUNT_MISSING');
  try {
    const pi = await stripe.capturePaymentIntent(
      ctx.payment_intent_id,
      { amount_to_capture: ctx.capture_cents, application_fee_amount: applicationFee },
      `trip:${ctx.trip_id}:capture`,
    );
    if (pi.status !== 'succeeded') return retry(`capture status ${pi.status}`);
  } catch (e) {
    const current = await stripe.retrievePaymentIntent(ctx.payment_intent_id).catch(() => null);
    if (current?.status !== 'succeeded') {
      // A hold that expired or was cancelled can't be captured; a human must follow up.
      if (current?.status === 'canceled') return giveUp('HOLD_CANCELED_BEFORE_CAPTURE');
      return retry(describe(e));
    }
  }
  if (topUp > 0) {
    // Same idempotency key on every retry, so a re-run never pays the driver twice.
    try {
      await stripe.createTransfer(
        {
          amount: topUp,
          currency: 'usd',
          destination: ctx.driver_account_id,
          description: 'Crüz Points credit (paid by Crüz)',
          metadata: { trip_id: ctx.trip_id, kind: 'points_top_up' },
        },
        `trip:${ctx.trip_id}:points-top-up`,
      );
    } catch (e) {
      return retry(describe(e)); // e.g. balance_insufficient: the capture is done, retry the top-up
    }
  }
  await db.rpc('_record_trip_payment', {
    p_trip_id: ctx.trip_id, p_payment_intent_id: ctx.payment_intent_id, p_status: 'CAPTURED',
  });
  return ok();
}

async function cancel(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  // No intent yet: the AUTHORIZE job sees the cancelled trip and releases anything it creates.
  if (!ctx.payment_intent_id) return ok('nothing to release');
  if (ctx.payment_status === 'CANCELED') return ok('already released');
  if (ctx.payment_status === 'CAPTURED') return giveUp('ALREADY_CAPTURED');
  try {
    await stripe.cancelPaymentIntent(ctx.payment_intent_id, `trip:${ctx.trip_id}:cancel`);
  } catch (e) {
    const current = await stripe.retrievePaymentIntent(ctx.payment_intent_id).catch(() => null);
    if (current?.status === 'succeeded') return giveUp('ALREADY_CAPTURED');
    if (current?.status !== 'canceled') return retry(describe(e));
  }
  await db.rpc('_record_trip_payment', {
    p_trip_id: ctx.trip_id, p_payment_intent_id: ctx.payment_intent_id, p_status: 'CANCELED',
  });
  return ok();
}

async function payTip(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  if (ctx.tip_status === 'PAID') return ok('tip already paid');
  if (ctx.tip_charge_cents == null || ctx.tip_charge_cents <= 0) return giveUp('NO_TIP');
  if (!ctx.customer_id || !ctx.payment_method_id || !ctx.driver_account_id) {
    await db.rpc('_record_trip_tip', { p_trip_id: ctx.trip_id, p_payment_intent_id: null, p_status: 'FAILED' });
    return ok('tip failed: no card or payout account');
  }
  try {
    // Metadata uses tip_trip_id (not trip_id) so the Stripe webhook never mistakes it for the fare.
    const pi = await stripe.createPaymentIntent(
      {
        amount: ctx.tip_charge_cents,
        currency: 'usd',
        customer: ctx.customer_id,
        payment_method: ctx.payment_method_id,
        off_session: true,
        confirm: true,
        transfer_data: { destination: ctx.driver_account_id },
        application_fee_amount: ctx.tip_fee_cents ?? 0,
        description: 'Tip for your driver',
        metadata: { tip_trip_id: ctx.trip_id },
      },
      `trip:${ctx.trip_id}:tip`,
    );
    const paid = pi.status === 'succeeded';
    await db.rpc('_record_trip_tip', { p_trip_id: ctx.trip_id, p_payment_intent_id: pi.id, p_status: paid ? 'PAID' : 'FAILED' });
    return ok(paid ? undefined : `tip not paid: ${pi.status}`);
  } catch (e) {
    if (isCardDecline(e)) {
      await db.rpc('_record_trip_tip', { p_trip_id: ctx.trip_id, p_payment_intent_id: null, p_status: 'FAILED' });
      return ok(`tip declined: ${describe(e)}`);
    }
    return retry(describe(e));
  }
}

async function payCredit(ctx: JobContext, stripe: StripePort, db: DbPort): Promise<Outcome> {
  if (ctx.credit_status !== 'PENDING') return ok('credit not pending');
  if (!ctx.driver_account_id) return retry('DRIVER_ACCOUNT_MISSING');
  try {
    const transfer = await stripe.createTransfer(
      {
        amount: ctx.credit_amount_cents,
        currency: 'usd',
        destination: ctx.driver_account_id,
        description: ctx.credit_reason ?? 'Driver credit',
        metadata: { credit_id: ctx.credit_id },
      },
      `credit:${ctx.credit_id}`,
    );
    await db.rpc('_mark_credit_paid', { p_credit: ctx.credit_id, p_transfer_id: transfer.id });
    return ok();
  } catch (e) {
    return retry(describe(e)); // e.g. balance_insufficient: try again later
  }
}
