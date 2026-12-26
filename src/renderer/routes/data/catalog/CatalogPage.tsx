import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { CatalogItem } from '../../../../shared/catalog';
import { LINKS, TEST_IDS } from '../../../../shared/testids';
import { EmptyState, Loading, LoadError } from '../../../components/EmptyState';
import { useToasts } from '../../../components/Toasts';
import { useEvent, useInvoke } from '../../../lib/hooks';
import { invoke } from '../../../lib/ipc';
import {
  accessLabel,
  actionsFor,
  aggregateProgress,
  applyProgress,
  completeFiles,
  formatBytes,
  formatLabel,
  isTerminal,
  needsLicenceDialog,
  progressText,
  seedSummary,
  sizeLabel,
  statusLabel,
} from './catalog-helpers';
import './catalog.css';

interface Pending {
  item: CatalogItem;
  /** download starts a download; continue goes to the import wizard. */
  mode: 'download' | 'continue';
}

/** Data → Catalog: the open databases, their licences and download state. */
export function CatalogPage() {
  const toasts = useToasts();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useInvoke('catalog:list', [], []);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [seen, setSeen] = useState<CatalogItem[]>();
  const [busy, setBusy] = useState<string>();
  const [pending, setPending] = useState<Pending>();

  // Take each fresh list from main; progress events then patch it in place.
  if (data && data !== seen) {
    setSeen(data);
    setItems(data);
  }

  useEvent('downloads:progress', (ev) => {
    setItems((list) => applyProgress(list, ev));
    if (isTerminal(ev.status)) reload();
  });

  const run = async (id: string, fn: () => Promise<void>, context: string) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      toasts.error(e, context);
    } finally {
      setBusy(undefined);
    }
  };

  const closeDialog = useCallback(() => setPending(undefined), []);

  const startDownload = (item: CatalogItem) =>
    run(
      item.entry.id,
      async () => {
        const updated = await invoke('downloads:start', {
          id: item.entry.id,
          licenceAccepted: true,
        });
        setItems((l) => l.map((i) => (i.entry.id === updated.entry.id ? updated : i)));
      },
      'Start download',
    );

  const onDownload = (item: CatalogItem) => {
    if (needsLicenceDialog(item)) setPending({ item, mode: 'download' });
    else void startDownload(item);
  };

  const onConfirm = () => {
    if (!pending) return;
    const { item, mode } = pending;
    setPending(undefined);
    if (mode === 'download') void startDownload(item);
    else void navigate(LINKS.importWizard({ catalogId: item.entry.id }));
  };

  const cancel = (item: CatalogItem) =>
    run(
      item.entry.id,
      async () => {
        await invoke('downloads:cancel', { id: item.entry.id });
        reload();
      },
      'Cancel download',
    );

  const openPage = (id: string, which: 'landing' | 'licence') =>
    run(id, () => invoke('catalog:openPage', { id, which }), 'Open page');

  const reveal = (id: string) => run(id, () => invoke('downloads:reveal', { id }), 'Show files');

  const loadRules = (item: CatalogItem) =>
    run(
      item.entry.id,
      async () => {
        const r = await invoke('mapping:seedFedefl', { id: item.entry.id });
        toasts.info(`Mapping rules loaded. ${seedSummary(r.files)}`);
      },
      'Load mapping rules',
    );

  const importPath = (item: CatalogItem, path: string) =>
    void navigate(LINKS.importWizard({ path, catalogId: item.entry.id }));

  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError message={error} onRetry={reload} />;

  return (
    <div className="cat-page">
      <p className="cat-intro muted">
        Downloads are saved in the app&apos;s data folder. Nothing is bundled with the app, and
        every source keeps its own licence.
      </p>
      {items.length === 0 ? (
        <EmptyState title="The catalog is empty" />
      ) : (
        <div className="cat-grid">
          {items.map((item) => (
            <Card
              key={item.entry.id}
              item={item}
              busy={busy === item.entry.id}
              onDownload={() => onDownload(item)}
              onCancel={() => void cancel(item)}
              onOpenPage={(which) => void openPage(item.entry.id, which)}
              onReveal={() => void reveal(item.entry.id)}
              onLoadRules={() => void loadRules(item)}
              onImport={(path) => importPath(item, path)}
              onImportFile={() => setPending({ item, mode: 'continue' })}
            />
          ))}
        </div>
      )}
      {pending && (
        <LicenceDialog
          item={pending.item}
          confirmLabel={pending.mode === 'download' ? 'Accept and download' : 'Accept and continue'}
          onClose={closeDialog}
          onConfirm={onConfirm}
          onReadLicence={() => void openPage(pending.item.entry.id, 'licence')}
        />
      )}
    </div>
  );
}

function Card({
  item,
  busy,
  onDownload,
  onCancel,
  onOpenPage,
  onReveal,
  onLoadRules,
  onImport,
  onImportFile,
}: {
  item: CatalogItem;
  busy: boolean;
  onDownload: () => void;
  onCancel: () => void;
  onOpenPage: (which: 'landing' | 'licence') => void;
  onReveal: () => void;
  onLoadRules: () => void;
  onImport: (path: string) => void;
  onImportFile: () => void;
}) {
  const { entry } = item;
  const actions = actionsFor(item);
  const done = completeFiles(item);
  const progress = aggregateProgress(item);
  const showProgress = item.status === 'downloading';
  const showFiles = item.files.length > 0 && item.status !== 'none';

  return (
    <article className="cat-card" data-testid={TEST_IDS.catalogCard} data-catalog-id={entry.id}>
      <header className="cat-head">
        <h3 className="cat-name">{entry.name}</h3>
        <span
          className={`badge cat-status cat-status-${item.status}`}
          data-testid={TEST_IDS.catalogStatus}
        >
          {statusLabel(item.status)}
        </span>
      </header>
      <dl className="cat-facts">
        <dt>Publisher</dt>
        <dd>{entry.publisher}</dd>
        <dt>Version</dt>
        <dd>{entry.version}</dd>
        <dt>Format</dt>
        <dd>{formatLabel(entry.format)}</dd>
        <dt>Access</dt>
        <dd>{accessLabel(entry.access)}</dd>
        <dt>Size</dt>
        <dd>{sizeLabel(item)}</dd>
        <dt>Licence</dt>
        <dd>
          {entry.licence.name}{' '}
          <button type="button" className="btn btn-small" onClick={() => onOpenPage('licence')}>
            Read licence
          </button>
        </dd>
      </dl>
      {entry.notes && (
        <details className="cat-more">
          <summary>More</summary>
          <p>{entry.notes}</p>
        </details>
      )}

      {showProgress && (
        <div className="cat-progress-wrap">
          <div
            className="cat-progress"
            data-testid={TEST_IDS.catalogProgress}
            role="progressbar"
            aria-label={`Download progress for ${entry.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            {...(progress.percent !== undefined && { 'aria-valuenow': progress.percent })}
          >
            <div
              className="cat-progress-bar"
              style={{ width: `${progress.percent ?? 100}%` }}
              data-indeterminate={progress.percent === undefined ? 'true' : undefined}
            />
          </div>
          <span className="muted cat-progress-text">{progressText(progress)}</span>
        </div>
      )}

      {showFiles && (
        <ul className="cat-files">
          {item.files.map((f) => (
            <li key={f.file} className="cat-file">
              <span className="cat-file-name">{f.file}</span>
              <span className="muted">
                {f.status}
                {f.status !== 'complete' || f.bytes > 0 ? `, ${formatBytes(f.bytes)}` : ''}
              </span>
              {f.error && <span className="cat-file-error">{f.error}</span>}
              {item.entry.access === 'direct' &&
                done.length > 1 &&
                f.status === 'complete' &&
                f.path !== undefined &&
                entry.format !== 'fedefl-csv' &&
                entry.format !== 'other' && (
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => onImport(f.path as string)}
                  >
                    Import
                  </button>
                )}
            </li>
          ))}
        </ul>
      )}

      <div className="cat-actions">
        {actions.map((a) => {
          switch (a) {
            case 'download':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogDownload}
                  disabled={busy}
                  onClick={onDownload}
                >
                  Download
                </button>
              );
            case 'retry':
            case 'resume':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogRetry}
                  disabled={busy}
                  onClick={onDownload}
                >
                  {a === 'retry' ? 'Retry' : 'Resume'}
                </button>
              );
            case 'cancel':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogCancel}
                  disabled={busy}
                  onClick={onCancel}
                >
                  Cancel
                </button>
              );
            case 'import':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogImport}
                  onClick={() => {
                    const first = done[0];
                    if (first?.path !== undefined) onImport(first.path);
                  }}
                >
                  Import
                </button>
              );
            case 'loadRules':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogLoadRules}
                  disabled={busy}
                  aria-busy={busy}
                  onClick={onLoadRules}
                >
                  {busy ? 'Loading rules…' : 'Load mapping rules'}
                </button>
              );
            case 'noImporter':
              return (
                <span key={a} className="muted">
                  No importer for this format yet
                </span>
              );
            case 'reveal':
              return (
                <button key={a} type="button" className="btn" disabled={busy} onClick={onReveal}>
                  Show files
                </button>
              );
            case 'openPage':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogOpenPage}
                  disabled={busy}
                  onClick={() => onOpenPage('landing')}
                >
                  Open publisher page
                </button>
              );
            case 'importFile':
              return (
                <button
                  key={a}
                  type="button"
                  className="btn"
                  data-testid={TEST_IDS.catalogImportFile}
                  onClick={onImportFile}
                >
                  Import a downloaded file…
                </button>
              );
          }
        })}
      </div>
    </article>
  );
}

function LicenceDialog({
  item,
  confirmLabel,
  onClose,
  onConfirm,
  onReadLicence,
}: {
  item: CatalogItem;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: () => void;
  onReadLicence: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const checkRef = useRef<HTMLInputElement>(null);
  const { licence } = item.entry;

  useEffect(() => {
    checkRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="cat-backdrop">
      <div
        className="cat-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cat-licence-title"
        data-testid={TEST_IDS.licenceDialog}
      >
        <h3 id="cat-licence-title">{licence.name}</h3>
        <p className="muted">{item.entry.name}</p>
        <p>{licence.summary}</p>
        {licence.notes && <p className="muted">{licence.notes}</p>}
        <p>
          <button type="button" className="btn btn-small" onClick={onReadLicence}>
            Read the full licence
          </button>
        </p>
        <label className="cat-accept">
          <input
            ref={checkRef}
            type="checkbox"
            data-testid={TEST_IDS.licenceAccept}
            checked={accepted}
            onChange={(e) => setAccepted(e.target.checked)}
          />
          <span>I have read and accept these terms</span>
        </label>
        <div className="cat-dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.licenceConfirm}
            disabled={!accepted}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
