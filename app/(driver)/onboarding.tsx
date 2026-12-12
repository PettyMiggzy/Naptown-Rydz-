import { useStripe } from '@stripe/stripe-react-native';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, Text } from 'react-native';
import { BRAND } from '../../src/brand';
import { BLOCKERS, dollars, errorMessage } from '../../src/core';
import { fn, rpc } from '../../src/lib/api';
import { useAuth } from '../../src/lib/auth';
import { usePoll } from '../../src/lib/hooks';
import { supabase } from '../../src/lib/supabase';
import { Banner, Button, Card, H1, H2, P, Pill, Screen, Spinner } from '../../src/ui';

interface Screening { fee_cents: number; credit_after_rides: number; prerequisites: string[]; paid: boolean; background_check_status: string; invitation_url: string | null }
interface Doc { kind: string; status: string }

const DOCS = [
  { kind: 'DRIVERS_LICENSE', title: "Driver's license", blocker: 'LICENSE_NOT_VERIFIED' },
  { kind: 'PERSONAL_AUTO_INSURANCE', title: 'Personal auto insurance card', blocker: 'PERSONAL_INSURANCE_NOT_VERIFIED' },
  { kind: 'PROFILE_PHOTO', title: 'Profile photo (your face)', blocker: 'IDENTITY_NOT_VERIFIED' },
];

export default function Onboarding() {
  const router = useRouter();
  const { session } = useAuth();
  const { initPaymentSheet, presentPaymentSheet } = useStripe();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const { data: d, reload } = usePoll(async () => {
    const [blockers, scr, docs, veh] = await Promise.all([
      rpc<string[]>('my_online_blockers'),
      rpc<Screening>('screening_status'),
      supabase.from('driver_documents').select('kind,status'),
      supabase.from('vehicles').select('id').eq('is_active', true),
    ]);
    return { blockers, scr, docs: (docs.data ?? []) as Doc[], vehicles: veh.data?.length ?? 0 };
  }, 10000);

  async function act(key: string, f: () => Promise<string | void>) {
    setBusy(key); setMsg(null);
    try { const m = await f(); if (m) setMsg({ tone: 'ok', text: m }); await reload(); }
    catch (e) { setMsg({ tone: 'danger', text: errorMessage(e) }); }
    setBusy(null);
  }

  const upload = (kind: string) => act(kind, async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) throw new Error('Allow photo access to upload.');
    const pick = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
    if (pick.canceled) return;
    const uri = pick.assets[0].uri;
    const body = await (await fetch(uri)).arrayBuffer();
    const path = `${session!.user.id}/${kind.toLowerCase()}-${Date.now()}.jpg`;
    const { error } = await supabase.storage.from('driver-docs').upload(path, body, { contentType: 'image/jpeg' });
    if (error) throw error;
    const { error: e2 } = await supabase.from('driver_documents').insert({ driver_id: session!.user.id, kind, storage_path: path });
    if (e2) throw e2;
    return 'Uploaded. We will review it shortly.';
  });

  const acknowledge = () => act('drug', async () => { await rpc('acknowledge_drug_policy'); return 'Policy accepted.'; });

  const pay = () => act('pay', async () => {
    const r = await fn<{ clientSecret: string; amountCents: number }>('screening-checkout');
    const init = await initPaymentSheet({ merchantDisplayName: BRAND.name, paymentIntentClientSecret: r.clientSecret, returnURL: `${BRAND.scheme}://stripe-redirect` });
    if (init.error) throw new Error(init.error.message);
    const res = await presentPaymentSheet();
    if (res.error) { if (res.error.code === 'Canceled') return; throw new Error(res.error.message); }
    return 'Payment received. Your background check invitation is on its way.';
  });

  const connect = () => act('connect', async () => {
    const r = await fn<{ url: string }>('connect-onboarding');
    await Linking.openURL(r.url);
  });

  if (!d) return <Screen><Spinner /></Screen>;
  const has = (k: string) => d.docs.find((x) => x.kind === k);
  const need = (b: string) => d.blockers.includes(b);

  return (
    <Screen>
      <H1>Driver setup</H1>
      {msg && <Banner tone={msg.tone} text={msg.text} />}

      {DOCS.map((x) => {
        const doc = has(x.kind);
        const ok = !need(x.blocker);
        return (
          <Card key={x.kind}>
            <H2>{x.title}</H2>
            <Pill text={ok ? 'Verified' : doc ? (doc.status === 'REJECTED' ? 'Rejected — upload again' : 'In review') : 'Needed'} tone={ok ? 'ok' : doc?.status === 'REJECTED' ? 'danger' : 'warn'} />
            {!ok && <Button title={doc ? 'Upload a new photo' : 'Upload photo'} kind="secondary" onPress={() => upload(x.kind)} busy={busy === x.kind} />}
          </Card>
        );
      })}

      <Card>
        <H2>Vehicle</H2>
        <Pill text={d.vehicles ? 'Added' : 'Needed'} tone={d.vehicles ? 'ok' : 'warn'} />
        <Button title={d.vehicles ? 'Add or update vehicle' : 'Add your vehicle'} kind="secondary" onPress={() => router.push('/(driver)/vehicle')} />
      </Card>

      <Card>
        <H2>Safety policy</H2>
        <P dim>Zero tolerance for driving under the influence. A credible report suspends you while we review.</P>
        <Pill text={need('DRUG_POLICY_NOT_ACKNOWLEDGED') ? 'Needed' : 'Accepted'} tone={need('DRUG_POLICY_NOT_ACKNOWLEDGED') ? 'warn' : 'ok'} />
        {need('DRUG_POLICY_NOT_ACKNOWLEDGED') && <Button title="I agree" kind="secondary" onPress={acknowledge} busy={busy === 'drug'} />}
      </Card>

      <Card>
        <H2>Background check</H2>
        <P dim>{dollars(d.scr.fee_cents)} screening fee, credited back after {d.scr.credit_after_rides} completed rides.</P>
        {d.scr.prerequisites.length > 0 && <P dim>First: {d.scr.prerequisites.map((p) => BLOCKERS[p]?.title ?? p).join(', ')}.</P>}
        <Pill text={d.scr.background_check_status === 'CLEAR' ? 'Clear' : d.scr.paid ? `Status: ${d.scr.background_check_status}` : 'Not paid'}
          tone={d.scr.background_check_status === 'CLEAR' ? 'ok' : 'warn'} />
        {!d.scr.paid && <Button title={`Pay ${dollars(d.scr.fee_cents)}`} onPress={pay} busy={busy === 'pay'} disabled={d.scr.prerequisites.length > 0} />}
        {d.scr.paid && d.scr.invitation_url && d.scr.background_check_status !== 'CLEAR' && (
          <Button title="Continue background check" kind="secondary" onPress={() => Linking.openURL(d.scr.invitation_url!)} />
        )}
      </Card>

      <Card>
        <H2>Get paid</H2>
        <P dim>We use Stripe to send your earnings to your bank.</P>
        <Pill text={need('PAYOUTS_NOT_ENABLED') ? 'Needed' : 'Connected'} tone={need('PAYOUTS_NOT_ENABLED') ? 'warn' : 'ok'} />
        <Button title={need('PAYOUTS_NOT_ENABLED') ? 'Connect your bank' : 'Open payout dashboard'} kind="secondary" onPress={connect} busy={busy === 'connect'} />
      </Card>

      <Button title="Back" kind="ghost" onPress={() => router.back()} />
      <Text />
    </Screen>
  );
}
