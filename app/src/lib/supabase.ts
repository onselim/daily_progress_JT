import { createClient } from '@supabase/supabase-js';
import { fetchForApp, readStoredSession } from './offline/net';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy .env.example to .env and fill in your Supabase project credentials.',
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, { global: { fetch: fetchForApp } });

export const storedSession = () => readStoredSession(supabaseUrl);

// Without a connection supabase-js spends up to half a minute trying to renew an expired session before it answers, and
// every request waits for that. Offline, answer at once with the session kept in this browser; with a connection that does
// not respond, do the same after a few seconds. The server still checks every request, so this opens nothing.
const SESSION_WAIT_MS = 8000;
const getSessionOnline = supabase.auth.getSession.bind(supabase.auth);
type SessionResult = Awaited<ReturnType<typeof getSessionOnline>>;

supabase.auth.getSession = async () => {
  const stored = storedSession();
  if (!stored) return getSessionOnline();
  const offlineAnswer = { data: { session: stored }, error: null } as SessionResult;
  if (navigator.onLine === false) return offlineAnswer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<SessionResult>((resolve) => {
    timer = setTimeout(() => resolve(offlineAnswer), SESSION_WAIT_MS);
  });
  try {
    return await Promise.race([getSessionOnline(), waited]);
  } finally {
    clearTimeout(timer);
  }
};
