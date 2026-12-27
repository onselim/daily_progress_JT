/** Offline queue: what is stored while there is no connection, how repeated saves are merged, and how the queue is sent.
 * No browser API in here (the store and the senders are passed in), so all of it is covered by tests. */

export interface WorkItemChange {
  work_item_key: string;
  percent_complete: number;
  status: string;
  completed_at: string | null;
  quantity_percent: number;
}

/** Only the fields that were really changed are sent later, so an old screen on one phone cannot undo what somebody else
 * entered in the meantime. */
export interface ProgressPayload {
  logDate: string;
  workItems: WorkItemChange[];
  dailyLog: Record<string, string | null>;
  asset: Record<string, string | number | null>;
}

export interface PhotoPayload {
  path: string;
  blob: Blob;
  contentType: string;
  category: string;
  caption: string | null;
  gps: { lat: number; lng: number } | null;
  takenAt: string;
}

export interface ChecklistPayload {
  templateKey: string;
  templateVersion: number;
  changes: Record<string, string>;
  /** undefined = not changed */
  docNo?: string;
  rev?: string;
}

interface EntryBase {
  id: string;
  /** new value on every write; a sent entry is only removed when nobody changed it while it was being sent */
  version: string;
  userId: string;
  projectId: string;
  assetId: string;
  assetCode: string;
  createdAt: number;
  attempts: number;
  /** set when the server refused the entry (as opposed to "no connection") */
  error: string | null;
}

export type QueueEntry =
  | (EntryBase & { kind: 'progress'; payload: ProgressPayload })
  | (EntryBase & { kind: 'photo'; payload: PhotoPayload })
  | (EntryBase & { kind: 'checklist'; payload: ChecklistPayload });

export type NewEntry = QueueEntry extends infer T ? (T extends QueueEntry ? Omit<T, 'version' | 'createdAt' | 'attempts' | 'error'> : never) : never;

export interface QueueStore {
  all(): Promise<QueueEntry[]>;
  /** atomic read-modify-write of one entry; returning null deletes it, undefined leaves it alone */
  modify(id: string, fn: (current: QueueEntry | undefined) => QueueEntry | null | undefined): Promise<void>;
}

export function progressEntryId(assetId: string, logDate: string): string {
  return `progress:${assetId}:${logDate}`;
}
export function checklistEntryId(assetId: string, templateKey: string): string {
  return `checklist:${assetId}:${templateKey}`;
}

function newVersion(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function mergeProgress(older: ProgressPayload, newer: ProgressPayload): ProgressPayload {
  const byKey = new Map(older.workItems.map((w) => [w.work_item_key, w]));
  for (const w of newer.workItems) byKey.set(w.work_item_key, w);
  return {
    logDate: newer.logDate,
    workItems: [...byKey.values()],
    dailyLog: { ...older.dailyLog, ...newer.dailyLog },
    asset: { ...older.asset, ...newer.asset },
  };
}

export function mergeChecklist(older: ChecklistPayload, newer: ChecklistPayload): ChecklistPayload {
  return {
    templateKey: newer.templateKey,
    templateVersion: newer.templateVersion,
    changes: { ...older.changes, ...newer.changes },
    docNo: newer.docNo ?? older.docNo,
    rev: newer.rev ?? older.rev,
  };
}

/** Adds an entry, or merges it into the waiting entry of the same tower and day / checklist. */
export async function enqueue(store: QueueStore, entry: NewEntry): Promise<void> {
  await store.modify(entry.id, (current) => {
    const base = { version: newVersion(), createdAt: current?.createdAt ?? Date.now(), attempts: 0, error: null };
    // A different user on the same phone: never mix one person's entries into another's.
    if (current && current.userId !== entry.userId) throw new Error('Another user has unsent data for this tower on this device');
    if (current?.kind === 'progress' && entry.kind === 'progress') {
      return { ...entry, ...base, payload: mergeProgress(current.payload, entry.payload) };
    }
    if (current?.kind === 'checklist' && entry.kind === 'checklist') {
      return { ...entry, ...base, payload: mergeChecklist(current.payload, entry.payload) };
    }
    return { ...entry, ...base } as QueueEntry;
  });
}

/** sent = accepted by the server; offline = no connection, try again later; rejected = the server refused it. */
export type SendResult = { result: 'sent' } | { result: 'offline' } | { result: 'rejected'; message: string };

/** Sends the waiting entries of one user, oldest first. Stops at the first connection problem; a refused entry is kept with
 * its message and does not block the others. */
export async function flushQueue(
  store: QueueStore,
  userId: string,
  send: (entry: QueueEntry) => Promise<SendResult>,
): Promise<{ sent: number; rejected: number; offline: boolean }> {
  const entries = (await store.all()).filter((e) => e.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
  let sent = 0;
  let rejected = 0;
  for (const entry of entries) {
    const res = await send(entry);
    if (res.result === 'offline') return { sent, rejected, offline: true };
    if (res.result === 'sent') sent++;
    else rejected++;
    await store.modify(entry.id, (current) => {
      if (!current || current.version !== entry.version) return undefined; // changed meanwhile: goes out in the next round
      if (res.result === 'sent') return null;
      return { ...current, attempts: current.attempts + 1, error: res.message };
    });
  }
  return { sent, rejected, offline: false };
}

export interface ProgressFormState {
  statusByKey: Record<string, string>;
  completedDateByKey: Record<string, string>;
  quantityPercentByKey: Record<string, number>;
  siteAccessStatus: string;
  restrictionReason: string;
  completedToday: string;
  plannedTomorrow: string;
  notes: string;
  soilType: number | null;
}

const PERCENT_BY_STATUS: Record<string, number> = { not_started: 0, in_progress: 50, completed: 100 };

/** What the user changed on the tower form, compared with what was loaded. */
export function diffProgress(before: ProgressFormState, now: ProgressFormState, itemKeys: string[], logDate: string): ProgressPayload {
  const workItems: WorkItemChange[] = [];
  for (const key of itemKeys) {
    const status = now.statusByKey[key] ?? 'not_started';
    const date = status === 'completed' ? now.completedDateByKey[key] || logDate : null;
    const quantity = now.quantityPercentByKey[key] ?? 100;
    const oldStatus = before.statusByKey[key] ?? 'not_started';
    const oldDate = oldStatus === 'completed' ? before.completedDateByKey[key] || logDate : null;
    if (status === oldStatus && date === oldDate && quantity === (before.quantityPercentByKey[key] ?? 100)) continue;
    workItems.push({
      work_item_key: key,
      percent_complete: PERCENT_BY_STATUS[status] ?? 0,
      status,
      completed_at: date ? new Date(`${date}T12:00:00Z`).toISOString() : null,
      quantity_percent: quantity,
    });
  }

  const dailyLog: Record<string, string | null> = {};
  if (now.siteAccessStatus !== before.siteAccessStatus || now.restrictionReason !== before.restrictionReason) {
    dailyLog.site_access_status = now.siteAccessStatus;
    dailyLog.restriction_reason = now.siteAccessStatus === 'restricted' ? now.restrictionReason || null : null;
  }
  if (now.completedToday.trim() !== before.completedToday.trim()) dailyLog.completed_today = now.completedToday.trim() || null;
  if (now.plannedTomorrow.trim() !== before.plannedTomorrow.trim()) dailyLog.planned_tomorrow = now.plannedTomorrow.trim() || null;

  const asset: Record<string, string | number | null> = {};
  if (now.notes !== before.notes) asset.notes = now.notes;
  if (now.soilType !== before.soilType && now.soilType != null) asset.soil_type = now.soilType;

  return { logDate, workItems, dailyLog, asset };
}

/** Puts waiting changes on top of loaded values, so a tower opened again without a connection shows what was entered. */
export function applyProgress(state: ProgressFormState, payload: ProgressPayload, today: string): ProgressFormState {
  const next: ProgressFormState = {
    ...state,
    statusByKey: { ...state.statusByKey },
    completedDateByKey: { ...state.completedDateByKey },
    quantityPercentByKey: { ...state.quantityPercentByKey },
  };
  for (const w of payload.workItems) {
    next.statusByKey[w.work_item_key] = w.status;
    if (w.completed_at) next.completedDateByKey[w.work_item_key] = w.completed_at.slice(0, 10);
    next.quantityPercentByKey[w.work_item_key] = w.quantity_percent;
  }
  if (payload.logDate === today) {
    const log = payload.dailyLog;
    if ('site_access_status' in log) next.siteAccessStatus = log.site_access_status ?? 'normal';
    if ('restriction_reason' in log) next.restrictionReason = log.restriction_reason ?? '';
    if ('completed_today' in log) next.completedToday = log.completed_today ?? '';
    if ('planned_tomorrow' in log) next.plannedTomorrow = log.planned_tomorrow ?? '';
  }
  if ('notes' in payload.asset) next.notes = String(payload.asset.notes ?? '');
  if ('soil_type' in payload.asset) next.soilType = Number(payload.asset.soil_type);
  return next;
}

export function diffChecklist(before: Record<string, string>, now: Record<string, string>): Record<string, string> {
  const changes: Record<string, string> = {};
  for (const [key, value] of Object.entries(now)) if ((before[key] ?? '') !== value) changes[key] = value;
  for (const key of Object.keys(before)) if (!(key in now)) changes[key] = '';
  return changes;
}
