import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { errorMessage } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { currentFix } from '../../src/lib/geo';
import { Banner, Button, Chips, Field, H1, P, Screen } from '../../src/ui';

const KINDS = [
  { value: 'INTOXICATION', label: 'Driver seems impaired' },
  { value: 'UNSAFE_DRIVING', label: 'Unsafe driving' },
  { value: 'HARASSMENT', label: 'Harassment' },
  { value: 'WRONG_DRIVER_OR_VEHICLE', label: 'Wrong driver or car' },
  { value: 'OTHER', label: 'Something else' },
];

export default function Report() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [kind, setKind] = useState<string | null>(null);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function send() {
    setBusy(true);
    try {
      const fix = await currentFix();
      await rpc('report_safety_issue', { p_trip_id: id, p_kind: kind, p_details: details || null, p_lat: fix?.lat ?? null, p_lng: fix?.lng ?? null });
      setMsg({ ok: true, text: 'Thank you. Our safety team will review this right away.' });
    } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); }
    setBusy(false);
  }
  return (
    <Screen>
      <H1>Report a problem</H1>
      <P dim>In danger? Call 911 first.</P>
      {msg && <Banner tone={msg.ok ? 'ok' : 'danger'} text={msg.text} />}
      <Chips value={kind} onChange={setKind} options={KINDS} />
      <Field label="What happened?" value={details} onChangeText={setDetails} multiline style={{ minHeight: 100, textAlignVertical: 'top', paddingTop: 12 }} />
      <Button title="Send report" onPress={send} busy={busy} disabled={!kind || msg?.ok} />
      <Button title="Back" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
