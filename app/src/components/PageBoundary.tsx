import { Component, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useLanguage } from '../lib/i18n/LanguageContext';

const isMissingFile = (error: unknown) =>
  /dynamically imported module|importing a module script failed|unable to preload|module script/i.test(String((error as Error)?.message ?? error));

class Boundary extends Component<{ children: ReactNode; note: string }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (!isMissingFile(error)) throw error;
    return (
      <div className="page-loading">
        <p>{this.props.note}</p>
        <button type="button" onClick={() => window.location.reload()}>
          ↻
        </button>
      </div>
    );
  }
}

/** Shows a note instead of an empty screen when a page's file cannot be downloaded. Going to another page tries again. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  const { pathname } = useLocation();
  return (
    <Boundary key={pathname.split('/').slice(0, 4).join('/')} note={t('offline.pageNotOnDevice')}>
      {children}
    </Boundary>
  );
}
