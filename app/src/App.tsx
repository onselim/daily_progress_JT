import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import { AuthProvider } from './lib/AuthContext';
import { LanguageProvider } from './lib/i18n/LanguageContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { RequireProjectRole } from './components/RequireProjectRole';
import { OfflineBar } from './components/OfflineBar';
import { PageBoundary } from './components/PageBoundary';

// Every page is its own file, downloaded when it is first opened.
const HomePage = lazy(() => import('./pages/HomePage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const AcceptInvitePage = lazy(() => import('./pages/AcceptInvitePage'));
const ProjectPickerPage = lazy(() => import('./pages/ProjectPickerPage'));
const AdminProjectPage = lazy(() => import('./pages/admin/AdminProjectPage'));
const NewProjectPage = lazy(() => import('./pages/admin/NewProjectPage'));
const EditWorkItemsPage = lazy(() => import('./pages/admin/EditWorkItemsPage'));
const EditDesignItemsPage = lazy(() => import('./pages/admin/EditDesignItemsPage'));
const EditSupplyItemsPage = lazy(() => import('./pages/admin/EditSupplyItemsPage'));
const ReportSettingsPage = lazy(() => import('./pages/admin/ReportSettingsPage'));
const TeamPage = lazy(() => import('./pages/admin/TeamPage'));
const ModulesPage = lazy(() => import('./pages/admin/ModulesPage'));
const DrumListPrintPage = lazy(() => import('./pages/admin/DrumListPrintPage'));
const SupplyStatusPage = lazy(() => import('./pages/admin/SupplyStatusPage'));
const FieldProjectPage = lazy(() => import('./pages/field/FieldProjectPage'));
const ChecklistPage = lazy(() => import('./pages/field/ChecklistPage'));
const ChecklistDemoPage = lazy(() => import('./pages/ChecklistDemoPage'));
const ChecklistReviewPage = lazy(() => import('./pages/ChecklistReviewPage'));
const PublicViewerPage = lazy(() => import('./pages/PublicViewerPage'));
const PrintReportPage = lazy(() => import('./pages/PrintReportPage'));
const ArLaunchPage = lazy(() => import('./pages/ArLaunchPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));

export default function App() {
  return (
    <LanguageProvider>
    <AuthProvider>
      <PageBoundary>
      <Suspense fallback={<div className="page-loading">…</div>}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />

        <Route element={<ProtectedRoute />}>
          <Route
            path="/admin"
            element={
              <ProjectPickerPage basePath="/admin" allowedRoles={['admin']} title="Admin — your projects" />
            }
          />
          <Route
            path="/field"
            element={
              <ProjectPickerPage
                basePath="/field"
                allowedRoles={['field_engineer']}
                title="Field engineer — your projects"
              />
            }
          />

          <Route element={<RequireProjectRole allowedRoles={['admin']} />}>
            <Route path="/admin/new" element={<NewProjectPage />} />
            <Route path="/admin/:slug/work-items" element={<EditWorkItemsPage />} />
            <Route path="/admin/:slug/design-items" element={<EditDesignItemsPage />} />
            <Route path="/admin/:slug/supply-items" element={<EditSupplyItemsPage />} />
            <Route path="/admin/:slug/report-settings" element={<ReportSettingsPage />} />
            <Route path="/admin/:slug/team" element={<TeamPage />} />
            <Route path="/admin/:slug/modules" element={<ModulesPage />} />
            <Route path="/admin/:slug/drum-list" element={<DrumListPrintPage />} />
            <Route path="/admin/:slug/supply-status" element={<SupplyStatusPage />} />
            <Route path="/admin/:slug" element={<AdminProjectPage />} />
          </Route>

          <Route element={<RequireProjectRole allowedRoles={['admin', 'field_engineer']} />}>
            <Route path="/field/:slug" element={<FieldProjectPage />} />
            <Route path="/field/:slug/checklists/:templateKey/:assetCode" element={<ChecklistPage />} />
          </Route>
        </Route>

        {import.meta.env.DEV && <Route path="/checklist-demo" element={<ChecklistDemoPage />} />}
        <Route path="/review/:token" element={<ChecklistReviewPage />} />
        <Route path="/print/:slug" element={<PrintReportPage />} />
        <Route path="/ar/:slug" element={<ArLaunchPage />} />
        <Route path="/reports/:slug" element={<PublicViewerPage />} />
        <Route path="/:slug" element={<PublicViewerPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </Suspense>
      </PageBoundary>
      <OfflineBar />
    </AuthProvider>
    </LanguageProvider>
  );
}
