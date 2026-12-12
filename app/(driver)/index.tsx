import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { supabase } from '../../src/lib/supabase';

// Placeholder: lists what blocks this driver from going online (the compliance gate).
export default function DriverHome() {
  const [blockers, setBlockers] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    supabase.rpc('my_online_blockers').then(({ data, error }) => {
      if (error) setErr(error.message);
      else setBlockers((data as string[]) ?? []);
    });
  }, []);

  return (
    <View style={styles.c}>
      <Text style={styles.h}>Driver status</Text>
      {err && <Text>Error: {err}</Text>}
      {blockers?.length === 0 && <Text>Cleared to go online.</Text>}
      {blockers?.map((b) => (
        <Text key={b}>• {b}</Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ c: { flex: 1, padding: 24, gap: 8 }, h: { fontSize: 22, fontWeight: '700' } });
