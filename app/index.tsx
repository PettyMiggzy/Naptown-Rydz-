import { Link } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

// Placeholder role chooser. Sign-in screens come in Phase 6.
export default function Home() {
  return (
    <View style={styles.c}>
      <Text style={styles.h}>Naptown Rydz</Text>
      <Link href="/(rider)" style={styles.btn}>
        I need a ride
      </Link>
      <Link href="/(driver)" style={styles.btn}>
        I&apos;m driving
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  c: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  h: { fontSize: 28, fontWeight: '700' },
  btn: { fontSize: 18, padding: 12 },
});
