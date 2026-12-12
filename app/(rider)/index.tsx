import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { minBidFloorCents } from '../../src/core';

const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

// Placeholder: the real screen adds Places autocomplete + Directions distance (Phase 6).
// The server re-checks the floor; this is display only.
export default function RiderHome() {
  const [miles, setMiles] = useState('5');
  const m = Number(miles);
  return (
    <View style={styles.c}>
      <Text>Trip miles</Text>
      <TextInput style={styles.in} value={miles} onChangeText={setMiles} keyboardType="decimal-pad" />
      <Text>Minimum offer: {Number.isFinite(m) && m >= 0 ? dollars(minBidFloorCents(m)) : '—'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  c: { flex: 1, padding: 24, gap: 12 },
  in: { borderWidth: 1, borderColor: '#999', borderRadius: 8, padding: 10, fontSize: 18 },
});
