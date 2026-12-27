import { useSyncExternalStore } from 'react';
import { storedSession, supabase } from '../supabase';
import { idbQueueStore } from './db';
import { FRESH_ONLY_HEADER, FRESH_PATIENT, isNetworkError, pruneReads } from './net';
import {
  checklistEntryId,
  enqueue,
  flushQueue,
  progressEntryId,
  type ChecklistPayload,
  type NewEntry,
  type PhotoPayload,
  type ProgressPayload,
  type QueueEntry,
  type SendResult,
} from './queueCore';

const BUCKET = 'project-media';
const RETRY_EVERY_MS = 60_000;

export interface SyncState {
  online: boolean;
  syncing: boolean;
  entries: QueueEntry[];
}

let state: SyncState = { online: typeof navigator === 'undefined' || navigator.onLine !== false, syncing: false, entries: [] };
const listeners = new Set<() => void>();
const sentListeners = new Set<(entries: number) => void>();

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Called after waiting entries reached the server, e.g. to reload the numbers on screen. */
export function onSynced(listener: (entries: number) => void): () => void {
  sentListeners.add(listener);
  return () => sentListeners.delete(listener);
}

async function reloadEntries() {
  const userId = storedSession()?.user.id;
  try {
    const all = await idbQueueStore.all();
    setState({ entries: all.filter((e) => e.userId === userId).sort((a, b) => a.createdAt - b.createdAt) });
  } catch {
    // no IndexedDB (private window in some browsers): nothing can be waiting
  }
}

const failed = (error: { message: string }): SendResult =>
  isNetworkError(error) ? { result: 'offline' } : { result: 'rejected', message: error.message };

async function sendProgress(entry: Extract<QueueEntry, { kind: 'progress' }>): Promise<SendResult> {
  const { payload, assetId, userId, projectId } = entry;
  if (payload.workItems.length > 0) {
    const rows = payload.workItems.map((w) => ({ ...w, asset_id: assetId, updated_by: userId }));
    const { error } = await supabase.from('asset_work_items').upsert(rows, { onConflict: 'asset_id,work_item_key' });
    if (error) return failed(error);
  }
  const { error: logError } = await supabase
    .from('asset_daily_log')
    .upsert({ ...payload.dailyLog, asset_id: assetId, log_date: payload.logDate, updated_by: userId }, { onConflict: 'asset_id,log_date' });
  if (logError) return failed(logError);
  if (Object.keys(payload.asset).length > 0) {
    const { error } = await supabase.from('assets').update(payload.asset).eq('id', assetId);
    if (error) return failed(error);
  }
  await supabase.from('activity_log').insert({
    project_id: projectId,
    user_id: userId,
    action_type: 'daily_progress_update',
    details: { asset_id: assetId, log_date: payload.logDate, entered_offline_at: new Date(entry.createdAt).toISOString() },
  });
  return { result: 'sent' };
}

/** Safe to repeat: the file name is fixed when the photo is taken, and the row is only added when it is not there yet. */
export async function sendPhoto(p: {
  projectId: string;
  assetId: string;
  userId: string;
  payload: PhotoPayload;
}): Promise<{ error: { message: string } | null }> {
  const { payload } = p;
  const bucket = supabase.storage.from(BUCKET);
  const { error: uploadError } = await bucket.upload(payload.path, payload.blob, { contentType: payload.contentType });
  if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) return { error: uploadError };

  const fileUrl = bucket.getPublicUrl(payload.path).data.publicUrl;
  if (uploadError) {
    const { data, error } = await supabase.from('photos').select('id').eq('file_url', fileUrl).limit(1).setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT);
    if (error) return { error };
    if (data.length > 0) return { error: null };
  }
  const { error } = await supabase.from('photos').insert({
    project_id: p.projectId,
    asset_id: p.assetId,
    category: payload.category,
    file_url: fileUrl,
    gps_lat: payload.gps?.lat ?? null,
    gps_lng: payload.gps?.lng ?? null,
    caption: payload.caption,
    uploaded_by: p.userId,
    uploaded_at: payload.takenAt,
  });
  return { error };
}

async function sendChecklist(entry: Extract<QueueEntry, { kind: 'checklist' }>): Promise<SendResult> {
  const { payload, assetId, projectId, userId } = entry;
  const { data: current, error: readError } = await supabase
    .from('checklist_instances')
    .select('id, doc_no, rev, data')
    .eq('asset_id', assetId)
    .eq('template_key', payload.templateKey)
    .maybeSingle()
    .setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT);
  if (readError) return failed(readError);
  const { data, error } = await supabase
    .from('checklist_instances')
    .upsert(
      {
        project_id: projectId,
        asset_id: assetId,
        template_key: payload.templateKey,
        template_version: payload.templateVersion,
        doc_no: (payload.docNo ?? current?.doc_no) || null,
        rev: (payload.rev ?? current?.rev) || null,
        data: { ...((current?.data as Record<string, string> | undefined) ?? {}), ...payload.changes },
        ...(current ? {} : { created_by: userId }),
      },
      { onConflict: 'asset_id,template_key' },
    )
    .select('id')
    .single();
  if (error) return failed(error);
  await supabase.from('checklist_events').insert({
    instance_id: data.id,
    user_id: userId,
    action: 'save',
    detail: { entered_offline_at: new Date(entry.createdAt).toISOString() },
  });
  return { result: 'sent' };
}

async function send(entry: QueueEntry): Promise<SendResult> {
  try {
    if (entry.kind === 'progress') return await sendProgress(entry);
    if (entry.kind === 'checklist') return await sendChecklist(entry);
    const { error } = await sendPhoto(entry);
    return error ? failed(error) : { result: 'sent' };
  } catch (err) {
    return failed(err instanceof Error ? err : { message: String(err) });
  }
}

/** One tab at a time, so two open tabs never send the same entry twice. */
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  return navigator.locks ? (navigator.locks.request('field-offline-sync', fn) as Promise<T>) : fn();
}

let running: Promise<void> | null = null;
let again: Promise<void> | null = null;

export function syncNow(): Promise<void> {
  // An entry added while a round is running goes out in one more round right after it.
  if (running) {
    again ??= running.then(() => {
      again = null;
      return syncNow();
    });
    return again;
  }
  running = (async () => {
    const userId = storedSession()?.user.id;
    if (!userId || navigator.onLine === false) return;
    await reloadEntries();
    if (state.entries.length === 0) return;
    setState({ syncing: true });
    try {
      const { sent } = await withLock(() => flushQueue(idbQueueStore, userId, send));
      if (sent > 0) sentListeners.forEach((l) => l(sent));
    } finally {
      setState({ syncing: false });
      await reloadEntries();
    }
  })()
    .catch((err) => console.error('offline sync failed', err))
    .finally(() => {
      running = null;
    });
  return running;
}

async function add(entry: NewEntry): Promise<void> {
  await enqueue(idbQueueStore, entry);
  // Asks the browser not to clear this storage when the phone runs low on space. Best effort.
  void navigator.storage?.persist?.().catch(() => undefined);
  await reloadEntries();
}

interface Target {
  userId: string;
  projectId: string;
  assetId: string;
  assetCode: string;
}

export const queueProgress = (t: Target, payload: ProgressPayload) =>
  add({ ...t, id: progressEntryId(t.assetId, payload.logDate), kind: 'progress', payload });
export const queuePhoto = (t: Target, payload: PhotoPayload) => add({ ...t, id: `photo:${payload.path}`, kind: 'photo', payload });
export const queueChecklist = (t: Target, payload: ChecklistPayload) =>
  add({ ...t, id: checklistEntryId(t.assetId, payload.templateKey), kind: 'checklist', payload });

/** Waiting entries of one tower, oldest first (read from disk, not from the screen state). */
export async function pendingFor(assetId: string): Promise<QueueEntry[]> {
  const userId = storedSession()?.user.id;
  try {
    return (await idbQueueStore.all()).filter((e) => e.assetId === assetId && e.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function discardEntry(id: string): Promise<void> {
  await idbQueueStore.modify(id, () => null);
  await reloadEntries();
}

let started = false;

/** Called when a signed-in user opens a field or admin page: sends what is waiting and starts watching the connection. */
export function startOffline(): void {
  void reloadEntries().then(syncNow);
  if (started) return;
  started = true;
  window.addEventListener('online', () => {
    setState({ online: true });
    void syncNow();
  });
  window.addEventListener('offline', () => setState({ online: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow();
  });
  setInterval(() => {
    if (state.entries.length > 0) void syncNow();
  }, RETRY_EVERY_MS);
  void pruneReads().catch(() => undefined);
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('the app will not open without a connection', err));
  }
}
