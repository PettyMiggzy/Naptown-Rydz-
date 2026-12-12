import { StripeProvider } from '@stripe/stripe-react-native';
import { Redirect, Slot, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BRAND } from '../src/brand';
import { AuthProvider, useAuth } from '../src/lib/auth';
import { Spinner } from '../src/ui';

/** Sends people to the right area: sign-in -> role choice -> rider or driver tabs. */
function Gate() {
  const { ready, session, role } = useAuth();
  const seg = useSegments() as string[];
  if (!ready) return <Spinner />;
  const top = seg[0] ?? '';
  if (top === 't') return <Slot />; // public trip-share viewer needs no account
  if (!session) return top === '(auth)' && seg[1] === 'sign-in' ? <Slot /> : <Redirect href="/(auth)/sign-in" />;
  if (!role) return top === '(auth)' && seg[1] === 'role' ? <Slot /> : <Redirect href="/(auth)/role" />;
  if (top === '(auth)' && seg[1] !== 'waitlist') return <Redirect href={role === 'DRIVER' ? '/(driver)' : '/(rider)'} />;
  return <Slot />;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StripeProvider
        publishableKey={process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? ''}
        merchantIdentifier={BRAND.merchantId}
        urlScheme={BRAND.scheme}
      >
        <AuthProvider>
          <StatusBar style="dark" />
          <Gate />
        </AuthProvider>
      </StripeProvider>
    </SafeAreaProvider>
  );
}
