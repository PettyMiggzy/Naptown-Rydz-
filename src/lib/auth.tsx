import { Session } from '@supabase/supabase-js';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase';

export type Role = 'RIDER' | 'DRIVER';
interface AuthState {
  ready: boolean;
  session: Session | null;
  /** null until the user has chosen; a user with a driver_profiles row is a driver. */
  role: Role | null;
  isDriver: boolean;
  setRole: (r: Role) => Promise<void>;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);
export const useAuth = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
};

import AsyncStorage from '@react-native-async-storage/async-storage';
const ROLE_KEY = 'app.role';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [role, setRoleState] = useState<Role | null>(null);
  const [isDriver, setIsDriver] = useState(false);

  const load = useCallback(async (s: Session | null) => {
    setSession(s);
    if (!s) { setRoleState(null); setIsDriver(false); setReady(true); return; }
    const [{ data: d }, saved] = await Promise.all([
      supabase.from('driver_profiles').select('user_id').eq('user_id', s.user.id).maybeSingle(),
      AsyncStorage.getItem(`${ROLE_KEY}.${s.user.id}`),
    ]);
    setIsDriver(!!d);
    setRoleState(d ? (saved === 'RIDER' ? 'RIDER' : 'DRIVER') : (saved as Role | null));
    setReady(true);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { load(s); });
    return () => sub.subscription.unsubscribe();
  }, [load]);

  const value = useMemo<AuthState>(() => ({
    ready, session, role, isDriver,
    setRole: async (r) => {
      if (session) await AsyncStorage.setItem(`${ROLE_KEY}.${session.user.id}`, r);
      setRoleState(r);
    },
    refresh: async () => load((await supabase.auth.getSession()).data.session),
    signOut: async () => { await supabase.auth.signOut(); },
  }), [ready, session, role, isDriver, load]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
