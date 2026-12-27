import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../lib/AuthContext';
import { useProjectBySlug } from '../../lib/useProject';
import { useAssetStats } from '../../lib/useAssetStats';
import { useRestrictedToday } from '../../lib/useRestrictedToday';
import { useAssets } from '../../lib/useAssets';
import { useWorkItemsConfig } from '../../lib/useProjectConfig';
import { useLanguage } from '../../lib/i18n/LanguageContext';
import { onSynced } from '../../lib/offline/sync';
import { refreshSnapshot } from '../../lib/offline/snapshot';
import { AssetWorkspace } from '../../components/AssetWorkspace';
import { ProjectProgressBar } from '../../components/ProjectProgressBar';
import { DailyPlanRow } from '../../components/DailyPlanRow';
import { LanguageSwitcher } from '../../components/LanguageSwitcher';

export default function FieldProjectPage() {
  const { slug } = useParams<{ slug: string }>();
  const { signOut } = useAuth();
  const { t, n, language } = useLanguage();
  const { project, loading, error } = useProjectBySlug(slug);
  const { stats } = useAssetStats(project?.id);
  const { restrictedAssetIds } = useRestrictedToday(project?.id);
  const { assets } = useAssets(project?.id);
  const { workItems } = useWorkItemsConfig(project?.id);
  const [dailyRefreshSignal, setDailyRefreshSignal] = useState(0);

  // Keeps a copy of all towers on the device for places without a connection, renewed after waiting entries were sent.
  const projectId = project?.id;
  useEffect(() => {
    if (!projectId) return;
    const refresh = (force: boolean) => void refreshSnapshot(projectId, new Date().toISOString().slice(0, 10), force);
    refresh(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    const stop = onSynced(() => {
      refresh(true);
      setDailyRefreshSignal((s) => s + 1);
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      stop();
    };
  }, [projectId]);

  if (loading) return <div className="page-loading">{t('common.loading')}</div>;
  if (error || !project) return <div className="page-loading">{t('common.projectNotFound')}</div>;

  return (
    <div className="project-shell">
      <header className="project-topbar">
        <div className="project-topbar-row1">
          <div className="project-topbar-left">
            <Link to="/field">{t('topbar.backToProjects')}</Link>
            <h1>{project.name}</h1>
            <p>
              <a href={`/reports/${project.slug}`} target="_blank" rel="noreferrer">
                {t('topbar.viewReport')}
              </a>
            </p>
          </div>

          <ProjectProgressBar projectId={project.id} projectSlug={project.slug} editable isAdmin={false} />

          <DailyPlanRow
            projectId={project.id}
            assets={assets}
            workItems={workItems}
            editable
            refreshSignal={dailyRefreshSignal}
          />

          <div className="project-topbar-stats">
            <span className="stat-pill">
              <span className="stat-pill-dot" style={{ background: '#00d4aa' }} />
              <span className="stat-pill-val">
                {n(stats.inProgress)}/{n(stats.total)}
              </span>
              <span className="stat-pill-lbl">{t('status.active')}</span>
            </span>
            <span className="stat-pill">
              <span className="stat-pill-dot" style={{ background: '#ef4444' }} />
              <span className="stat-pill-val">
                {n(restrictedAssetIds.size)}/{n(stats.total)}
              </span>
              <span className="stat-pill-lbl">{t('status.noAccess')}</span>
            </span>
            <span className="stat-pill">
              <span className="stat-pill-dot" style={{ background: '#3b82f6' }} />
              <span className="stat-pill-val">
                {n(stats.completed)}/{n(stats.total)}
              </span>
              <span className="stat-pill-lbl">{t('status.completed')}</span>
            </span>
            <span className="stat-pill">
              <span className="stat-pill-dot" style={{ background: '#3d4259' }} />
              <span className="stat-pill-val">{n(stats.total)}</span>
              <span className="stat-pill-lbl">{t('status.towers')}</span>
            </span>
          </div>
          <div className="project-topbar-actions">
            <button type="button" onClick={() => window.open(`/print/${project.slug}?lang=${language}`, '_blank')}>
              {t('common.printPdf')}
            </button>
            <button onClick={signOut}>{t('common.signOut')}</button>
          </div>
          <div className="project-topbar-lang-row">
            <LanguageSwitcher />
          </div>
        </div>
      </header>

      <AssetWorkspace
        projectId={project.id}
        projectSlug={project.slug}
        coordinateSystem={project.coordinate_system}
        onAssetSaved={() => setDailyRefreshSignal((s) => s + 1)}
      />
    </div>
  );
}
