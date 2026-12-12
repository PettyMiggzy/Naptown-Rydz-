import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!url || !anonKey) {
  throw new Error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY (see .env.example)');
}

export const supabase = createClient(url, anonKey, {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
});

/** Error codes raised by the database RPCs (see supabase/migrations/*_functions.sql). */
export type RpcErrorCode =
  | 'NOT_AUTHENTICATED' | 'NOT_A_DRIVER' | 'NOT_ELIGIBLE' | 'VEHICLE_NOT_ELIGIBLE' | 'NOT_ONLINE'
  | 'ACTIVE_TRIP' | 'REQUEST_ALREADY_OPEN' | 'EST_MILES_TOO_LOW' | 'INVALID_ETA' | 'BID_BELOW_FLOOR'
  | 'REQUEST_NOT_OPEN' | 'REQUEST_UNAVAILABLE' | 'TRIP_NOT_FOUND' | 'INVALID_TRANSITION'
  | 'TRIP_NOT_COMPLETED' | 'INVALID_POINTS' | 'INVALID_MILES';
