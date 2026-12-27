import { supabase } from '../supabase';
import type { ChecklistInstance } from '../checklists/useChecklist';
import { readChecklistBranding } from '../checklists/branding';
import { readProjectModules } from '../modules';
import { getSnapshot, putSnapshot } from './db';
import { FRESH_ONLY_HEADER, FRESH_PATIENT } from './net';

/** A copy of every tower of one project, kept on the device, so that any tower can be opened without a connection -- not
 * only the ones that were looked at before. */

export const EDITOR_ASSET_COLUMNS =
  'id, asset_code, asset_type, station, notes, lat, lng, x, y, z, leg1_ext_m, leg2_ext_m, leg3_ext_m, leg4_ext_m, soil_type';

export interface EditorAsset {
  id: string;
  asset_code: string;
  asset_type: string | null;
  station: string | null;
  notes: string | null;
  lat: number | null;
  lng: number | null;
  x: number | null;
  y: number | null;
  z: number | null;
  leg1_ext_m: number | null;
  leg2_ext_m: number | null;
  leg3_ext_m: number | null;
  leg4_ext_m: number | null;
  soil_type: number | null;
}
export interface EditorWorkItem {
  asset_id: string;
  work_item_key: string;
  percent_complete: number;
  completed_at: string | null;
  quantity_percent: number | null;
}
export interface EditorLog {
  asset_id: string;
  site_access_status: string | null;
  restriction_reason: string | null;
  completed_today: string | null;
  planned_tomorrow: string | null;
}

interface ProjectSnapshot {
  projectId: string;
  takenAt: number;
  logDate: string;
  assets: EditorAsset[];
  workItems: EditorWorkItem[];
  logs: EditorLog[];
  checklists: ChecklistInstance[];
}

const PAGE_SIZE = 1000;
const MAX_AGE_MS = 15 * 60_000;

/** Reads every page of a query (the server returns at most 1000 rows at a time). Throws on error: half a copy is worse than
 * the previous complete one. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const chunk = (data ?? []) as T[];
    rows.push(...chunk);
    if (chunk.length < PAGE_SIZE) return rows;
  }
}

const inFlight = new Map<string, Promise<void>>();

export function refreshSnapshot(projectId: string, today: string, force = false): Promise<void> {
  if (navigator.onLine === false) return Promise.resolve();
  let job = inFlight.get(projectId);
  if (!job) {
    job = (async () => {
      const old = await getSnapshot<ProjectSnapshot>(projectId);
      if (!force && old && old.logDate === today && Date.now() - old.takenAt < MAX_AGE_MS) return;
      const [assets, workItems, logs, checklists] = await Promise.all([
        readAll<EditorAsset>((a, b) => supabase.from('assets').select(EDITOR_ASSET_COLUMNS).eq('project_id', projectId).order('id').range(a, b).setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT)),
        readAll<EditorWorkItem>((a, b) =>
          supabase
            .from('asset_work_items')
            .select('asset_id, work_item_key, percent_complete, completed_at, quantity_percent, asset:assets!inner(project_id)')
            .eq('asset.project_id', projectId)
            .order('id')
            .range(a, b).setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT),
        ),
        readAll<EditorLog>((a, b) =>
          supabase
            .from('asset_daily_log')
            .select('asset_id, site_access_status, restriction_reason, completed_today, planned_tomorrow, asset:assets!inner(project_id)')
            .eq('asset.project_id', projectId)
            .eq('log_date', today)
            .order('id')
            .range(a, b).setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT),
        ),
        readAll<ChecklistInstance>((a, b) =>
          supabase
            .from('checklist_instances')
            .select('id, project_id, asset_id, template_key, template_version, doc_no, rev, data, gates, updated_at')
            .eq('project_id', projectId)
            .order('id')
            .range(a, b).setHeader(FRESH_ONLY_HEADER, FRESH_PATIENT),
        ),
      ]);
      // Settings of the checklist page: reading them once leaves a copy on the device (see fetchForApp).
      await Promise.all([readProjectModules(projectId), readChecklistBranding(projectId)]);
      await putSnapshot({ projectId, takenAt: Date.now(), logDate: today, assets, workItems, logs, checklists } as ProjectSnapshot);
    })()
      .catch((err) => console.warn('offline copy not refreshed', err))
      .finally(() => inFlight.delete(projectId));
    inFlight.set(projectId, job);
  }
  return job;
}

export async function assetFromSnapshot(projectId: string, assetId: string, today: string) {
  const snap = await getSnapshot<ProjectSnapshot>(projectId).catch(() => null);
  const asset = snap?.assets.find((a) => a.id === assetId);
  if (!snap || !asset) return null;
  return {
    asset,
    workItems: snap.workItems.filter((w) => w.asset_id === assetId),
    log: snap.logDate === today ? (snap.logs.find((l) => l.asset_id === assetId) ?? null) : null,
  };
}

/** `known: false` = there is no copy of this project on the device, so it is not known whether a checklist exists. */
export async function checklistFromSnapshot(projectId: string, assetId: string, templateKey: string): Promise<{ known: boolean; instance: ChecklistInstance | null }> {
  const snap = await getSnapshot<ProjectSnapshot>(projectId).catch(() => null);
  if (!snap) return { known: false, instance: null };
  return { known: true, instance: snap.checklists.find((c) => c.asset_id === assetId && c.template_key === templateKey) ?? null };
}
