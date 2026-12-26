import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Dependents, LibraryInfo } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { DeleteCheck } from '../../components/DeleteCheck';
import { UsedBy } from '../../components/DependentsList';
import { NewProject } from '../../components/NewProject';
import { copyItem } from '../../components/ReadOnlyBanner';
import { useToasts } from '../../components/Toasts';
import { useChangeVersion, useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { compareLink, type ProductItem } from '../calculate/setup-helpers';
import { STAGE_TYPE_ORDER, stageTypeLabel } from './categories';
import { openItemOf } from './explorer-nodes';
import { itemOfKey } from './selection';

/** The item a selection key names, with its first product (as Analyze takes it); undefined when it is gone. */
async function productItemOf(key: string): Promise<ProductItem | undefined> {
  const item = itemOfKey(key);
  try {
    if (item?.kind === 'process') {
      const d = await invoke('process:get', { id: item.id });
      return { product: d.process.products[0], libraryId: d.libraryId, library: d.library };
    }
    if (item?.kind === 'stage') {
      const d = await invoke('stage:get', { id: item.id });
      return { product: d.stage.products[0], libraryId: d.libraryId, library: d.library };
    }
  } catch {
    // Deleted since it was selected: skipped like an item without a product.
  }
  return undefined;
}

/**
 * New project, process and product stage; Compare of the selected items; and Copy, Used by
 * and Delete (project libraries only) for the open item.
 */
export function ExplorerActions({
  libraries,
  filterLibraryId,
  selection,
  picked,
  onClearSelection,
}: {
  libraries: readonly LibraryInfo[];
  filterLibraryId: number | undefined;
  /** The selected processes and product stages, in selection order. */
  selection: readonly string[];
  /** Whether anything was picked (Clear selection has something to clear). */
  picked: boolean;
  onClearSelection: () => void;
}) {
  const navigate = useNavigate();
  const toasts = useToasts();
  const { pathname } = useLocation();
  const open = openItemOf(pathname);

  const projects = libraries.filter((l) => l.editable);
  const [targetId, setTargetId] = useState<number>();
  const preferred = projects.find((l) => l.id === filterLibraryId)?.id ?? projects[0]?.id;
  const target = projects.find((l) => l.id === targetId)?.id ?? preferred;
  const [stageType, setStageType] = useState<string>(STAGE_TYPE_ORDER[0]);
  /** Delete or Used by was pressed for this item; what uses it, as found then. */
  const [asked, setAsked] = useState<{
    what: 'delete' | 'uses';
    key: string;
    version: number;
    dependents: Dependents;
  }>();
  const version = useChangeVersion('all');
  const openKey = open ? `${open.kind}:${open.id}` : undefined;
  // Saved changes since then may have added or removed uses: the answer goes away.
  const answer =
    asked !== undefined && asked.key === openKey && asked.version === version ? asked : undefined;
  const [busy, setBusy] = useState(false);

  const process = useInvoke('process:get', [{ id: open?.id ?? 0 }], [open?.id], {
    skip: open?.kind !== 'process',
    refreshOn: ['process'],
  });
  const stage = useInvoke('stage:get', [{ id: open?.id ?? 0 }], [open?.id], {
    skip: open?.kind !== 'stage',
    refreshOn: ['stage'],
  });
  const doc =
    open?.kind === 'process' ? process.data : open?.kind === 'stage' ? stage.data : undefined;
  const itemName =
    open?.kind === 'process'
      ? process.data?.process.name
      : (stage.data?.stage.products[0]?.name ?? 'this stage');
  const loaded = doc !== undefined && doc.id === open?.id;
  const deletable = loaded && doc.editable;

  const run = async (fn: () => Promise<void>, context: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toasts.error(e, context);
    } finally {
      setBusy(false);
    }
  };

  const copy = () =>
    run(async () => {
      if (!open || target === undefined) return;
      void navigate(await copyItem({ kind: open.kind, id: open.id }, target, toasts));
    }, 'Copy');

  const compare = () =>
    run(async () => {
      const items = await Promise.all(selection.map(productItemOf));
      const { link, skipped } = compareLink(items, libraries);
      if (link === undefined) {
        toasts.error(
          'Select at least two processes or product stages that have a product.',
          'Compare',
        );
        return;
      }
      if (skipped > 0) {
        toasts.info(
          `Left out ${skipped} selected ${skipped === 1 ? 'item' : 'items'} without a product`,
        );
      }
      void navigate(link);
    }, 'Compare');

  const ask = (what: 'delete' | 'uses') =>
    run(
      async () => {
        if (!open || openKey === undefined) return;
        const dependents = await invoke(
          open.kind === 'process' ? 'process:dependents' : 'stage:dependents',
          { id: open.id },
        );
        setAsked({ what, key: openKey, version, dependents });
      },
      what === 'delete' ? 'Delete' : 'Used by',
    );

  const remove = () =>
    run(async () => {
      if (!open) return;
      await invoke(open.kind === 'process' ? 'process:delete' : 'stage:delete', { id: open.id });
      setAsked(undefined);
      toasts.info(`Deleted "${itemName ?? ''}"`);
      void navigate('/explorer');
    }, 'Delete');

  return (
    <div className="exp-actions" role="group" aria-label="Actions">
      <div className="exp-actions-row">
        <label className="exp-target">
          <span className="muted">Project</span>
          <select
            className="select"
            value={target ?? ''}
            disabled={projects.length === 0}
            onChange={(e) => setTargetId(Number(e.target.value))}
            aria-label="Target project"
          >
            {projects.length === 0 && <option value="">No project</option>}
            {projects.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <NewProject onCreated={(lib) => setTargetId(lib.id)} />
      </div>
      <div className="exp-actions-row">
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.newProcess}
          disabled={target === undefined}
          onClick={() => target !== undefined && void navigate(LINKS.newProcess(target))}
        >
          New process
        </button>
        <select
          className="select"
          value={stageType}
          aria-label="Stage type"
          onChange={(e) => setStageType(e.target.value)}
        >
          {STAGE_TYPE_ORDER.map((t) => (
            <option key={t} value={t}>
              {stageTypeLabel(t)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.newStage}
          disabled={target === undefined}
          onClick={() => target !== undefined && void navigate(LINKS.newStage(target, stageType))}
        >
          New product stage
        </button>
      </div>
      <div className="exp-actions-row">
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.compareSelected}
          disabled={busy || selection.length < 2}
          title={
            selection.length < 2
              ? 'Ctrl+click (⌘+click) or Shift+click two or more processes or product stages'
              : 'Open a Compare setup with 1 unit of each selected product'
          }
          onClick={() => void compare()}
        >
          Compare{selection.length >= 2 ? ` (${selection.length})` : ''}
        </button>
        {picked && (
          <button
            type="button"
            className="btn btn-small"
            data-testid={TEST_IDS.clearSelection}
            onClick={onClearSelection}
          >
            Clear selection
          </button>
        )}
      </div>
      <div className="exp-actions-row">
        {answer?.what === 'delete' ? (
          <DeleteCheck
            name={itemName ?? ''}
            question={`Delete "${itemName ?? ''}"?`}
            confirmLabel="Confirm delete"
            dependents={answer.dependents}
            busy={busy}
            onConfirm={() => void remove()}
            onClose={() => setAsked(undefined)}
          />
        ) : answer ? (
          <UsedBy
            name={itemName ?? ''}
            dependents={answer.dependents}
            onClose={() => setAsked(undefined)}
          />
        ) : (
          <>
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.copyItem}
              disabled={busy || !loaded || target === undefined}
              title="Copy the open process or product stage into the target project"
              onClick={() => void copy()}
            >
              Copy
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid={TEST_IDS.usedBy}
              disabled={busy || !loaded}
              title="Show what links to the open process or product stage"
              onClick={() => void ask('uses')}
            >
              Used by
            </button>
            <button
              type="button"
              className="btn btn-small btn-danger"
              data-testid={TEST_IDS.deleteItem}
              disabled={!deletable || busy}
              title={
                open && doc && !doc.editable ? 'Items in libraries cannot be deleted' : undefined
              }
              onClick={() => void ask('delete')}
            >
              Delete
            </button>
          </>
        )}
      </div>
    </div>
  );
}
