import { useState } from 'react';
import { APP_NAME } from '../../../../shared/app-info';
import { TEST_IDS } from '../../../../shared/testids';
import type { TemplateKind } from '../../../../shared/dto';
import { useToasts } from '../../../components/Toasts';
import { invoke } from '../../../lib/ipc';

/** Step 1: choose a file, or save a blank template. */
export function FileStep({
  catalogId,
  catalogName,
  busy,
  onChosen,
}: {
  catalogId?: string;
  /** The catalog entry's name, when the wizard was opened for one. */
  catalogName?: string;
  busy: boolean;
  onChosen: (path: string) => void;
}) {
  const toasts = useToasts();
  const [choosing, setChoosing] = useState(false);

  async function choose() {
    setChoosing(true);
    try {
      const path = await invoke('import:choose');
      if (path !== undefined) onChosen(path);
    } catch (e) {
      toasts.error(e, 'Could not choose a file');
    } finally {
      setChoosing(false);
    }
  }

  async function saveTemplate(kind: TemplateKind) {
    try {
      const path = await invoke('templates:save', { kind });
      if (path !== undefined) toasts.info(`Template saved to ${path}`);
    } catch (e) {
      toasts.error(e, 'Could not save the template');
    }
  }

  async function openLicence() {
    if (catalogId === undefined) return;
    try {
      await invoke('catalog:openPage', { id: catalogId, which: 'licence' });
    } catch (e) {
      toasts.error(e, 'Could not open the licence page');
    }
  }

  return (
    <div className="imp-panel" data-testid={TEST_IDS.importStep('file')}>
      {catalogId !== undefined && (
        <p className="imp-note">
          Importing a file for <strong>{catalogName ?? catalogId}</strong>.{' '}
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => void openLicence()}
          >
            Read its licence
          </button>
        </p>
      )}
      <p>
        Supported files: openLCA JSON-LD zips, ILCD zips, EcoSpold 1 and 2 files, and {APP_NAME}{' '}
        Excel templates.
      </p>
      <div className="imp-actions">
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.importChooseFile}
          disabled={busy || choosing}
          onClick={() => void choose()}
        >
          Choose file…
        </button>
      </div>
      <h3 className="imp-sub">Templates</h3>
      <p className="muted">Fill in a blank template, then import it here.</p>
      <div className="imp-actions">
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.saveTemplate('process')}
          onClick={() => void saveTemplate('process')}
        >
          Save blank process template
        </button>
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.saveTemplate('cf')}
          onClick={() => void saveTemplate('cf')}
        >
          Save blank CF table template
        </button>
      </div>
    </div>
  );
}
