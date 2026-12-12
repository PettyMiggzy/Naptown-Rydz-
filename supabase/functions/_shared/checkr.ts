import { env } from './env.ts';

// Production: https://api.checkr.com/v1. Use https://api.checkr-staging.com/v1 while testing.
const BASE = Deno.env.get('CHECKR_API_BASE') ?? 'https://api.checkr.com/v1';

async function checkr<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${env('CHECKR_API_KEY')}:`)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Checkr ${path} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Create a candidate and send a Checkr-hosted invitation. Checkr's hosted flow collects the
 * FCRA disclosure and authorization and the candidate's SSN/DOB, so none of that touches us.
 */
export async function inviteCandidate(args: {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  packageSlug: string;
  /** Two-letter state of the driver's market. Checkr applies that state's reporting rules. */
  workState: string;
  driverId: string;
}): Promise<{ candidateId: string; invitationId: string; invitationUrl: string }> {
  const candidate = await checkr<{ id: string }>('/candidates', {
    email: args.email,
    first_name: args.firstName ?? undefined,
    last_name: args.lastName ?? undefined,
    custom_id: args.driverId,
  });
  const invitation = await checkr<{ id: string; invitation_url: string }>('/invitations', {
    candidate_id: candidate.id,
    package: args.packageSlug,
    work_locations: [{ country: 'US', state: args.workState.toUpperCase() }],
  });
  return { candidateId: candidate.id, invitationId: invitation.id, invitationUrl: invitation.invitation_url };
}

/** Checkr signs webhooks with HMAC-SHA256 of the raw body, keyed by the API key (hex digest). */
export async function verifyCheckrSignature(rawBody: string, signature: string | null): Promise<boolean> {
  if (!signature) return false;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env('CHECKR_API_KEY')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  return timingSafeEqual(expected, signature.trim().toLowerCase());
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type CheckrEvent = {
  id: string;
  type: string;
  data: { object: { id: string; candidate_id?: string; result?: string | null; status?: string } };
};

/**
 * Report event -> outcome for _apply_checkr_result. "consider" goes to a human for
 * adjudication (FCRA pre-adverse / adverse action) and never auto-approves.
 */
export function checkrOutcome(e: CheckrEvent): 'clear' | 'consider' | 'suspended' | 'failed' | null {
  const r = e.data.object;
  switch (e.type) {
    case 'report.completed':
      return r.result === 'clear' ? 'clear' : r.result === 'consider' ? 'consider' : null;
    case 'report.engaged': // adjudicated: proceed with the candidate
      return 'clear';
    case 'report.suspended':
      return 'suspended';
    case 'report.post_adverse_action':
      return 'failed';
    default:
      return null;
  }
}
