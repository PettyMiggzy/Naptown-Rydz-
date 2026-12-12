// Processes the payment_jobs outbox. Invoke on a schedule (pg_cron + pg_net, every minute) and
// from a Database Webhook on payment_jobs INSERT for low latency. Protected by a shared secret.
import { admin, stripe } from '../_shared/clients.ts';
import { env, json } from '../_shared/env.ts';
import { type JobContext, processJob } from '../_shared/payments.ts';
import { dbPort, stripePort } from '../_shared/stripePort.ts';

const db = dbPort(admin);
const port = stripePort(stripe);

Deno.serve(async (req) => {
  if (req.headers.get('x-worker-secret') !== env('PAYMENT_WORKER_SECRET')) return json(401, { error: 'UNAUTHORIZED' });

  const jobs = await db.rpc<{ id: number }[]>('_claim_payment_jobs', { p_limit: 20 });
  const results: Record<string, number> = { done: 0, retry: 0, failed: 0 };

  for (const job of jobs) {
    try {
      const ctx = await db.rpc<JobContext>('_payment_job_context', { p_job_id: job.id });
      const outcome = await processJob(ctx, port, db);
      if (outcome.ok) {
        await db.rpc('_complete_payment_job', { p_job_id: job.id, p_ok: true });
        results.done++;
      } else {
        await db.rpc('_complete_payment_job', {
          p_job_id: job.id, p_ok: false, p_error: outcome.error, p_retry: outcome.retry,
        });
        results[outcome.retry ? 'retry' : 'failed']++;
        if (!outcome.retry) console.error('payment job failed permanently', job.id, ctx.action, outcome.error);
      }
    } catch (e) {
      console.error('payment job crashed', job.id, e);
      await db.rpc('_complete_payment_job', { p_job_id: job.id, p_ok: false, p_error: String(e), p_retry: true })
        .catch((e2) => console.error('could not record job failure', job.id, e2));
      results.retry++;
    }
  }
  return json(200, { claimed: jobs.length, ...results });
});
