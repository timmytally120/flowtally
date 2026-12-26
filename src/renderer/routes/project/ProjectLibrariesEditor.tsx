import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import type { LibraryItem, ProjectLibrariesDoc } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { LibraryOrder, type OrderedLibrary } from '../../components/LibraryOrder';
import { LoadError, Loading } from '../../components/EmptyState';
import { StaleDraftBanner } from '../../components/RestoredDraft';
import { useToasts } from '../../components/Toasts';
import { useDraft } from '../../lib/draft';
import { useInvoke } from '../../lib/hooks';
import { invoke } from '../../lib/ipc';
import { useShortcut } from '../../lib/shortcuts';
import './project-fields.css';

/**
 * A project's libraries: the libraries its calculations link to after the project itself, in order.
 */
export function ProjectLibrariesEditor() {
  const { libraryId: param } = useParams();
  const libraryId = Number(param);
  const valid = Number.isInteger(libraryId) && libraryId > 0;
  const doc = useInvoke('project-libraries:get', [{ libraryId }], [libraryId], {
    skip: !valid,
    refreshOn: ['project-libraries'],
  });
  let body;
  if (!valid) body = <LoadError message="This libraries link is not valid." />;
  else if (doc.error && !doc.data) body = <LoadError message={doc.error} onRetry={doc.reload} />;
  else if (!doc.data || doc.data.libraryId !== libraryId) body = <Loading />;
  else body = <LibrariesBody key={libraryId} doc={doc.data} />;
  return (
    <section className="screen gs-screen" data-testid={TEST_IDS.projectLibrariesEditor}>
      <h1 data-testid={TEST_IDS.routeTitle}>Libraries</h1>
      {body}
    </section>
  );
}

/** The saved list as ids; `null` when none is saved (the default applies). */
type Saved = number[] | null;

const savedOf = (doc: ProjectLibrariesDoc): Saved =>
  doc.isDefault ? null : doc.linked.map((l) => l.id);
const same = (a: Saved, b: Saved) => JSON.stringify(a) === JSON.stringify(b);

function LibrariesBody({ doc }: { doc: ProjectLibrariesDoc }) {
  const toasts = useToasts();
  const saved = useRef<Saved>(savedOf(doc));
  const draft = useDraft<Saved>(savedOf(doc), `project-libraries:${doc.libraryId}`, {
    libraryId: doc.libraryId,
    loaded: true,
  });
  const { value: ids, set } = draft;
  const idsRef = useRef(ids);
  useEffect(() => {
    idsRef.current = ids;
  });
  const ro = !doc.editable;

  // Saved elsewhere (undo, redo): follow it, keeping unsaved edits.
  const seen = useRef(doc);
  useEffect(() => {
    if (doc === seen.current) return;
    seen.current = doc;
    const next = savedOf(doc);
    if (same(next, saved.current)) return;
    saved.current = next;
    if (draft.dirty) draft.markSaved(next);
    else draft.reset(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const byId = new Map<number, LibraryItem>(
    [...doc.available, ...doc.linked].map((l) => [l.id, l]),
  );
  const byName = new Map<string, LibraryItem>([...byId.values()].map((l) => [l.name, l]));
  // While nothing is saved, the default list is shown; editing it makes it the project's own.
  const isDefault = ids === null;
  const shown: LibraryItem[] = isDefault
    ? doc.linked
    : ids.map((id) => byId.get(id)).filter((l) => l !== undefined);

  const change = (libs: OrderedLibrary[]) => {
    const next = libs.map((l) => byName.get(l.name)?.id).filter((id) => id !== undefined);
    // An empty list is the default.
    set(next.length === 0 ? null : next);
  };

  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    if (ro || saving) return;
    const current = idsRef.current;
    setSaving(true);
    try {
      const result = await invoke('project-libraries:save', {
        libraryId: doc.libraryId,
        libraryIds: current ?? [],
      });
      const next = savedOf(result);
      saved.current = next;
      if (idsRef.current === current) draft.reset(next);
      else draft.markSaved(next);
      toasts.info('Saved');
    } catch (e) {
      toasts.error(e, 'Save failed');
    } finally {
      setSaving(false);
    }
  }, [ro, saving, doc.libraryId, toasts, draft]);
  useShortcut('Ctrl+S', () => void save(), !ro);

  return (
    <div className="gs-body">
      <div className="toolbar pe-header">
        <span className="muted">{doc.library}</span>
        {draft.dirty && <span className="badge pe-dirty">Unsaved changes</span>}
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.revert}
          disabled={ro || !draft.dirty}
          onClick={() => set(saved.current)}
        >
          Revert
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid={TEST_IDS.saveProjectLibraries}
          disabled={ro || saving}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
      {ro && (
        <div className="banner" role="status" data-testid={TEST_IDS.readOnlyBanner}>
          Only a project has a library list that can be edited. &quot;{doc.library}&quot; is a
          read-only {doc.kind} library; it links to itself, then the aggregated libraries.
        </div>
      )}
      {draft.restoredStale && draft.dirty && (
        <StaleDraftBanner what="the project's library list" onDiscard={() => draft.discard()} />
      )}
      {draft.restored && !draft.restoredStale && (
        <div className="banner" role="status" data-testid={TEST_IDS.restoredDraft}>
          <span>Restored your unsaved changes.</span>
          <span className="toolbar-spacer" />
          <button
            type="button"
            className="btn"
            data-testid={TEST_IDS.discardDraft}
            onClick={() => draft.discard()}
          >
            Discard
          </button>
        </div>
      )}
      <section className="gs-group">
        <h2>Libraries used by this project</h2>
        <p className="muted gs-intro">
          When you calculate, products link to this project first, then to these libraries in order:
          an earlier library wins when several supply a product of the same name. Products from
          other libraries are marked in the editors and can&apos;t be linked.
        </p>
        {isDefault && (
          <p className="muted gs-note" role="status">
            Default: the aggregated libraries. Add, remove or move a library to choose this
            project&apos;s own list.
          </p>
        )}
        <LibraryOrder
          first={
            <span className="lib-order-name">
              {doc.library}
              <span className="badge lib-order-kind">this {doc.kind}</span>
            </span>
          }
          libs={shown.map((l) => ({ name: l.name, kind: l.kind }))}
          available={doc.available.map((l) => ({ name: l.name, kind: l.kind }))}
          isCustom={!isDefault}
          disabled={ro}
          onChange={change}
          onReset={() => set(null)}
        />
      </section>
    </div>
  );
}
