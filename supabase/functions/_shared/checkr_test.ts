import { assertEquals } from 'jsr:@std/assert@1';
import { checkrOutcome, verifyCheckrSignature } from './checkr.ts';

Deno.env.set('CHECKR_API_KEY', 'test_key');

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode('test_key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.test('accepts a correctly signed body', async () => {
  const body = '{"type":"report.completed"}';
  assertEquals(await verifyCheckrSignature(body, await sign(body)), true);
});

Deno.test('rejects tampered bodies, wrong and missing signatures', async () => {
  const sig = await sign('{"result":"consider"}');
  assertEquals(await verifyCheckrSignature('{"result":"clear"}', sig), false);
  assertEquals(await verifyCheckrSignature('{}', 'deadbeef'), false);
  assertEquals(await verifyCheckrSignature('{}', null), false);
});

Deno.test('maps report events; consider never becomes clear', () => {
  const ev = (type: string, result?: string) => ({ id: 'e', type, data: { object: { id: 'r', candidate_id: 'c', result } } });
  assertEquals(checkrOutcome(ev('report.completed', 'clear')), 'clear');
  assertEquals(checkrOutcome(ev('report.completed', 'consider')), 'consider');
  assertEquals(checkrOutcome(ev('report.completed')), null);
  assertEquals(checkrOutcome(ev('report.engaged')), 'clear');
  assertEquals(checkrOutcome(ev('report.suspended')), 'suspended');
  assertEquals(checkrOutcome(ev('report.post_adverse_action')), 'failed');
  assertEquals(checkrOutcome(ev('invitation.created')), null);
});
