import { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleProp, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors } from '../brand';

export function Screen({ children, scroll = true, pad = true }: { children: ReactNode; scroll?: boolean; pad?: boolean }) {
  const body = scroll ? (
    <ScrollView contentContainerStyle={[pad && s.pad, { gap: 14 }]} keyboardShouldPersistTaps="handled">{children}</ScrollView>
  ) : (
    <View style={[{ flex: 1, gap: 14 }, pad && s.pad]}>{children}</View>
  );
  return <SafeAreaView style={s.screen} edges={['top', 'bottom']}>{body}</SafeAreaView>;
}

export const H1 = ({ children }: { children: ReactNode }) => <Text style={s.h1}>{children}</Text>;
export const H2 = ({ children }: { children: ReactNode }) => <Text style={s.h2}>{children}</Text>;
export const P = ({ children, dim, style }: { children: ReactNode; dim?: boolean; style?: StyleProp<ViewStyle> }) => (
  <Text style={[s.p, dim && { color: colors.sub }, style as object]}>{children}</Text>
);

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

type BtnProps = { title: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger' | 'ghost'; busy?: boolean; disabled?: boolean };
export function Button({ title, onPress, kind = 'primary', busy, disabled }: BtnProps) {
  const off = disabled || busy;
  const bg = kind === 'primary' ? colors.brand : kind === 'danger' ? colors.danger : kind === 'secondary' ? colors.card : 'transparent';
  const fg = kind === 'primary' || kind === 'danger' ? colors.brandInk : kind === 'ghost' ? colors.brand : colors.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: off ? 0.5 : pressed ? 0.85 : 1 }, kind === 'secondary' && { borderWidth: 1, borderColor: colors.line }]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...rest }: { label: string } & TextInputProps) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.sub} {...rest} style={[s.input, rest.style]} />
    </View>
  );
}

export function Pill({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'ok' | 'warn' | 'danger' }) {
  const c = tone === 'ok' ? colors.ok : tone === 'warn' ? colors.warn : tone === 'danger' ? colors.danger : colors.sub;
  return <Text style={[s.pill, { color: c, borderColor: c }]}>{text}</Text>;
}

export function Banner({ text, tone = 'warn' }: { text: string; tone?: 'warn' | 'danger' | 'ok' }) {
  const c = tone === 'danger' ? colors.danger : tone === 'ok' ? colors.ok : colors.warn;
  return (
    <View style={[s.banner, { borderColor: c }]} accessibilityRole="alert">
      <Text style={{ color: c, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

export function Row({ left, right, bold }: { left: string; right: string; bold?: boolean }) {
  return (
    <View style={s.row}>
      <Text style={[s.p, bold && { fontWeight: '800' }]}>{left}</Text>
      <Text style={[s.p, bold && { fontWeight: '800' }]}>{right}</Text>
    </View>
  );
}

export const Spinner = () => <ActivityIndicator style={{ marginVertical: 24 }} color={colors.brand} />;

export function Chips<T extends string | number>({ options, value, onChange, label }: {
  options: { value: T; label: string }[]; value: T | null; onChange: (v: T) => void; label?: (o: T) => string;
}) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={String(o.value)} onPress={() => onChange(o.value)} accessibilityRole="button" accessibilityState={{ selected: on }}
            style={[s.chip, on && { backgroundColor: colors.brand, borderColor: colors.brand }]}>
            <Text style={{ color: on ? colors.brandInk : colors.ink, fontWeight: '600' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pad: { padding: 20 },
  h1: { fontSize: 28, fontWeight: '800', color: colors.ink },
  h2: { fontSize: 18, fontWeight: '700', color: colors.ink },
  p: { fontSize: 16, color: colors.ink },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 16, gap: 10, borderWidth: 1, borderColor: colors.line },
  btn: { minHeight: 52, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  btnText: { fontSize: 17, fontWeight: '700' },
  label: { fontSize: 13, fontWeight: '600', color: colors.sub },
  input: { minHeight: 50, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card, paddingHorizontal: 14, fontSize: 17, color: colors.ink },
  pill: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 3, fontSize: 12, fontWeight: '700' },
  banner: { borderWidth: 1, borderRadius: 12, padding: 12, backgroundColor: colors.card },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  chip: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card, borderRadius: 99, paddingHorizontal: 14, paddingVertical: 10 },
});
