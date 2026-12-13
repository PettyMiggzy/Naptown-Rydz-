import { assert, assertEquals } from 'jsr:@std/assert@1';
import { type DbPort, type JobContext, processJob, type StripePort } from './payments.ts';

// ---- Fakes ----------------------------------------------------------------------------------

type Call = { op: string; args: unknown[] };

function fakeStripe(overrides: Partial<StripePort> = {}) {
  const calls: Call[] = [];
  const byKey = new Map<string, unknown>(); // emulates Stripe idempotency
  const rec = <T>(op: string, key: string | null, make: () => T, ...args: unknown[]): Promise<T> => {
    calls.push({ op, args: [...args, key] });
    if (key && byKey.has(key)) return Promise.resolve(byKey.get(key) as T);
    const v = make();
    if (key) byKey.set(key, v);
    return Promise.resolve(v);
  };
  let n = 0;
  const port: StripePort = {
    createPaymentIntent: (p, k) => rec('pi.create', k, () => ({ id: `pi_${++n}`, status: 'requires_capture' }), p),
    capturePaymentIntent: (id, p, k) => rec('pi.capture', k, () => ({ id, status: 'succeeded' }), id, p),
    cancelPaymentIntent: (id, k) => rec('pi.cancel', k, () => ({ id, status: 'canceled' }), id),
    retrievePaymentIntent: (id) => rec('pi.retrieve', null, () => ({ id, status: 'requires_capture' }), id),
    createTransfer: (p, k) => rec('transfer.create', k, () => ({ id: `tr_${++n}` }), p),
    ...overrides,
  };
  return { port, calls };
}

function fakeDb(returns: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const db: DbPort = {
    rpc: <T>(fn: string, args: Record<string, unknown>) => {
      calls.push({ op: fn, args: [args] });
      return Promise.resolve((returns[fn] ?? null) as T);
    },
  };
  return { db, calls };
}

const base: JobContext = {
  job_id: 1, action: 'AUTHORIZE', trip_id: 't1', credit_id: null, trip_status: 'ACCEPTED',
  payment_status: 'NONE', payment_intent_id: null, fare_cents: 1500, driver_payout_cents: null, capture_cents: 1500,
  tip_charge_cents: null, tip_fee_cents: null, tip_status: null,
  customer_id: 'cus_1', payment_method_id: 'pm_1', driver_account_id: 'acct_1',
  credit_amount_cents: null, credit_status: null, credit_reason: null,
};
const ctx = (o: Partial<JobContext>): JobContext => ({ ...base, ...o });
const ops = (calls: Call[]) => calls.map((c) => c.op);

// ---- AUTHORIZE ------------------------------------------------------------------------------

Deno.test('authorize: manual-capture destination charge, idempotent, recorded', async () => {
  const s = fakeStripe();
  const d = fakeDb({ _record_trip_payment: 'ACCEPTED' });
  assertEquals(await processJob(ctx({}), s.port, d.db), { ok: true, note: undefined });
  const params = s.calls[0].args[0] as Record<string, unknown>;
  assertEquals(params.capture_method, 'manual');
  assertEquals(params.amount, 1500);
  assertEquals(params.off_session, true);
  assertEquals(params.transfer_data, { destination: 'acct_1' });
  assertEquals(s.calls[0].args[1], 'trip:t1:authorize');
  assertEquals(d.calls[0].args[0], { p_trip_id: 't1', p_payment_intent_id: 'pi_1', p_status: 'AUTHORIZED' });

  // A re-run (abandoned job reclaimed) reuses the same idempotency key -> same intent.
  await processJob(ctx({}), s.port, d.db);
  assertEquals((d.calls[1].args[0] as Record<string, unknown>).p_payment_intent_id, 'pi_1');
});

Deno.test('authorize: card decline cancels the trip, no retry', async () => {
  const s = fakeStripe({ createPaymentIntent: () => Promise.reject({ type: 'StripeCardError', code: 'card_declined' }) });
  const d = fakeDb();
  const out = await processJob(ctx({}), s.port, d.db);
  assert(out.ok);
  assertEquals(d.calls[0], { op: '_payment_authorization_failed', args: [{ p_trip_id: 't1', p_reason: 'card_declined' }] });
});

Deno.test('authorize: Stripe outage retries without touching the trip', async () => {
  const s = fakeStripe({ createPaymentIntent: () => Promise.reject({ type: 'StripeConnectionError', message: 'timeout' }) });
  const d = fakeDb();
  assertEquals(await processJob(ctx({}), s.port, d.db), { ok: false, retry: true, error: 'timeout' });
  assertEquals(d.calls, []);
});

Deno.test('authorize: 3-D Secure required off-session -> abandon intent, fail authorization', async () => {
  const s = fakeStripe({ createPaymentIntent: () => Promise.resolve({ id: 'pi_3ds', status: 'requires_action' }) });
  const d = fakeDb();
  await processJob(ctx({}), s.port, d.db);
  assert(ops(s.calls).includes('pi.cancel'));
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_reason, 'REQUIRES_ACTION');
});

Deno.test('authorize: hold landing after the trip was cancelled is released', async () => {
  const s = fakeStripe();
  const d = fakeDb({ _record_trip_payment: 'CANCELLED' });
  await processJob(ctx({}), s.port, d.db);
  assertEquals(ops(s.calls), ['pi.create', 'pi.cancel']);
  assertEquals((d.calls[1].args[0] as Record<string, unknown>).p_status, 'CANCELED');
});

Deno.test('authorize: skips cancelled trips and fails cleanly without a card', async () => {
  let s = fakeStripe();
  assert((await processJob(ctx({ trip_status: 'CANCELLED' }), s.port, fakeDb().db)).ok);
  assertEquals(s.calls, []);
  s = fakeStripe();
  const d = fakeDb();
  await processJob(ctx({ payment_method_id: null }), s.port, d.db);
  assertEquals(s.calls, []);
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_reason, 'NO_PAYMENT_METHOD');
});

Deno.test('authorize: the hold covers fare + pre-tip, so the capture can take both', async () => {
  const s = fakeStripe();
  const d = fakeDb({ _record_trip_payment: 'ACCEPTED' });
  assert((await processJob(ctx({ authorize_cents: 1700 }), s.port, d.db)).ok);
  assertEquals((s.calls[0].args[0] as Record<string, unknown>).amount, 1700);
});

// ---- CAPTURE --------------------------------------------------------------------------------

const capCtx = ctx({ action: 'CAPTURE', trip_status: 'COMPLETED', payment_status: 'CAPTURE_PENDING',
                     payment_intent_id: 'pi_9', driver_payout_cents: 1127 });

Deno.test('capture: application fee = fare - driver payout', async () => {
  const s = fakeStripe();
  const d = fakeDb();
  assert((await processJob(capCtx, s.port, d.db)).ok);
  assertEquals(s.calls[0].args, ['pi_9', { amount_to_capture: 1500, application_fee_amount: 373 }, 'trip:t1:capture']);
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_status, 'CAPTURED');
});

Deno.test('capture: a cancelled trip captures only the fee (rest of the hold released)', async () => {
  const s = fakeStripe();
  const d = fakeDb();
  const c = ctx({ ...capCtx, trip_status: 'CANCELLED', capture_cents: 300, driver_payout_cents: 261 });
  assert((await processJob(c, s.port, d.db)).ok);
  assertEquals(s.calls[0].args, ['pi_9', { amount_to_capture: 300, application_fee_amount: 39 }, 'trip:t1:capture']);
});

Deno.test('capture: error but Stripe shows it succeeded -> recorded, not retried', async () => {
  const s = fakeStripe({
    capturePaymentIntent: () => Promise.reject({ code: 'payment_intent_unexpected_state' }),
    retrievePaymentIntent: (id) => Promise.resolve({ id, status: 'succeeded' }),
  });
  const d = fakeDb();
  assert((await processJob(capCtx, s.port, d.db)).ok);
  assertEquals(d.calls.length, 1);
});

Deno.test('capture: waits for the hold; gives up on a cancelled hold', async () => {
  assertEquals((await processJob(ctx({ ...capCtx, payment_intent_id: null }), fakeStripe().port, fakeDb().db)),
               { ok: false, retry: true, error: 'NO_PAYMENT_INTENT_YET' });
  const s = fakeStripe({
    capturePaymentIntent: () => Promise.reject({ code: 'payment_intent_unexpected_state' }),
    retrievePaymentIntent: (id) => Promise.resolve({ id, status: 'canceled' }),
  });
  assertEquals(await processJob(capCtx, s.port, fakeDb().db), { ok: false, retry: false, error: 'HOLD_CANCELED_BEFORE_CAPTURE' });
});

// ---- CANCEL ---------------------------------------------------------------------------------

Deno.test('cancel: releases the hold; no-op without an intent; refuses after capture', async () => {
  let s = fakeStripe();
  const d = fakeDb();
  assert((await processJob(ctx({ action: 'CANCEL', payment_intent_id: 'pi_5', payment_status: 'AUTHORIZED' }), s.port, d.db)).ok);
  assertEquals(s.calls[0].args, ['pi_5', 'trip:t1:cancel']);
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_status, 'CANCELED');

  s = fakeStripe();
  assert((await processJob(ctx({ action: 'CANCEL' }), s.port, fakeDb().db)).ok);
  assertEquals(s.calls, []);

  assertEquals(await processJob(ctx({ action: 'CANCEL', payment_intent_id: 'pi_5', payment_status: 'CAPTURED' }), fakeStripe().port, fakeDb().db),
               { ok: false, retry: false, error: 'ALREADY_CAPTURED' });
});

// ---- PAY_CREDIT -----------------------------------------------------------------------------

const creditCtx = ctx({ action: 'PAY_CREDIT', trip_id: null, credit_id: 'cr_1', credit_amount_cents: 4500,
                        credit_status: 'PENDING', credit_reason: 'Screening fee credited' });

Deno.test('credit: one transfer per credit, then marked paid', async () => {
  const s = fakeStripe();
  const d = fakeDb();
  assert((await processJob(creditCtx, s.port, d.db)).ok);
  const p = s.calls[0].args[0] as Record<string, unknown>;
  assertEquals([p.amount, p.destination, s.calls[0].args[1]], [4500, 'acct_1', 'credit:cr_1']);
  assertEquals(d.calls[0], { op: '_mark_credit_paid', args: [{ p_credit: 'cr_1', p_transfer_id: 'tr_1' }] });
});

Deno.test('credit: retries on low balance or missing account; skips non-pending', async () => {
  const low = fakeStripe({ createTransfer: () => Promise.reject({ code: 'balance_insufficient' }) });
  assertEquals(await processJob(creditCtx, low.port, fakeDb().db), { ok: false, retry: true, error: 'balance_insufficient' });
  assertEquals(await processJob(ctx({ ...creditCtx, driver_account_id: null }), fakeStripe().port, fakeDb().db),
               { ok: false, retry: true, error: 'DRIVER_ACCOUNT_MISSING' });
  const s = fakeStripe();
  assert((await processJob(ctx({ ...creditCtx, credit_status: 'PAID' }), s.port, fakeDb().db)).ok);
  assertEquals(s.calls, []);
});

// ---- TIP ------------------------------------------------------------------------------------

const tipCtx = ctx({ action: 'TIP', trip_status: 'COMPLETED', tip_charge_cents: 400, tip_fee_cents: 0, tip_status: 'PENDING' });

Deno.test('tip: separate charge to the driver, not tagged as the trip', async () => {
  const s = fakeStripe({ createPaymentIntent: (p, k) => { s.calls.push({ op: 'pi.create', args: [p, k] }); return Promise.resolve({ id: 'pi_tip', status: 'succeeded' }); } });
  const d = fakeDb();
  assert((await processJob(tipCtx, s.port, d.db)).ok);
  const params = s.calls[0].args[0] as Record<string, unknown>;
  assertEquals(params.amount, 400);
  assertEquals(params.application_fee_amount, 0);
  assertEquals(params.metadata, { tip_trip_id: 't1' });
  assertEquals(s.calls[0].args[1], 'trip:t1:tip');
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_status, 'PAID');
});

Deno.test('tip: a declined card marks the tip failed and stops; an outage retries', async () => {
  const declined = fakeStripe({ createPaymentIntent: () => Promise.reject({ type: 'StripeCardError', code: 'card_declined' }) });
  const d = fakeDb();
  assert((await processJob(tipCtx, declined.port, d.db)).ok);
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_status, 'FAILED');
  const down = fakeStripe({ createPaymentIntent: () => Promise.reject(new Error('network')) });
  const r = await processJob(tipCtx, down.port, fakeDb().db);
  assert(!r.ok && r.retry);
  assert((await processJob(ctx({ ...tipCtx, tip_status: 'PAID' }), fakeStripe().port, fakeDb().db)).ok);
});

// ---- CRÜZ POINTS CREDIT -------------------------------------------------------------------------

Deno.test('points credit smaller than Crüz share: charge drops, fee shrinks, no top-up', async () => {
  const s = fakeStripe();
  const d = fakeDb();
  // fare 1500, driver 1127, credit 300 -> charge 1200, Crüz keeps 73 of it
  const c = ctx({ ...capCtx, capture_cents: 1200, credit_cents: 300 });
  assert((await processJob(c, s.port, d.db)).ok);
  assertEquals(s.calls[0].args, ['pi_9', { amount_to_capture: 1200, application_fee_amount: 73 }, 'trip:t1:capture']);
  assertEquals(ops(s.calls), ['pi.capture']);
});

Deno.test('points credit bigger than Crüz share: fee 0 and Crüz tops the driver up', async () => {
  const s = fakeStripe();
  const d = fakeDb();
  // fare 1500, driver 1127, credit 1000 -> charge 500; driver still gets 1127 = 500 + 627
  const c = ctx({ ...capCtx, capture_cents: 500, credit_cents: 1000 });
  assert((await processJob(c, s.port, d.db)).ok);
  assertEquals(s.calls[0].args, ['pi_9', { amount_to_capture: 500, application_fee_amount: 0 }, 'trip:t1:capture']);
  const t = s.calls[1];
  assertEquals(t.op, 'transfer.create');
  const p = t.args[0] as Record<string, unknown>;
  assertEquals([p.amount, p.destination, t.args[1]], [627, 'acct_1', 'trip:t1:points-top-up']);
  assertEquals((d.calls[0].args[0] as Record<string, unknown>).p_status, 'CAPTURED');
});

Deno.test('points top-up failure retries without recording the capture; the retry pays once', async () => {
  let fail = true;
  const s = fakeStripe();
  const real = s.port.createTransfer;
  s.port.createTransfer = (p, k) => fail ? Promise.reject({ code: 'balance_insufficient' }) : real(p, k);
  const d = fakeDb();
  const c = ctx({ ...capCtx, capture_cents: 500, credit_cents: 1000 });
  const r = await processJob(c, s.port, d.db);
  assert(!r.ok && r.retry);
  assertEquals(d.calls.length, 0);
  fail = false;
  assert((await processJob(c, s.port, d.db)).ok);
  assertEquals(ops(s.calls).filter((o) => o === 'transfer.create').length, 1);
  assertEquals(d.calls.length, 1);
});
