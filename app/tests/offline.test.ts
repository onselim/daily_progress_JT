import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { compressImage, jpegName, targetSize } from '../src/lib/compressImage.ts';
import { isNetworkError } from '../src/lib/offline/net.ts';
import {
  applyProgress,
  checklistEntryId,
  diffChecklist,
  diffProgress,
  enqueue,
  flushQueue,
  progressEntryId,
  type NewEntry,
  type ProgressFormState,
  type ProgressPayload,
  type QueueEntry,
  type QueueStore,
} from '../src/lib/offline/queueCore.ts';

const TODAY = '2026-12-27';
let entries: Map<string, QueueEntry>;
let store: QueueStore;

beforeEach(() => {
  entries = new Map();
  store = {
    all: async () => [...entries.values()],
    modify: async (id, fn) => {
      const next = fn(entries.get(id));
      if (next === null) entries.delete(id);
      else if (next) entries.set(id, next);
    },
  };
});

const empty: ProgressFormState = {
  statusByKey: {},
  completedDateByKey: {},
  quantityPercentByKey: {},
  siteAccessStatus: 'normal',
  restrictionReason: '',
  completedToday: '',
  plannedTomorrow: '',
  notes: '',
  soilType: 3,
};
const progress = (assetId: string, payload: Partial<ProgressPayload>, userId = 'u1'): NewEntry => ({
  id: progressEntryId(assetId, TODAY),
  kind: 'progress',
  userId,
  projectId: 'p',
  assetId,
  assetCode: assetId,
  payload: { logDate: TODAY, workItems: [], dailyLog: {}, asset: {}, ...payload },
});
const item = (key: string, status = 'completed') => ({
  work_item_key: key,
  status,
  percent_complete: status === 'completed' ? 100 : 50,
  completed_at: status === 'completed' ? `${TODAY}T12:00:00.000Z` : null,
  quantity_percent: 100,
});

test('only changed fields are kept', () => {
  const before = { ...empty, statusByKey: { ex: 'completed', co: 'in_progress' }, completedDateByKey: { ex: '2026-12-01' }, notes: 'a' };
  const now = { ...before, statusByKey: { ex: 'completed', co: 'completed' }, completedToday: ' poured ' };
  const p = diffProgress(before, now, ['ex', 'co', 'er'], TODAY);
  assert.deepEqual(p.workItems, [item('co')]);
  assert.deepEqual(p.dailyLog, { completed_today: 'poured' });
  assert.deepEqual(p.asset, {});
});

test('a changed completion date and a cleared text are changes too', () => {
  const before = { ...empty, statusByKey: { ex: 'completed' }, completedDateByKey: { ex: '2026-12-01' }, plannedTomorrow: 'x', notes: 'n' };
  const p = diffProgress(before, { ...before, completedDateByKey: { ex: '2026-12-02' }, plannedTomorrow: '', notes: '' }, ['ex'], TODAY);
  assert.equal(p.workItems[0].completed_at, '2026-12-02T12:00:00.000Z');
  assert.deepEqual(p.dailyLog, { planned_tomorrow: null });
  assert.deepEqual(p.asset, { notes: '' });
});

test('waiting changes are shown when the tower is opened again', () => {
  const now = { ...empty, statusByKey: { ex: 'completed' }, siteAccessStatus: 'restricted', restrictionReason: 'no_access', notes: 'mud', soilType: 2 };
  const p = diffProgress(empty, now, ['ex'], TODAY);
  const shown = applyProgress(empty, p, TODAY);
  assert.deepEqual({ ...shown, completedDateByKey: {}, quantityPercentByKey: {} }, now);
  // the next day the progress is still shown, yesterday's site access is not
  assert.equal(applyProgress(empty, p, '2026-12-28').siteAccessStatus, 'normal');
  assert.equal(applyProgress(empty, p, '2026-12-28').statusByKey.ex, 'completed');
});

test('saving a tower twice makes one entry with both changes', async () => {
  await enqueue(store, progress('T1', { workItems: [item('ex', 'in_progress')], asset: { notes: 'a' } }));
  await enqueue(store, progress('T1', { workItems: [item('ex'), item('co')], dailyLog: { completed_today: 'x' } }));
  assert.equal(entries.size, 1);
  const e = [...entries.values()][0];
  assert.ok(e.kind === 'progress');
  assert.deepEqual(e.payload.workItems, [item('ex'), item('co')]);
  assert.deepEqual(e.payload.asset, { notes: 'a' });
  assert.deepEqual(e.payload.dailyLog, { completed_today: 'x' });
});

test('one user never overwrites or sends the entries of another', async () => {
  await enqueue(store, progress('T1', { workItems: [item('ex')] }, 'u1'));
  await assert.rejects(enqueue(store, progress('T1', { workItems: [item('co')] }, 'u2')));
  const sent: string[] = [];
  await flushQueue(store, 'u2', async (e) => (sent.push(e.id), { result: 'sent' }));
  assert.deepEqual(sent, []);
  assert.equal(entries.size, 1);
});

test('sending: accepted entries go, refused ones stay with their message and do not block', async () => {
  for (const id of ['T1', 'T2', 'T3']) await enqueue(store, progress(id, {}));
  const r = await flushQueue(store, 'u1', async (e) => (e.assetId === 'T2' ? { result: 'rejected', message: 'no permission' } : { result: 'sent' }));
  assert.deepEqual(r, { sent: 2, rejected: 1, offline: false });
  assert.deepEqual([...entries.values()].map((e) => [e.assetId, e.error, e.attempts]), [['T2', 'no permission', 1]]);
});

test('no connection: everything stays, nothing is marked as refused', async () => {
  for (const id of ['T1', 'T2']) await enqueue(store, progress(id, {}));
  let tries = 0;
  const r = await flushQueue(store, 'u1', async () => (tries++, { result: 'offline' }));
  assert.equal(r.offline, true);
  assert.equal(tries, 1);
  assert.deepEqual([...entries.values()].map((e) => e.error), [null, null]);
});

test('an entry changed while it is being sent is not lost', async () => {
  await enqueue(store, progress('T1', { workItems: [item('ex')] }));
  await flushQueue(store, 'u1', async () => {
    await enqueue(store, progress('T1', { workItems: [item('co')] }));
    return { result: 'sent' };
  });
  const e = entries.get(progressEntryId('T1', TODAY));
  assert.ok(e?.kind === 'progress');
  assert.deepEqual(e.payload.workItems.map((w) => w.work_item_key), ['ex', 'co']);
});

test('checklist: only changed boxes, cleared ones included, merged on repeat', async () => {
  assert.deepEqual(diffChecklist({ a: '1', b: '2' }, { a: '1', b: '', c: '3' }), { b: '', c: '3' });
  assert.deepEqual(diffChecklist({ a: '1' }, {}), { a: '' });
  const base = { id: checklistEntryId('T1', 'foundation'), kind: 'checklist' as const, userId: 'u1', projectId: 'p', assetId: 'T1', assetCode: 'T1' };
  await enqueue(store, { ...base, payload: { templateKey: 'foundation', templateVersion: 1, changes: { a: '1' }, docNo: 'D1' } });
  await enqueue(store, { ...base, payload: { templateKey: 'foundation', templateVersion: 1, changes: { b: '2' } } });
  const e = entries.get(base.id);
  assert.ok(e?.kind === 'checklist');
  assert.deepEqual(e.payload.changes, { a: '1', b: '2' });
  assert.equal(e.payload.docNo, 'D1');
});

test('connection problems and refusals are told apart', () => {
  assert.equal(isNetworkError({ message: 'TypeError: Failed to fetch', code: '' }), true);
  assert.equal(isNetworkError({ message: 'TypeError: Load failed' }), true); // Safari
  assert.equal(isNetworkError({ message: 'NetworkError when attempting to fetch resource.' }), true); // Firefox
  assert.equal(isNetworkError({ message: 'AbortError: Failed to fetch: timed out', code: '' }), true);
  assert.equal(isNetworkError({ message: 'new row violates row-level security policy', code: '42501' }), false);
  assert.equal(isNetworkError({ message: 'The object exceeded the maximum allowed size', status: 413 }), false);
  assert.equal(isNetworkError(null), false);
});

test('photo size: long side at most 2048, never enlarged', () => {
  assert.deepEqual(targetSize(4000, 3000), { width: 2048, height: 1536 });
  assert.deepEqual(targetSize(3000, 4000), { width: 1536, height: 2048 });
  assert.deepEqual(targetSize(800, 600), { width: 800, height: 600 });
  assert.equal(jpegName('IMG 1.HEIC'), 'IMG 1.jpg');
});

test('photo that cannot be opened is sent as it is', async () => {
  const f = new File([new Uint8Array(600_000)], 'x.heic', { type: 'image/heic' });
  assert.equal(await compressImage(f), f);
});
