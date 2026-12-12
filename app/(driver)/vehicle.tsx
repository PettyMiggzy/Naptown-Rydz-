import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Switch, View, Text } from 'react-native';
import { errorMessage } from '../../src/core';
import { rpc } from '../../src/lib/api';
import { Banner, Button, Card, Field, H1, H2, P, Screen } from '../../src/ui';

export default function Vehicle() {
  const router = useRouter();
  const [f, setF] = useState({ make: '', model: '', year: '', color: '', plate: '', state: 'IN', vin: '', seats: '4' });
  const [cam, setCam] = useState(false);
  const [camModel, setCamModel] = useState('');
  const [camAudio, setCamAudio] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((o) => ({ ...o, [k]: v }));
  const valid = f.make && f.model && /^\d{4}$/.test(f.year) && f.color && f.plate && /^[A-Za-z]{2}$/.test(f.state);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const id = await rpc<string>('register_vehicle', {
        p_make: f.make.trim(), p_model: f.model.trim(), p_year: Number(f.year), p_color: f.color.trim(),
        p_plate: f.plate.trim().toUpperCase(), p_plate_state: f.state.toUpperCase(), p_vin: f.vin.trim() || null, p_seats: Number(f.seats) || 4,
      });
      if (cam && camModel.trim()) await rpc('register_dashcam', { p_vehicle_id: id, p_model: camModel.trim(), p_records_audio: camAudio });
      router.back();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }

  return (
    <Screen>
      <H1>Your vehicle</H1>
      {err && <Banner tone="danger" text={err} />}
      <Field label="Make" value={f.make} onChangeText={set('make')} placeholder="Toyota" />
      <Field label="Model" value={f.model} onChangeText={set('model')} placeholder="Camry" />
      <Field label="Year" value={f.year} onChangeText={set('year')} keyboardType="number-pad" maxLength={4} />
      <Field label="Color" value={f.color} onChangeText={set('color')} />
      <Field label="License plate" value={f.plate} onChangeText={set('plate')} autoCapitalize="characters" />
      <Field label="Plate state" value={f.state} onChangeText={set('state')} autoCapitalize="characters" maxLength={2} />
      <Field label="VIN (optional)" value={f.vin} onChangeText={set('vin')} autoCapitalize="characters" />
      <Field label="Seats for riders" value={f.seats} onChangeText={set('seats')} keyboardType="number-pad" maxLength={1} />
      <Card>
        <H2>Dashcam</H2>
        <P dim>Optional. Riders are told your car records, and whether audio is included. It also protects you from false reports.</P>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text>I have a dashcam</Text><Switch value={cam} onValueChange={setCam} />
        </View>
        {cam && (
          <>
            <Field label="Dashcam model" value={camModel} onChangeText={setCamModel} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text>It records audio</Text><Switch value={camAudio} onValueChange={setCamAudio} />
            </View>
            {camAudio && <P dim>Audio recording has consent rules in some states. Riders see this notice before they ride.</P>}
          </>
        )}
      </Card>
      <Button title="Save vehicle" onPress={save} busy={busy} disabled={!valid} />
      <Button title="Cancel" kind="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
