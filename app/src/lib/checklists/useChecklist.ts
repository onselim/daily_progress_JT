import { useCallback, useEffect, useRef, useState } from 'react';
import { storedSession, supabase } from '../supabase';
import type { ChecklistData, GatesState } from './types';
import { FRESH_ONLY_HEADER, FRESH_SOON, isNetworkError } from '../offline/net';
import { diffChecklist, type ChecklistPayload } from '../offline/queueCore';
import { checklistFromSnapshot } from '../offline/snapshot';
import { pendingFor, queueChecklist, syncNow } from '../offline/sync';

export interface ChecklistInstance {
  id: string;
  project_id: string;
  asset_id: string;
  template_key: string;
  template_version: number;
  doc_no: string | null;
  rev: string | null;
  data: ChecklistData;
  gates: GatesState;
  updated_at: string;
}

const COLUMNS = 'id, project_id, asset_id, template_key, template_version, doc_no, rev, data, gates, updated_at';

/** Loads the checklist of one tower for one template (null until the first save) and saves it back. */
export function useChecklist(projectId: string | undefined, assetId: string | undefined, templateKey: string, templateVersion: number) {
  const [instance, setInstance] = useState<ChecklistInstance | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** true = no connection and this tower is not on the device either */
  const [notOnDevice, setNotOnDevice] = useState(false);
  /** Values as loaded; without a connection only what differs from them is kept for sending. */
  const baseline = useRef<{ data: ChecklistData; docNo: string; rev: string }>({ data: {}, docNo: '', rev: '' });
  /** Send only the changed fields: something is still waiting, or the form was filled from an old copy. */
  const changesOnly = useRef(false);

  useEffect(() => {
    if (!projectId || !assetId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      const { data, error: err } = await supabase
        .from('checklist_instances')
        .select(COLUMNS)
        .eq('asset_id', assetId)
        .eq('template_key', templateKey)
        .maybeSingle()
        .setHeader(FRESH_ONLY_HEADER, FRESH_SOON);
      let found = (data as ChecklistInstance | null) ?? null;
      let known = true;
      const offline = !!err && isNetworkError(err);
      if (offline) {
        const copy = await checklistFromSnapshot(projectId, assetId, templateKey);
        found = copy.instance;
        known = copy.known;
      }
      const waiting = (await pendingFor(assetId)).find((e) => e.kind === 'checklist' && e.payload.templateKey === templateKey);
      if (cancelled) return;
      if (waiting?.kind === 'checklist') {
        const p = waiting.payload;
        const base: ChecklistInstance = found ?? {
          id: '',
          project_id: projectId,
          asset_id: assetId,
          template_key: templateKey,
          template_version: templateVersion,
          doc_no: null,
          rev: null,
          data: {},
          gates: {},
          updated_at: '',
        };
        found = { ...base, data: { ...base.data, ...p.changes }, doc_no: p.docNo ?? base.doc_no, rev: p.rev ?? base.rev };
      }
      changesOnly.current = offline || !!waiting;
      baseline.current = { data: found?.data ?? {}, docNo: found?.doc_no ?? '', rev: found?.rev ?? '' };
      if (err && !offline) setError(err.message);
      setNotOnDevice(!known);
      setInstance(found);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, assetId, templateKey, templateVersion]);

  /** Creates the row on first save, updates it afterwards. Approval state (`gates`) is never sent from here: only the
   * approval workflow (Edge Functions, service role) may change it, so saving can never overwrite an approval. */
  const save = useCallback(
    async (
      payload: { data: ChecklistData; doc_no: string; rev: string },
      event: { action: string; detail?: Record<string, unknown> },
      assetCode: string,
    ): Promise<{ error: string | null; id: string | null; queued?: boolean }> => {
      if (!projectId || !assetId) return { error: 'No tower', id: null };

      /** Keeps the changes on this device and tries to send them. */
      async function saveToQueue(userId: string) {
        const before = baseline.current;
        const change: ChecklistPayload = { templateKey, templateVersion, changes: diffChecklist(before.data, payload.data) };
        if (payload.doc_no !== before.docNo) change.docNo = payload.doc_no;
        if (payload.rev !== before.rev) change.rev = payload.rev;
        try {
          await queueChecklist({ userId, projectId: projectId!, assetId: assetId!, assetCode }, change);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err), id: null };
        }
        baseline.current = { data: payload.data, docNo: payload.doc_no, rev: payload.rev };
        changesOnly.current = true;
        await syncNow();
        const left = (await pendingFor(assetId!)).find((e) => e.kind === 'checklist' && e.payload.templateKey === templateKey);
        if (left) return { error: left.error, id: null, queued: !left.error };
        const { data: row } = await supabase
          .from('checklist_instances')
          .select(COLUMNS)
          .eq('asset_id', assetId!)
          .eq('template_key', templateKey)
          .maybeSingle()
          .setHeader(FRESH_ONLY_HEADER, FRESH_SOON);
        if (row) setInstance(row as ChecklistInstance);
        return { error: null, id: (row?.id as string | undefined) ?? null };
      }

      const signedInId = storedSession()?.user.id;
      if (signedInId && (navigator.onLine === false || changesOnly.current)) return saveToQueue(signedInId);

      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id ?? signedInId ?? null;
      const row = {
        project_id: projectId,
        asset_id: assetId,
        template_key: templateKey,
        template_version: templateVersion,
        doc_no: payload.doc_no || null,
        rev: payload.rev || null,
        data: payload.data,
        ...(instance ? {} : { created_by: userId }),
      };
      const { data, error: err } = await supabase
        .from('checklist_instances')
        .upsert(row, { onConflict: 'asset_id,template_key' })
        .select(COLUMNS)
        .single();
      if (err && isNetworkError(err) && signedInId) return saveToQueue(signedInId);
      if (err || !data) return { error: err?.message ?? 'Save failed', id: null };
      baseline.current = { data: payload.data, docNo: payload.doc_no, rev: payload.rev };
      setInstance(data as ChecklistInstance);
      await supabase.from('checklist_events').insert({ instance_id: data.id, user_id: userId, action: event.action, detail: event.detail ?? {} });
      return { error: null, id: data.id as string };
    },
    [projectId, assetId, templateKey, templateVersion, instance],
  );

  /** Re-reads the row (approvals made through the e-mail links show up here). */
  const reload = useCallback(async () => {
    if (!assetId) return;
    const { data } = await supabase.from('checklist_instances').select(COLUMNS).eq('asset_id', assetId).eq('template_key', templateKey).maybeSingle().setHeader(FRESH_ONLY_HEADER, FRESH_SOON);
    if (data) setInstance(data as ChecklistInstance);
  }, [assetId, templateKey]);

  /** Submits (or re-sends) one approval stage: the Edge Function marks it submitted and e-mails the Consultant / Employer contacts. */
  const notifyGate = useCallback(async (instanceId: string, gate: string): Promise<{ error: string | null; sent: string[]; missing: string[] }> => {
    const { data, error: err } = await supabase.functions.invoke('checklist-notify', { body: { instanceId, gate } });
    if (err) {
      let msg = err.message;
      const ctx = (err as { context?: Response }).context;
      if (ctx && typeof ctx.json === 'function') {
        try {
          const body = await ctx.json();
          if (body?.error) msg = String(body.error);
        } catch {
          /* keep the generic message */
        }
      }
      return { error: msg, sent: [], missing: [] };
    }
    return { error: null, sent: (data?.sent as string[]) ?? [], missing: (data?.missing as string[]) ?? [] };
  }, []);

  /** Admin only: reopens an approval stage (approvals and pending e-mail links are voided). */
  const resetGate = useCallback(async (instanceId: string, gate: string): Promise<string | null> => {
    const { error: err } = await supabase.rpc('checklist_reset_gate', { p_instance_id: instanceId, p_gate: gate });
    return err ? err.message : null;
  }, []);

  /** Admin only (database policy): deletes the whole checklist with its approvals and audit trail. */
  const deleteChecklist = useCallback(async (instanceId: string): Promise<string | null> => {
    const { error: err } = await supabase.from('checklist_instances').delete().eq('id', instanceId);
    if (err) return err.message;
    setInstance(null);
    return null;
  }, []);

  return { instance, loading, error, notOnDevice, save, reload, notifyGate, resetGate, deleteChecklist };
}
