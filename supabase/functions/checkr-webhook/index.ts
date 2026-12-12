// Checkr webhook. Deploy with JWT verification off; authenticity comes from X-Checkr-Signature.
import { admin } from '../_shared/clients.ts';
import { json } from '../_shared/env.ts';
import { checkrOutcome, type CheckrEvent, verifyCheckrSignature } from '../_shared/checkr.ts';

Deno.serve(async (req) => {
  const raw = await req.text();
  if (!(await verifyCheckrSignature(raw, req.headers.get('x-checkr-signature')))) {
    return json(401, { error: 'BAD_SIGNATURE' });
  }
  const event = JSON.parse(raw) as CheckrEvent;
  const result = checkrOutcome(event);
  const report = event.data.object;
  if (!result || !report.candidate_id) return json(200, { ignored: event.type });

  const { error } = await admin.rpc('_apply_checkr_result', {
    p_candidate_id: report.candidate_id,
    p_report_id: report.id,
    p_result: result,
  });
  if (error) {
    console.error('checkr-webhook', event.id, error);
    return json(500, { error: 'HANDLER_FAILED' });
  }
  return json(200, { received: true });
});
