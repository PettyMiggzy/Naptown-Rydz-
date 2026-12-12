import { admin } from './clients.ts';
import { inviteCandidate } from './checkr.ts';

/**
 * Send the Checkr invitation for a driver who has paid, unless one was already sent.
 * Safe to call repeatedly (e.g. Stripe webhook retries after a Checkr outage).
 */
export async function ensureCheckrInvitation(driverId: string): Promise<void> {
  const { data: d, error } = await admin
    .from('driver_profiles')
    .select('screening_fee_paid_at, checkr_invitation_id')
    .eq('user_id', driverId)
    .single();
  if (error) throw error;
  if (!d.screening_fee_paid_at || d.checkr_invitation_id) return;

  const [{ data: profile }, { data: user }, { data: ctx, error: ctxErr }] = await Promise.all([
    admin.from('profiles').select('full_name').eq('id', driverId).single(),
    admin.auth.admin.getUserById(driverId),
    admin.rpc('_screening_context', { p_driver: driverId }),
  ]);
  if (ctxErr) throw ctxErr;
  const context = ctx as { checkr_package: string; state_code: string } | null;
  if (!context?.state_code) throw new Error(`Driver ${driverId} has no home market`);
  const email = user?.user?.email;
  if (!email) throw new Error(`Driver ${driverId} has no email; Checkr invitations need one`);
  const [firstName, ...rest] = (profile?.full_name ?? '').trim().split(/\s+/);

  const inv = await inviteCandidate({
    email,
    firstName: firstName || null,
    lastName: rest.join(' ') || null,
    packageSlug: context.checkr_package,
    workState: context.state_code,
    driverId,
  });
  const { error: recErr } = await admin.rpc('_record_checkr_invitation', {
    p_driver: driverId,
    p_candidate_id: inv.candidateId,
    p_invitation_id: inv.invitationId,
    p_invitation_url: inv.invitationUrl,
  });
  if (recErr) throw recErr;
}
