// Sends queued support alerts (safety reports) to the support inbox over SMTP.
// Invoked every minute by pg_cron + pg_net with the shared x-worker-secret (JWT check off).
// Secrets: PAYMENT_WORKER_SECRET (shared worker secret), SMTP_USER, SMTP_PASS.
// Optional: SMTP_HOST (default smtp.improvmx.com), SMTP_PORT (default 465, TLS; Edge Functions
// block 25 and 587), ALERT_TO (default support@gocruz.app), ALERT_FROM (default SMTP_USER).
import nodemailer from 'npm:nodemailer@6';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { env, json } from '../_shared/env.ts';

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Alert = { id: number; subject: string; body: string };

Deno.serve(async (req) => {
  if (req.headers.get('x-worker-secret') !== env('PAYMENT_WORKER_SECRET')) return json(401, { error: 'UNAUTHORIZED' });

  const { data: alerts, error } = await admin.rpc('_claim_support_alerts', { p_limit: 10 });
  if (error) return json(500, { error: error.message });
  if (!alerts?.length) return json(200, { sent: 0 });

  const user = env('SMTP_USER');
  const port = Number(Deno.env.get('SMTP_PORT') ?? '465');
  const transport = nodemailer.createTransport({
    host: Deno.env.get('SMTP_HOST') ?? 'smtp.improvmx.com', port, secure: port === 465,
    auth: { user, pass: env('SMTP_PASS') },
  });
  const to = Deno.env.get('ALERT_TO') ?? 'support@gocruz.app';
  const from = `Crüz Alerts <${Deno.env.get('ALERT_FROM') ?? user}>`;

  let sent = 0, failed = 0;
  for (const a of alerts as Alert[]) {
    try {
      await transport.sendMail({ from, to, subject: a.subject, text: a.body });
      await admin.rpc('_complete_support_alert', { p_id: a.id, p_ok: true });
      sent++;
    } catch (e) {
      console.error('support alert failed', a.id, String(e));
      await admin.rpc('_complete_support_alert', { p_id: a.id, p_ok: false, p_error: String(e) });
      failed++;
    }
  }
  return json(200, { sent, failed });
});
