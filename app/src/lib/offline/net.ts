import type { Session } from '@supabase/supabase-js';

/** True for "could not reach the server" errors, false for answers from the server (no permission, wrong value ...). */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!error || typeof error !== 'object') return false;
  const e = error as { message?: unknown; name?: unknown; code?: unknown; status?: unknown };
  // An SQLSTATE / PostgREST code or an HTTP status means the server did answer.
  if (typeof e.code === 'string' && e.code !== '' && e.code !== 'ABORT_ERR') return false;
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return false;
  const text = `${String(e.name ?? '')} ${String(e.message ?? '')}`;
  return /failed to fetch|networkerror|network error|load failed|fetch failed|timeouterror|timed out|aborterror|aborted|bad gateway|service unavailable|gateway time/i.test(text);
}

const REST_TIMEOUT_MS = 25_000;
const READ_CACHE = 'field-reads-v1';
const READ_CACHE_MAX_AGE_MS = 14 * 24 * 3600_000;

/** Put on a read whose answer must really come from the server; the value is how many seconds it may take. It is stripped
 * before sending. Everything else read on the field pages may be answered from the last copy without a connection. */
export const FRESH_ONLY_HEADER = 'x-fresh-only';
/** The tower or checklist somebody is waiting for: with a bad signal, rather open the copy on the device soon. */
export const FRESH_SOON = '10';
/** Reads in the background. */
export const FRESH_PATIENT = '60';

const onFieldPages = () => typeof caches !== 'undefined' && /^\/field(\/|$)/.test(window.location.pathname);

/** One stored answer per user, address and answer format. */
function cacheKey(url: string, method: string, headers: Headers): string {
  const user = readStoredSession(url)?.user.id ?? 'anonymous';
  return `https://offline.invalid/${user}/${method}/${encodeURIComponent(headers.get('accept') ?? '')}/${encodeURIComponent(url)}`;
}

async function storeRead(key: string, res: Response): Promise<void> {
  try {
    const headers = new Headers({ 'x-stored-at': String(Date.now()) });
    for (const h of ['content-type', 'content-range']) {
      const v = res.headers.get(h);
      if (v) headers.set(h, v);
    }
    const body = await res.arrayBuffer();
    await (await caches.open(READ_CACHE)).put(key, new Response(body, { status: 200, headers }));
  } catch {
    // storage full or not available: only the offline copy is missing
  }
}

/** Removes answers nobody can want any more (many addresses contain the date, so they pile up). */
export async function pruneReads(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(READ_CACHE);
  for (const req of await cache.keys()) {
    const stored = Number((await cache.match(req))?.headers.get('x-stored-at') ?? 0);
    if (Date.now() - stored > READ_CACHE_MAX_AGE_MS) await cache.delete(req);
  }
}

export async function clearReads(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(READ_CACHE);
}

/** Database requests give up after a while instead of hanging for minutes on a bar of signal that carries nothing, and on
 * the field pages a read without a connection is answered from the last copy. File uploads and sign-in are left alone. */
export const fetchForApp: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes('/rest/v1/') || typeof AbortSignal.timeout !== 'function' || init?.signal) return fetch(input, init);

  const headers = new Headers(init?.headers);
  const freshOnly = headers.has(FRESH_ONLY_HEADER);
  const waitMs = Number(headers.get(FRESH_ONLY_HEADER)) * 1000 || REST_TIMEOUT_MS;
  headers.delete(FRESH_ONLY_HEADER);
  const method = (init?.method ?? 'GET').toUpperCase();
  const key = !freshOnly && (method === 'GET' || method === 'HEAD') && onFieldPages() ? cacheKey(url, method, headers) : null;

  try {
    const res = await fetch(input, { ...init, headers, signal: AbortSignal.timeout(waitMs) });
    if (key && res.ok) void storeRead(key, res.clone());
    return res;
  } catch (err) {
    const copy = key ? await (await caches.open(READ_CACHE)).match(key).catch(() => undefined) : undefined;
    if (copy) return copy;
    // supabase-js repeats a failed read three times with growing pauses, except when it was aborted. Without a connection,
    // after a timeout, or when the caller has its own copy, repeating only keeps the user waiting: report it as aborted.
    const timedOut = (err as { name?: string })?.name === 'TimeoutError';
    if (timedOut || freshOnly || navigator.onLine === false) {
      throw new DOMException(timedOut ? 'Failed to fetch: timed out' : 'Failed to fetch: no connection', 'AbortError');
    }
    throw err;
  }
};

/** The session supabase-js keeps in this browser, read without contacting the server (it may be expired: good enough to
 * open the app without a connection, every request is still checked by the server). */
export function readStoredSession(supabaseUrl: string): Session | null {
  try {
    const raw = localStorage.getItem(`sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`);
    if (!raw) return null;
    const session = JSON.parse(raw) as Session;
    return session?.access_token && session.user?.id ? session : null;
  } catch {
    return null;
  }
}
