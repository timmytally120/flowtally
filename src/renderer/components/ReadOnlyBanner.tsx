import { useState } from 'react';
import { useNavigate } from 'react-router';
import type { LibraryInfo } from '../../shared/dto';
import { LINKS, TEST_IDS } from '../../shared/testids';
import { invoke } from '../lib/ipc';
import { NewProject } from './NewProject';
import { useToasts, type Toasts } from './Toasts';

/** Copies a process or product stage into a project, and gives the link that opens the copy. */
export async function copyItem(
  { kind, id }: { kind: 'process' | 'stage'; id: number },
  toLibraryId: number,
  toasts: Toasts,
): Promise<string> {
  const copied = await invoke(kind === 'process' ? 'process:copy' : 'stage:copy', {
    id,
    toLibraryId,
  });
  toasts.info(kind === 'process' ? 'Process copied' : 'Product stage copied');
  // Stays until it is closed: the copy can give other results.
  if (copied.note !== undefined) toasts.error(copied.note, 'Check the copy');
  return kind === 'process' ? LINKS.process(copied.id) : LINKS.stage(copied.id);
}

/** Says that the open item is in a read-only library, and copies it to a project to edit there. */
export function ReadOnlyBanner({
  item,
  library,
  projects,
}: {
  item: { kind: 'process' | 'stage'; id: number };
  library: string;
  projects: readonly LibraryInfo[];
}) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const [chosen, setTarget] = useState<number | undefined>(projects[0]?.id);
  // A project made with New project… arrives in `projects` after the banner first rendered.
  const target = projects.find((l) => l.id === chosen)?.id ?? projects[0]?.id;
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    if (target === undefined) return;
    setBusy(true);
    try {
      void navigate(await copyItem(item, target, toasts));
    } catch (e) {
      toasts.error(e, 'Copy failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="banner" role="status" data-testid={TEST_IDS.readOnlyBanner}>
      <span>
        This {item.kind === 'process' ? 'process' : 'product stage'} is in the read-only library "
        {library}". Copy it to a project to edit it.
      </span>
      <span className="toolbar-spacer" />
      {projects.length > 0 ? (
        <>
          <select
            className="select"
            aria-label="Copy to library"
            value={target}
            onChange={(e) => setTarget(Number(e.target.value))}
          >
            {projects.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary"
            data-testid={TEST_IDS.copyToProject}
            disabled={busy}
            onClick={() => void copy()}
          >
            Copy to project
          </button>
        </>
      ) : (
        <>
          <span className="muted">No project to copy into yet.</span>
          <NewProject onCreated={(lib) => setTarget(lib.id)} />
        </>
      )}
    </div>
  );
}
