import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/AuthContext';
import { useWorkItemsConfig, type WorkItemConfig } from '../lib/useProjectConfig';
import {
  useFoundationTypesConfig,
  getFoundationTypeForAsset,
  getFoundationOptionsForAsset,
} from '../lib/useFoundationTypesConfig';
import { useAssetPhotos, type AssetPhoto } from '../lib/useAssetPhotos';
import { uploadAssetPhoto } from '../lib/uploadAssetPhoto';
import { deleteAssetPhoto } from '../lib/deleteAssetPhoto';
import { useAssetDocuments, type AssetDocument } from '../lib/useAssetDocuments';
import { uploadAssetDocument } from '../lib/uploadAssetDocument';
import { deleteAssetDocument } from '../lib/deleteAssetDocument';
import { renameAssetDocument } from '../lib/renameDocument';
import { RenamableText } from './RenamableText';
import { WindyPopup } from './WindyPopup';
import { DeleteAssetDialog } from './DeleteAssetDialog';
import { Stub3dModal } from './Stub3dModal';
import { ChecklistLink } from './checklists/ChecklistLink';
import './checklists/checklist.css';
import { utmToLatLng } from '../lib/utmToLatLng';
import { arExcavationUrl, arStringingUrl, stubSettingsUrl } from '../lib/arLinks';
import { FRESH_ONLY_HEADER, FRESH_SOON, isNetworkError } from '../lib/offline/net';
import { applyProgress, diffProgress, type ProgressFormState } from '../lib/offline/queueCore';
import { onSynced, pendingFor, queueProgress, syncNow } from '../lib/offline/sync';
import { EDITOR_ASSET_COLUMNS, assetFromSnapshot, type EditorAsset, type EditorLog, type EditorWorkItem } from '../lib/offline/snapshot';
import { useLanguage } from '../lib/i18n/LanguageContext';
import type { TranslationKey } from '../lib/i18n/translations/en';

type WorkItemStatus = 'not_started' | 'in_progress' | 'completed';

// Work items that get a per-tower test-report/certificate upload (in addition to photos),
// per the client's "Menu eklemeleri" spec: Soil Investigation Report, Concrete Test Cube
// results, Backfill test results, Earthing measurement results.
// Document type names are standardized engineering/test-report terms -- kept in English
// even though the rest of the chrome around them is translated.
const DOCUMENT_ENABLED_KEYS: Record<string, string> = {
  si_sw: 'Soil Investigation Report',
  fn_co: 'Concrete Test Cube results',
  fn_bf: 'Backfill test results',
  er_te: 'Earthing measurement results',
};

const STATUS_OPTIONS: { value: WorkItemStatus; labelKey: TranslationKey }[] = [
  { value: 'not_started', labelKey: 'status.notStarted' },
  { value: 'in_progress', labelKey: 'status.inProgress' },
  { value: 'completed', labelKey: 'status.completed' },
];

const RESTRICTION_REASONS: { value: string; labelKey: TranslationKey }[] = [
  { value: 'not_approved', labelKey: 'restriction.notApproved' },
  { value: 'no_permit', labelKey: 'restriction.noPermit' },
  { value: 'no_access', labelKey: 'restriction.noAccess' },
  { value: 'land_owner_problem', labelKey: 'restriction.landOwnerProblem' },
  { value: 'other', labelKey: 'restriction.other' },
];

const PERCENT_BY_STATUS: Record<WorkItemStatus, number> = {
  not_started: 0,
  in_progress: 50,
  completed: 100,
};

const ITEM_STATUS_COLOR: Record<WorkItemStatus, string> = {
  not_started: '#3d4259',
  in_progress: '#00d4aa',
  completed: '#3b82f6',
};

const LOCATION_PHOTO_CATEGORIES = new Set(['location', 'general', 'site']);

function statusFromPercent(percent: number): WorkItemStatus {
  if (percent <= 0) return 'not_started';
  if (percent >= 100) return 'completed';
  return 'in_progress';
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

interface EditorData {
  asset: EditorAsset | null;
  workItems: EditorWorkItem[];
  log: EditorLog | null;
  /** read from the copy on this device, which may be hours old */
  fromCopy?: boolean;
}

/** Reads one tower from the server, or from the copy on this device when there is no connection. null = neither has it. */
async function loadEditorData(projectId: string, assetId: string): Promise<EditorData | null> {
  const [assetRes, workItemsRes, logRes] = await Promise.all([
    supabase.from('assets').select(EDITOR_ASSET_COLUMNS).eq('id', assetId).maybeSingle().setHeader(FRESH_ONLY_HEADER, FRESH_SOON),
    supabase
      .from('asset_work_items')
      .select('asset_id, work_item_key, percent_complete, completed_at, quantity_percent')
      .eq('asset_id', assetId)
      .setHeader(FRESH_ONLY_HEADER, FRESH_SOON),
    supabase
      .from('asset_daily_log')
      .select('asset_id, site_access_status, restriction_reason, completed_today, planned_tomorrow')
      .eq('asset_id', assetId)
      .eq('log_date', todayIso())
      .maybeSingle()
      .setHeader(FRESH_ONLY_HEADER, FRESH_SOON),
  ]);
  if ([assetRes.error, workItemsRes.error, logRes.error].some((e) => e && isNetworkError(e))) {
    const copy = await assetFromSnapshot(projectId, assetId, todayIso());
    return copy && { ...copy, fromCopy: true };
  }
  return {
    asset: assetRes.data as EditorAsset | null,
    workItems: (workItemsRes.data ?? []) as EditorWorkItem[],
    log: logRes.data as EditorLog | null,
  };
}

function groupColor(items: WorkItemConfig[], statusByKey: Record<string, WorkItemStatus>): string {
  const statuses = items.map((item) => statusByKey[item.key] ?? 'not_started');
  if (statuses.every((s) => s === 'completed')) return '#3b82f6';
  if (statuses.some((s) => s !== 'not_started')) return '#00d4aa';
  return '#3d4259';
}

function PhotoThumbs({
  photos,
  editable,
  deletingIds,
  onDelete,
  inline,
}: {
  photos: AssetPhoto[];
  editable: boolean;
  deletingIds: Set<string>;
  onDelete: (photo: AssetPhoto) => void;
  inline?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className={`photo-grid${inline ? ' photo-grid-inline' : ''}`}>
      {photos.map((p) => (
        <div key={p.id} className="photo-thumb-wrap">
          <a href={p.file_url} target="_blank" rel="noreferrer" className="photo-thumb" title={p.caption ?? undefined}>
            <img src={p.file_url} alt="" />
          </a>
          {p.caption && <span className="photo-caption">{p.caption}</span>}
          {editable && (
            <button
              type="button"
              className="photo-delete-btn"
              disabled={deletingIds.has(p.id)}
              onClick={() => onDelete(p)}
              title={t('assetEditor.deletePhoto')}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function DocumentLinks({
  documents,
  editable,
  deletingIds,
  onDelete,
  onRename,
}: {
  documents: AssetDocument[];
  editable: boolean;
  deletingIds: Set<string>;
  onDelete: (doc: AssetDocument) => void;
  onRename: (doc: AssetDocument, newName: string) => void;
}) {
  const { t } = useLanguage();
  return (
    <div className="doc-folder-body">
      {documents.map((d) => (
        <div key={d.id} className="doc-row">
          <RenamableText value={d.file_name} editable={editable} onRename={(name) => onRename(d, name)}>
            <a href={d.file_url} target="_blank" rel="noreferrer">
              {d.file_name}
            </a>
          </RenamableText>
          {editable && (
            <button
              type="button"
              className="items-editor-remove-btn"
              disabled={deletingIds.has(d.id)}
              onClick={() => onDelete(d)}
              title={t('assetEditor.deleteDocument')}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

interface AssetEditorProps {
  projectId: string;
  projectSlug: string;
  lineKmz?: { url: string; name: string } | null;
  assetId: string;
  coordinateSystem?: string | null;
  editable?: boolean;
  isAdmin?: boolean;
  knownAssetTypes?: string[];
  onSaved?: () => void;
  onDetailsSaved?: () => void;
  onDeleted?: () => void;
}

export function AssetEditor({
  projectId,
  projectSlug,
  lineKmz = null,
  assetId,
  coordinateSystem = null,
  editable = true,
  isAdmin = false,
  knownAssetTypes = [],
  onSaved,
  onDetailsSaved,
  onDeleted,
}: AssetEditorProps) {
  const { user } = useAuth();
  const { t, tLabel, n, language } = useLanguage();
  const { workItems, loading: workItemsLoading } = useWorkItemsConfig(projectId);
  const { foundationTypes } = useFoundationTypesConfig(projectId);
  const { photos, loading: photosLoading, refresh: refreshPhotos } = useAssetPhotos(assetId);
  const { documents: assetDocs, refresh: refreshAssetDocs } = useAssetDocuments(assetId);

  const [assetCode, setAssetCode] = useState('');
  const [assetType, setAssetType] = useState<string | null>(null);
  const [station, setStation] = useState<string | null>(null);
  const [assetX, setAssetX] = useState<number | null>(null);
  const [assetY, setAssetY] = useState<number | null>(null);
  const [assetZ, setAssetZ] = useState<number | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsMessage, setDetailsMessage] = useState<string | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showStub3d, setShowStub3d] = useState(false);
  const [showTowerDetails, setShowTowerDetails] = useState(false);
  const [notes, setNotes] = useState('');
  const [assetLatLng, setAssetLatLng] = useState<[number, number] | null>(null);
  const [legExtM, setLegExtM] = useState<(number | null)[] | null>(null);
  const [soilType, setSoilType] = useState<number | null>(null);
  const [showWindy, setShowWindy] = useState(false);
  const [statusByKey, setStatusByKey] = useState<Record<string, WorkItemStatus>>({});
  const [completedDateByKey, setCompletedDateByKey] = useState<Record<string, string>>({});
  const [quantityPercentByKey, setQuantityPercentByKey] = useState<Record<string, number>>({});
  const [siteAccessStatus, setSiteAccessStatus] = useState('normal');
  const [restrictionReason, setRestrictionReason] = useState('');
  const [completedToday, setCompletedToday] = useState('');
  const [plannedTomorrow, setPlannedTomorrow] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [notOnDevice, setNotOnDevice] = useState(false);
  /** Form values as loaded: only what differs from them is kept for sending later. */
  const baseline = useRef<ProgressFormState | null>(null);
  /** Send only the changed fields: something is still waiting, or the form was filled from an old copy. */
  const [changesOnly, setChangesOnly] = useState(false);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [expandedPhotoKey, setExpandedPhotoKey] = useState<string | null>(null);
  const [noteDraftByKey, setNoteDraftByKey] = useState<Record<string, string>>({});
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [expandedDocKey, setExpandedDocKey] = useState<string | null>(null);
  const [uploadingDocKey, setUploadingDocKey] = useState<string | null>(null);
  const [deletingDocIds, setDeletingDocIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMessage(null);

    Promise.all([loadEditorData(projectId, assetId), pendingFor(assetId)]).then(([loaded, pending]) => {
      if (cancelled) return;
      if (!loaded) {
        setNotOnDevice(true);
        setLoading(false);
        return;
      }
      setNotOnDevice(false);
      const { asset } = loaded;

      setAssetCode(asset?.asset_code ?? '');
      setAssetType(asset?.asset_type ?? null);
      setStation(asset?.station ?? null);
      setAssetX(asset?.x ?? null);
      setAssetY(asset?.y ?? null);
      setAssetZ(asset?.z ?? null);
      const legs = [
        asset?.leg1_ext_m,
        asset?.leg2_ext_m,
        asset?.leg3_ext_m,
        asset?.leg4_ext_m,
      ];
      setLegExtM(legs.every((v) => v == null) ? null : legs.map((v) => (v == null ? null : Number(v))));

      const rawLat = asset?.lat;
      const rawLng = asset?.lng;
      if (rawLat != null && rawLng != null) {
        setAssetLatLng([rawLat, rawLng]);
      } else if (asset?.x != null && asset?.y != null && coordinateSystem) {
        try {
          setAssetLatLng(utmToLatLng(asset.x, asset.y, coordinateSystem));
        } catch {
          setAssetLatLng(null);
        }
      } else {
        setAssetLatLng(null);
      }

      const next: Record<string, WorkItemStatus> = {};
      const nextDates: Record<string, string> = {};
      const nextQtyPercent: Record<string, number> = {};
      for (const item of loaded.workItems) {
        next[item.work_item_key] = statusFromPercent(Number(item.percent_complete));
        if (item.completed_at) nextDates[item.work_item_key] = item.completed_at.slice(0, 10);
        nextQtyPercent[item.work_item_key] = Number(item.quantity_percent ?? 100);
      }
      let form: ProgressFormState = {
        statusByKey: next,
        completedDateByKey: nextDates,
        quantityPercentByKey: nextQtyPercent,
        siteAccessStatus: loaded.log?.site_access_status ?? 'normal',
        restrictionReason: loaded.log?.restriction_reason ?? '',
        completedToday: loaded.log?.completed_today ?? '',
        plannedTomorrow: loaded.log?.planned_tomorrow ?? '',
        notes: asset?.notes ?? '',
        soilType: asset?.soil_type != null ? Number(asset.soil_type) : null,
      };
      // Entries of this tower that are still waiting on this device come on top of what was loaded.
      for (const entry of pending) if (entry.kind === 'progress') form = applyProgress(form, entry.payload, todayIso());
      setChangesOnly(!!loaded.fromCopy || pending.some((entry) => entry.kind === 'progress'));
      baseline.current = form;

      setStatusByKey(form.statusByKey as Record<string, WorkItemStatus>);
      setCompletedDateByKey(form.completedDateByKey);
      setQuantityPercentByKey(form.quantityPercentByKey);
      setSiteAccessStatus(form.siteAccessStatus);
      setRestrictionReason(form.restrictionReason);
      setCompletedToday(form.completedToday);
      setPlannedTomorrow(form.plannedTomorrow);
      setNotes(form.notes);
      setSoilType(form.soilType);

      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [projectId, assetId, coordinateSystem]);

  // Photos or entries taken without a connection have just been sent.
  useEffect(
    () =>
      onSynced(() => {
        void refreshPhotos();
      }),
    [refreshPhotos],
  );

  /** Keeps the changes on this device and tries to send them. */
  async function saveToQueue(form: ProgressFormState, userId: string) {
    const payload = diffProgress(baseline.current ?? form, form, workItems.map((w) => w.key), todayIso());
    try {
      await queueProgress({ userId, projectId, assetId, assetCode }, payload);
    } catch (err) {
      setMessage(t('common.saveFailed', { message: err instanceof Error ? err.message : String(err) }));
      return;
    }
    baseline.current = form;
    await syncNow();
    const left = (await pendingFor(assetId)).filter((entry) => entry.kind === 'progress');
    setChangesOnly(true);
    const refused = left.find((entry) => entry.error);
    if (refused) setMessage(t('common.saveFailed', { message: refused.error ?? '' }));
    else setMessage(left.length > 0 ? t('offline.savedOnDevice') : t('common.saved'));
    if (left.length === 0) onSaved?.();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setMessage(null);

    const form: ProgressFormState = {
      statusByKey,
      completedDateByKey,
      quantityPercentByKey,
      siteAccessStatus,
      restrictionReason,
      completedToday,
      plannedTomorrow,
      notes,
      soilType,
    };
    if (navigator.onLine === false || changesOnly) {
      await saveToQueue(form, user.id);
      setSaving(false);
      return;
    }

    const workItemRows = workItems.map((item) => {
      const status = statusByKey[item.key] ?? 'not_started';
      const completedDate = completedDateByKey[item.key] || todayIso();
      return {
        asset_id: assetId,
        work_item_key: item.key,
        percent_complete: PERCENT_BY_STATUS[status],
        status,
        completed_at: status === 'completed' ? new Date(`${completedDate}T12:00:00Z`).toISOString() : null,
        quantity_percent: quantityPercentByKey[item.key] ?? 100,
        updated_by: user.id,
      };
    });

    const [workItemsResult, dailyLogResult, assetResult] = await Promise.all([
      supabase.from('asset_work_items').upsert(workItemRows, { onConflict: 'asset_id,work_item_key' }),
      supabase.from('asset_daily_log').upsert(
        {
          asset_id: assetId,
          log_date: todayIso(),
          site_access_status: siteAccessStatus,
          restriction_reason: siteAccessStatus === 'restricted' ? restrictionReason || null : null,
          completed_today: completedToday.trim() || null,
          planned_tomorrow: plannedTomorrow.trim() || null,
          updated_by: user.id,
        },
        { onConflict: 'asset_id,log_date' },
      ),
      supabase.from('assets').update({ notes, soil_type: soilType ?? 3 }).eq('id', assetId),
    ]);

    const errors = [workItemsResult.error, dailyLogResult.error, assetResult.error].filter((err) => err != null);
    const firstError = errors.find((err) => !isNetworkError(err)) ?? errors[0];
    if (firstError && isNetworkError(firstError)) {
      await saveToQueue(form, user.id);
      setSaving(false);
      return;
    }
    setSaving(false);
    if (firstError) {
      setMessage(t('common.saveFailed', { message: firstError.message }));
      return;
    }

    await supabase.from('activity_log').insert({
      project_id: projectId,
      user_id: user.id,
      action_type: 'daily_progress_update',
      details: { asset_id: assetId, log_date: todayIso() },
    });

    baseline.current = form;
    setMessage(t('common.saved'));
    onSaved?.();
  }

  async function handleSaveDetails() {
    const code = assetCode.trim();
    if (!code) return;
    setSavingDetails(true);
    setDetailsMessage(null);

    const { error } = await supabase
      .from('assets')
      .update({
        asset_code: code,
        asset_type: assetType?.trim() || null,
        station: station?.trim() || null,
        x: assetX,
        y: assetY,
        z: assetZ,
      })
      .eq('id', assetId);

    setSavingDetails(false);
    if (error) {
      setDetailsMessage(
        error.code === '23505' ? t('assetEditor.codeInUse') : t('common.saveFailed', { message: error.message }),
      );
      return;
    }
    setDetailsMessage(t('common.saved'));
    onDetailsSaved?.();
  }

  async function handlePhotoUpload(e: ChangeEvent<HTMLInputElement>, category: string) {
    const files = e.target.files;
    if (!files || files.length === 0 || !user) return;
    setUploadingKey(category);
    setMessage(null);
    const caption = noteDraftByKey[category];

    try {
      let queued = 0;
      for (const file of Array.from(files)) {
        const result = await uploadAssetPhoto({ projectId, assetCode, assetId, file, uploadedBy: user.id, category, caption });
        if (result === 'queued') queued++;
      }
      if (queued > 0) setMessage(t('offline.savedOnDevice'));
      await refreshPhotos();
      setNoteDraftByKey((prev) => ({ ...prev, [category]: '' }));
    } catch (err) {
      setMessage(`Photo upload failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploadingKey(null);
      e.target.value = '';
    }
  }

  async function handleDeletePhoto(photo: AssetPhoto) {
    setDeletingIds((prev) => new Set(prev).add(photo.id));
    setMessage(null);
    try {
      await deleteAssetPhoto(photo.id, photo.file_url);
      await refreshPhotos();
    } catch (err) {
      setMessage(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(photo.id);
        return next;
      });
    }
  }

  async function handleDocumentUpload(e: ChangeEvent<HTMLInputElement>, workItemKey: string) {
    const files = e.target.files;
    if (!files || files.length === 0 || !user) return;
    setUploadingDocKey(workItemKey);
    setMessage(null);

    try {
      for (const file of Array.from(files)) {
        await uploadAssetDocument({ projectId, assetCode, assetId, file, uploadedBy: user.id, workItemKey });
      }
      await refreshAssetDocs();
    } catch (err) {
      setMessage(`Document upload failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploadingDocKey(null);
      e.target.value = '';
    }
  }

  async function handleRenameDocument(doc: AssetDocument, newName: string) {
    try {
      await renameAssetDocument(doc.id, newName);
      await refreshAssetDocs();
    } catch (err) {
      setMessage(`Rename failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleDeleteDocument(doc: AssetDocument) {
    setDeletingDocIds((prev) => new Set(prev).add(doc.id));
    setMessage(null);
    try {
      await deleteAssetDocument(doc.id, doc.file_url);
      await refreshAssetDocs();
    } catch (err) {
      setMessage(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingDocIds((prev) => {
        const next = new Set(prev);
        next.delete(doc.id);
        return next;
      });
    }
  }

  if (loading) return <p>{t('assetEditor.loading')}</p>;
  if (notOnDevice) return <p className="form-message">{t('offline.notOnDevice')}</p>;

  // Work items form one strict pipeline in the project's canonical order (Pre-Construction
  // -> Foundation -> Erection -> Stringing, and sequential within each group too, e.g.
  // Excavation before Lean Concrete, Ground Erection before Tower Erection). An item can't
  // move past "Not started" until the item immediately before it is Completed.
  // Exception to "the item right before it": Soil Investigation doesn't wait for Tree Cutting
  // (it only needs the Access Road), but Excavation still needs both Tree Cutting and the
  // Soil Investigation. Falls back to the previous item when a project doesn't have those keys.
  const PREREQ_OVERRIDES: Record<string, string[]> = { si_sw: ['ar'], fn_ex: ['pc_tc', 'si_sw'] };
  function lockInfo(key: string): { locked: boolean; blockingLabel?: string } {
    const idx = workItems.findIndex((w) => w.key === key);
    if (idx <= 0) return { locked: false };
    const over = (PREREQ_OVERRIDES[key] ?? [])
      .map((k) => workItems.find((w) => w.key === k))
      .filter((w): w is WorkItemConfig => !!w);
    const prereqs = over.length > 0 ? over : [workItems[idx - 1]];
    const blocking = prereqs.find((p) => (statusByKey[p.key] ?? 'not_started') !== 'completed');
    return blocking ? { locked: true, blockingLabel: blocking.label } : { locked: false };
  }

  const groups: { name: string; items: WorkItemConfig[] }[] = [];
  for (const item of workItems) {
    const name = item.group ?? t('assetEditor.workItems');
    let group = groups.find((g) => g.name === name);
    if (!group) {
      group = { name, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }

  const photosByKey: Record<string, AssetPhoto[]> = {};
  const locationPhotos: AssetPhoto[] = [];
  for (const p of photos) {
    if (!p.category || LOCATION_PHOTO_CATEGORIES.has(p.category)) {
      locationPhotos.push(p);
    } else {
      (photosByKey[p.category] ??= []).push(p);
    }
  }

  const isRestricted = siteAccessStatus === 'restricted';
  const foundationOptions = getFoundationOptionsForAsset(assetType, foundationTypes);
  const foundation = getFoundationTypeForAsset(assetType, foundationTypes, soilType);

  return (
    <form className="asset-editor" onSubmit={handleSubmit}>
      <h2>
        {assetCode}
        {assetType && <span className="asset-editor-type"> — {assetType}</span>}
        {station != null && <span className="asset-editor-station"> · Sta.{station}m</span>}
        {assetLatLng && (
          <button
            type="button"
            className="wind-toggle-btn"
            onClick={() => setShowWindy((v) => !v)}
            title={t('assetEditor.windForecast')}
          >
            🌬
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            className="wind-toggle-btn"
            onClick={() => setShowTowerDetails((v) => !v)}
            title={t('assetEditor.editTowerDetails')}
          >
            ✏️
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            className="wind-toggle-btn"
            onClick={() => setShowDeleteDialog(true)}
            title={t('assetEditor.deleteTower')}
          >
            🗑
          </button>
        )}
      </h2>

      {showWindy && assetLatLng && (
        <WindyPopup
          lat={assetLatLng[0]}
          lng={assetLatLng[1]}
          label={assetCode}
          onClose={() => setShowWindy(false)}
        />
      )}

      {showDeleteDialog && (
        <DeleteAssetDialog
          assetId={assetId}
          assetCode={assetCode}
          onClose={() => setShowDeleteDialog(false)}
          onDeleted={() => onDeleted?.()}
        />
      )}

      {isAdmin && showTowerDetails && (
        <fieldset className="tower-details-editor">
          <legend>{t('assetEditor.towerDetails')}</legend>
          <label>
            {t('assetEditor.towerCode')}
            <input value={assetCode} onChange={(e) => setAssetCode(e.target.value)} />
          </label>
          <label>
            {t('common.type')}
            <input value={assetType ?? ''} onChange={(e) => setAssetType(e.target.value)} list="tower-type-options" />
            <datalist id="tower-type-options">
              {knownAssetTypes.map((type) => (
                <option key={type} value={type} />
              ))}
            </datalist>
          </label>
          <label>
            {t('common.station')}
            <input value={station ?? ''} onChange={(e) => setStation(e.target.value)} />
          </label>
          <div className="wizard-form-row">
            <label>
              X
              <input
                type="number"
                step="any"
                value={assetX ?? ''}
                onChange={(e) => setAssetX(e.target.value === '' ? null : Number(e.target.value))}
              />
            </label>
            <label>
              Y
              <input
                type="number"
                step="any"
                value={assetY ?? ''}
                onChange={(e) => setAssetY(e.target.value === '' ? null : Number(e.target.value))}
              />
            </label>
            <label>
              Z
              <input
                type="number"
                step="any"
                value={assetZ ?? ''}
                onChange={(e) => setAssetZ(e.target.value === '' ? null : Number(e.target.value))}
              />
            </label>
          </div>
          <button type="button" onClick={handleSaveDetails} disabled={savingDetails || !assetCode.trim()}>
            {savingDetails ? t('common.saving') : t('assetEditor.saveTowerDetails')}
          </button>
          {detailsMessage && <p className="form-message">{detailsMessage}</p>}
        </fieldset>
      )}

      <div className="overall-bar">
        {groups.map((group) => (
          <div
            key={group.name}
            className="overall-seg"
            style={{ flex: group.items.length, background: groupColor(group.items, statusByKey) }}
            title={group.name}
          />
        ))}
      </div>

      {isRestricted && (
        <div className="access-banner">
          <span className="access-banner-icon">⛔</span>
          <div>
            <div className="access-banner-title">{t('assetEditor.siteAccessRestricted')}</div>
            <div className="access-banner-sub">
              {RESTRICTION_REASONS.find((r) => r.value === restrictionReason)?.labelKey
                ? t(RESTRICTION_REASONS.find((r) => r.value === restrictionReason)!.labelKey)
                : t('assetEditor.reasonNotSet')}
            </div>
          </div>
        </div>
      )}

      {!workItemsLoading &&
        groups.map((group) => {
          const color = groupColor(group.items, statusByKey);
          const done = group.items.filter((item) => (statusByKey[item.key] ?? 'not_started') === 'completed')
            .length;
          return (
            <fieldset key={group.name}>
              <legend style={{ color }}>
                {tLabel(group.name)} <span className="group-count">{n(done)}/{n(group.items.length)}</span>
              </legend>
              {group.name.toUpperCase() === 'FOUNDATION' && foundation && (
                <div className="foundation-stats" title={`${foundation.type} — ${foundation.soilType}`}>
                  <div className="foundation-stat">
                    <span className="foundation-stat-label">{t('assetEditor.concrete')}</span>
                    <span className="foundation-stat-value">{n(foundation.concreteM3.toFixed(2))} m³</span>
                  </div>
                  <div className="foundation-stat">
                    <span className="foundation-stat-label">{t('assetEditor.excavation')}</span>
                    <span className="foundation-stat-value">{n(foundation.excavationM3.toFixed(1))} m³</span>
                  </div>
                  <div className="foundation-stat">
                    <span className="foundation-stat-label">{t('assetEditor.reinforcement')}</span>
                    <span className="foundation-stat-value">{n(foundation.reinforcementKg.toLocaleString())} kg</span>
                  </div>
                  <div className="foundation-stat">
                    <span className="foundation-stat-label">{t('assetEditor.leanConcrete')}</span>
                    <span className="foundation-stat-value">{n(foundation.leanConcreteM3.toFixed(2))} m³</span>
                  </div>
                </div>
              )}
              {group.name.toUpperCase() === 'FOUNDATION' && (legExtM || soilType != null) && (
                <div className="foundation-stub-row" title="Per-leg extension and soil type, used for the excavation-pit layer">
                  {soilType != null && editable && foundationOptions.length > 0 && (
                    <label className="soil-type-picker">
                      {t('assetEditor.soilType')}
                      <select value={soilType} onChange={(e) => setSoilType(Number(e.target.value))}>
                        {foundationOptions.map((f) => (
                          <option key={f.soilTypeCode} value={f.soilTypeCode}>
                            {f.soilTypeCode} — {f.soilType}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {soilType != null && (!editable || foundationOptions.length === 0) && (
                    <span>
                      {t('assetEditor.soilType')} {n(soilType)}
                    </span>
                  )}
                  {legExtM && (
                    <span>
                      {t('assetEditor.legExt')}:{' '}
                      {n(
                        legExtM
                          .map((v, i) => `L${i + 1} ${v == null ? '—' : v > 0 ? `+${v}` : v}`)
                          .join(' · '),
                      )}
                    </span>
                  )}
                </div>
              )}
              {group.name.toUpperCase() === 'STRINGING' && assetCode.trim() && (
                <div className="group-ar-row">
                  <a
                    className="group-ar-link"
                    href={arStringingUrl(projectSlug, assetCode.trim(), lineKmz)}
                    target="_blank"
                    rel="noreferrer"
                    title={t('assetEditor.openArStringingHint')}
                  >
                    🕶 {t('assetEditor.openArStringingBtn')}
                  </a>
                </div>
              )}
              {group.items.map((item) => {
                const current = statusByKey[item.key] ?? 'not_started';
                const fill = PERCENT_BY_STATUS[current];
                const itemColor = ITEM_STATUS_COLOR[current];
                const itemPhotos = photosByKey[item.key] ?? [];
                const isExpanded = expandedPhotoKey === item.key;
                const docLabel = DOCUMENT_ENABLED_KEYS[item.key];
                const itemDocs = docLabel ? assetDocs.filter((d) => d.work_item_key === item.key) : [];
                const isDocExpanded = expandedDocKey === item.key;
                const { locked, blockingLabel } = lockInfo(item.key);
                const isFoundationItem = group.name.toUpperCase() === 'FOUNDATION';
                const qtyPercent = quantityPercentByKey[item.key] ?? 100;

                return (
                  <div key={item.key} className="work-item-row">
                    <div className="task-row">
                      <span className="task-name">
                        {locked && (
                          <span className="task-lock-icon" title={`Complete "${blockingLabel}" first`}>
                            🔒
                          </span>
                        )}
                        {tLabel(item.label)}
                      </span>
                      <div className="task-bar">
                        <div className="task-fill" style={{ width: `${fill}%`, background: itemColor }} />
                      </div>
                      {!editable && (
                        <span className="task-status" style={{ color: itemColor }}>
                          {(() => {
                            const opt = STATUS_OPTIONS.find((o) => o.value === current);
                            return opt ? t(opt.labelKey) : null;
                          })()}
                          {current === 'completed' && completedDateByKey[item.key] && (
                            <span className="completed-date-stamp completed-date-stamp-inline">
                              {n(completedDateByKey[item.key])}
                            </span>
                          )}
                          {isFoundationItem && current !== 'not_started' && qtyPercent !== 100 && (
                            <span className="qty-percent-badge" title="Share of designed quantity actually placed">
                              {n(qtyPercent)}% qty
                            </span>
                          )}
                        </span>
                      )}
                      <button
                        type="button"
                        className={`photo-toggle-btn${itemPhotos.length > 0 ? ' has-photos' : ''}`}
                        onClick={() => setExpandedPhotoKey(isExpanded ? null : item.key)}
                        title={`Photos for ${tLabel(item.label)}`}
                      >
                        📷 {itemPhotos.length > 0 ? n(itemPhotos.length) : ''}
                      </button>
                      {docLabel && (
                        <button
                          type="button"
                          className={`photo-toggle-btn${itemDocs.length > 0 ? ' has-photos' : ''}`}
                          onClick={() => setExpandedDocKey(isDocExpanded ? null : item.key)}
                          title={docLabel}
                        >
                          📄 {itemDocs.length > 0 ? n(itemDocs.length) : ''}
                        </button>
                      )}
                      {isFoundationItem && item.label.trim().toLowerCase() === 'stub settings' && assetCode.trim() && (
                        <button
                          type="button"
                          className="photo-toggle-btn"
                          onClick={() => setShowStub3d(true)}
                          title={t('assetEditor.openStubSettings3d')}
                        >
                          📏 3D
                        </button>
                      )}
                      {isFoundationItem && item.label.trim().toLowerCase() === 'excavation' && assetCode.trim() && (
                        <a
                          className="photo-toggle-btn"
                          href={arExcavationUrl(projectSlug, assetCode.trim(), lineKmz)}
                          target="_blank"
                          rel="noreferrer"
                          title={t('assetEditor.openArExcavation')}
                        >
                          🕶 AR
                        </a>
                      )}
                    </div>

                    {editable && (
                      <div className="status-toggle" role="group" aria-label={tLabel(item.label)}>
                        {STATUS_OPTIONS.map((opt) => {
                          const blockedByLock = locked && opt.value !== 'not_started' && current !== opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              className={`status-btn status-btn-${opt.value}${current === opt.value ? ' active' : ''}`}
                              disabled={blockedByLock}
                              title={blockedByLock ? `Complete "${blockingLabel}" first` : undefined}
                              onClick={() => {
                                setStatusByKey((prev) => ({ ...prev, [item.key]: opt.value }));
                                if (opt.value === 'completed' && !completedDateByKey[item.key]) {
                                  setCompletedDateByKey((prev) => ({ ...prev, [item.key]: todayIso() }));
                                }
                              }}
                            >
                              {t(opt.labelKey)}
                              {opt.value === 'completed' && current === 'completed' && completedDateByKey[item.key] && (
                                <span className="completed-date-stamp">{completedDateByKey[item.key]}</span>
                              )}
                            </button>
                          );
                        })}
                        {current === 'completed' && (
                          <input
                            type="date"
                            className="completed-date-input"
                            value={completedDateByKey[item.key] ?? todayIso()}
                            onChange={(e) =>
                              setCompletedDateByKey((prev) => ({ ...prev, [item.key]: e.target.value }))
                            }
                          />
                        )}
                        {isFoundationItem && current !== 'not_started' && (
                          <label
                            className="qty-percent-field"
                            title="Share of the designed quantity actually placed -- e.g. only 2 of 4 legs poured, or pad-only on a pad-and-chimney foundation"
                          >
                            {t('assetEditor.qty')}
                            <input
                              type="number"
                              className="qty-percent-input"
                              min={0}
                              max={100}
                              step={5}
                              value={qtyPercent}
                              onChange={(e) => {
                                const raw = Number(e.target.value);
                                const clamped = Number.isNaN(raw) ? 100 : Math.min(100, Math.max(0, raw));
                                setQuantityPercentByKey((prev) => ({ ...prev, [item.key]: clamped }));
                              }}
                            />
                            %
                          </label>
                        )}
                      </div>
                    )}

                    {isExpanded && (
                      <div className="item-photo-panel">
                        {itemPhotos.length === 0 && (
                          <p className="accordion-empty">{t('assetEditor.noPhotosFor', { label: tLabel(item.label) })}</p>
                        )}
                        <PhotoThumbs
                          photos={itemPhotos}
                          editable={editable}
                          deletingIds={deletingIds}
                          onDelete={handleDeletePhoto}
                          inline
                        />
                        {editable && (
                          <div className="photo-upload-row">
                            <input
                              type="text"
                              className="photo-note-input"
                              placeholder={t('assetEditor.notePlaceholder')}
                              value={noteDraftByKey[item.key] ?? ''}
                              onChange={(e) => setNoteDraftByKey((prev) => ({ ...prev, [item.key]: e.target.value }))}
                            />
                            <label className="photo-upload-label photo-upload-label-sm">
                              {uploadingKey === item.key ? t('assetEditor.uploading') : t('assetEditor.addPhoto', { label: tLabel(item.label) })}
                              <input
                                type="file"
                                accept="image/*"
                                multiple
                                onChange={(e) => handlePhotoUpload(e, item.key)}
                                disabled={uploadingKey === item.key}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    )}

                    {docLabel && isDocExpanded && (
                      <div className="item-photo-panel">
                        {itemDocs.length === 0 && (
                          <p className="accordion-empty">{t('assetEditor.noDocsUploaded', { label: docLabel })}</p>
                        )}
                        <DocumentLinks
                          documents={itemDocs}
                          editable={editable}
                          deletingIds={deletingDocIds}
                          onDelete={handleDeleteDocument}
                          onRename={handleRenameDocument}
                        />
                        {editable && (
                          <label className="photo-upload-label photo-upload-label-sm">
                            {uploadingDocKey === item.key ? t('assetEditor.uploading') : t('assetEditor.addDoc', { label: docLabel })}
                            <input
                              type="file"
                              multiple
                              onChange={(e) => handleDocumentUpload(e, item.key)}
                              disabled={uploadingDocKey === item.key}
                            />
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          );
        })}

      {editable && (
        <>
          <label>
            {t('assetEditor.siteAccess')}
            <div className="status-toggle site-access-toggle" role="group" aria-label="Site access">
              <button
                type="button"
                className={`status-btn status-btn-workable${siteAccessStatus === 'normal' ? ' active' : ''}`}
                onClick={() => {
                  setSiteAccessStatus('normal');
                  setRestrictionReason('');
                }}
              >
                {t('assetEditor.workable')}
              </button>
              <button
                type="button"
                className={`status-btn status-btn-restricted${siteAccessStatus === 'restricted' ? ' active' : ''}`}
                onClick={() => setSiteAccessStatus('restricted')}
              >
                {t('assetEditor.restricted')}
              </button>
            </div>
          </label>

          {siteAccessStatus === 'restricted' && (
            <label>
              {t('assetEditor.restrictionReason')}
              <select value={restrictionReason} onChange={(e) => setRestrictionReason(e.target.value)}>
                <option value="">{t('assetEditor.selectReason')}</option>
                {RESTRICTION_REASONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {t(r.labelKey)}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label title="Feeds the Daily Progress Report PDF's 'Today's progress' table">
            {t('assetEditor.completedToday')}
            <textarea
              value={completedToday}
              onChange={(e) => setCompletedToday(e.target.value)}
              rows={2}
              placeholder={t('assetEditor.completedTodayPlaceholder')}
            />
          </label>

          <label title="Feeds the Daily Progress Report PDF's 'Plan for tomorrow' table">
            {t('assetEditor.plannedTomorrow')}
            <textarea
              value={plannedTomorrow}
              onChange={(e) => setPlannedTomorrow(e.target.value)}
              rows={2}
              placeholder={t('assetEditor.plannedTomorrowPlaceholder')}
            />
          </label>

          <label>
            {t('common.notes')}
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </label>
        </>
      )}

      {!editable && (completedToday || plannedTomorrow) && (
        <p className="readonly-field">
          {completedToday && (
            <>
              <strong>{t('assetEditor.completedToday')}:</strong> {completedToday}
              <br />
            </>
          )}
          {plannedTomorrow && (
            <>
              <strong>{t('assetEditor.plannedTomorrow')}:</strong> {plannedTomorrow}
            </>
          )}
        </p>
      )}

      {!editable && notes && (
        <p className="readonly-field">
          <strong>{t('common.notes')}:</strong> {notes}
        </p>
      )}

      <fieldset>
        <legend>{t('assetEditor.location')}</legend>
        {photosLoading && <p>{t('common.loading')}</p>}
        {!photosLoading && locationPhotos.length === 0 && (
          <p className="readonly-field">{t('assetEditor.noLocationPhotos')}</p>
        )}
        <PhotoThumbs
          photos={locationPhotos}
          editable={editable}
          deletingIds={deletingIds}
          onDelete={handleDeletePhoto}
        />
        {editable && (
          <div className="photo-upload-row">
            <input
              type="text"
              className="photo-note-input"
              placeholder={t('assetEditor.notePlaceholder')}
              value={noteDraftByKey.location ?? ''}
              onChange={(e) => setNoteDraftByKey((prev) => ({ ...prev, location: e.target.value }))}
            />
            <label className="photo-upload-label">
              {uploadingKey === 'location' ? t('assetEditor.uploading') : t('assetEditor.addLocationPhoto')}
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handlePhotoUpload(e, 'location')}
                disabled={uploadingKey === 'location'}
              />
            </label>
          </div>
        )}
      </fieldset>

      <ChecklistLink projectId={projectId} projectSlug={projectSlug} assetId={assetId} assetCode={assetCode} templateKey="foundation" />

      {editable && (
        <button type="submit" disabled={saving}>
          {saving ? t('common.saving') : t('common.save')}
        </button>
      )}

      {showStub3d && (
        <Stub3dModal
          url={stubSettingsUrl(projectSlug, assetCode.trim(), language)}
          title={t('assetEditor.openStubSettings3d')}
          onClose={() => setShowStub3d(false)}
        />
      )}
      {message && <p className="form-message">{message}</p>}
    </form>
  );
}
