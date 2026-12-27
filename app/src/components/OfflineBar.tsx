import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useLanguage } from '../lib/i18n/LanguageContext';
import { discardEntry, syncNow, useSyncState } from '../lib/offline/sync';
import './offlineBar.css';

/** Small note at the bottom of the field and admin pages: no connection / entries waiting to be sent. Hidden when all is well. */
export function OfflineBar() {
  const { t, n } = useLanguage();
  const { pathname } = useLocation();
  const { online, syncing, entries } = useSyncState();
  const [open, setOpen] = useState(false);

  if (!/^\/(field|admin)(\/|$)/.test(pathname) || (online && entries.length === 0)) return null;

  return (
    <div className={`offline-bar${online ? '' : ' is-offline'}`} role="status">
      {!online && <p>{t('offline.noConnection')}</p>}
      {entries.length > 0 && (
        <div className="offline-bar-row">
          <button type="button" className="offline-bar-count" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {t('offline.waiting', { count: n(entries.length) })} {open ? '▾' : '▸'}
          </button>
          {online && (
            <button type="button" onClick={() => void syncNow()} disabled={syncing}>
              {syncing ? t('offline.sending') : t('offline.sendNow')}
            </button>
          )}
        </div>
      )}
      {open && (
        <ul>
          {entries.map((e) => (
            <li key={e.id}>
              <span>
                <b>{e.assetCode}</b> · {t(`offline.kind.${e.kind}`)} · {n(new Date(e.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))}
                {e.error && <em>{t('offline.refused', { message: e.error })}</em>}
              </span>
              <button
                type="button"
                title={t('common.delete')}
                aria-label={t('common.delete')}
                onClick={() => {
                  if (window.confirm(t('offline.discardConfirm'))) void discardEntry(e.id);
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
