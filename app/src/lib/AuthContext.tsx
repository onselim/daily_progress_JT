import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { storedSession, supabase } from './supabase';
import { clearSnapshots } from './offline/db';
import { clearReads } from './offline/net';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  loading: boolean;
  signInWithPassword: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      // Without a connection an expired session cannot be renewed and is reported as missing. It is still in this browser and
      // gets renewed as soon as there is a connection, so keep the user in the app.
      if (!newSession && event === 'INITIAL_SESSION' && storedSession()) return;
      setSession(newSession);
      // Fires when a recovery-email link (or an invite link, which Supabase treats the
      // same way) is opened -- regardless of which page it lands on, since Site URL is
      // the fallback redirect for password-recovery emails specifically (unlike invites,
      // which we already redirect explicitly to /accept-invite). Send them there too, so
      // "set a new password" always works instead of silently landing on the homepage.
      if (event === 'PASSWORD_RECOVERY' && window.location.pathname !== '/accept-invite') {
        window.location.assign('/accept-invite');
      }
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  async function signInWithPassword(email: string, password: string) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error?.message ?? null };
  }

  async function signOut() {
    await supabase.auth.signOut();
    // Copies of project data do not stay on the device; entries that were not sent yet do, for the next sign-in.
    await Promise.allSettled([clearReads(), clearSnapshots()]);
  }

  return (
    <AuthContext.Provider
      value={{ session, user: session?.user ?? null, loading, signInWithPassword, signOut }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
