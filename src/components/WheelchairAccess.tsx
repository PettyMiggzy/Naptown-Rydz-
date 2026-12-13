import { useEffect, useState } from 'react';
import { Linking, Pressable, Switch, Text, View } from 'react-native';
import { BRAND, colors } from '../brand';
import { errorMessage } from '../core';
import { rpc } from '../lib/api';
import { contactSupport } from '../lib/support';
import { Banner, Button, Card, H2, P, Spinner } from '../ui';

/*
 * Indiana requires that a rider can say, when requesting a ride, that they need a
 * wheelchair-accessible vehicle, and that we name an accessible alternative when we can't
 * provide one (IC 8-2.1-19.1). The server records each request.
 */

interface Alternative { name: string; area?: string; phone?: string; url?: string; note?: string }
interface WavResult { available: boolean; market_id: string | null; alternatives: Alternative[] }

export function WheelchairToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityState={{ checked: value }}
      accessibilityLabel="I need a wheelchair-accessible vehicle"
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 6 }}>
      <Text style={{ color: colors.ink, fontSize: 16, flex: 1 }}>I need a wheelchair-accessible vehicle</Text>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: colors.brand }} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
}

export function WheelchairAlternatives({ lat, lng, area, onUseRegular }: {
  lat: number; lng: number; area?: string | null; onUseRegular: () => void;
}) {
  const [res, setRes] = useState<WavResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    rpc<WavResult>('request_wheelchair_accessible', { p_lat: lat, p_lng: lng, p_pickup_area: area ?? null })
      .then((r) => live && setRes(r))
      .catch((e) => live && setErr(errorMessage(e)));
    return () => { live = false; };
  }, [lat, lng, area]);

  if (err) return <Banner tone="danger" text={err} />;
  if (!res) return <Spinner />;

  return (
    <Card>
      <H2>We can't send a wheelchair-accessible vehicle yet</H2>
      <P dim>{BRAND.name} drivers use their own cars, and none near you are wheelchair-accessible right now. These services can help:</P>
      {res.alternatives.map((a) => (
        <View key={a.name} style={{ gap: 6, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line }}>
          <Text style={{ color: colors.ink, fontSize: 17, fontWeight: '700' }}>{a.name}</Text>
          {a.area ? <P dim>{a.area}</P> : null}
          {a.note ? <P>{a.note}</P> : null}
          <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
            {a.phone ? <Button title={`Call ${a.phone}`} onPress={() => Linking.openURL(`tel:${a.phone!.replace(/[^0-9]/g, '')}`)} /> : null}
            {a.url ? <Button title="Website" kind="secondary" onPress={() => Linking.openURL(a.url!)} /> : null}
          </View>
        </View>
      ))}
      <Button title="Email Crüz support for help" kind="ghost"
        onPress={() => contactSupport('Wheelchair-accessible ride', `I need a wheelchair-accessible vehicle${area ? ` near ${area}` : ''}.\n\n`)} />
      <P dim>Use a folding wheelchair or walker that fits in a car? Switch this off to request a regular ride. Drivers must help store it, at no extra charge.</P>
      <Button title="Request a regular ride instead" kind="secondary" onPress={onUseRegular} />
    </Card>
  );
}
