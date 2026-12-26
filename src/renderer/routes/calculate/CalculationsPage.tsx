import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink, useNavigate, useOutlet } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import type { SetupSummary } from '../../../shared/dto';
import { EmptyState, Loading, LoadError } from '../../components/EmptyState';
import { useInvoke } from '../../lib/hooks';
import './calculate.css';

export function CalculationsPage() {
  const navigate = useNavigate();
  const outlet = useOutlet();
  const setups = useInvoke('setup:list', [{}], [], { refreshOn: ['setup'] });
  const libs = useInvoke('library:list', [], [], { refreshOn: ['setup'] });
  const [newLib, setNewLib] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const projects = useMemo(
    () => (libs.data ?? []).filter((l) => l.kind === 'project'),
    [libs.data],
  );
  const groups = useMemo(() => {
    const m = new Map<string, SetupSummary[]>();
    for (const s of setups.data ?? []) {
      const l = m.get(s.library) ?? [];
      l.push(s);
      m.set(s.library, l);
    }
    return [...m.entries()];
  }, [setups.data]);

  const libId = newLib !== '' ? Number(newLib) : projects[0]?.id;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('a[data-calc-item]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  return (
    <div className="split">
      <aside className="split-side" aria-label="Calculation setups">
        <h1 data-testid={TEST_IDS.routeTitle}>Calculations</h1>
        <div className="calc-new">
          {projects.length > 1 && (
            <select
              className="select"
              aria-label="Project library for the new setup"
              value={libId ?? ''}
              onChange={(e) => setNewLib(e.target.value)}
            >
              {projects.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={libId === undefined}
            title={libId === undefined ? 'Create a project library first' : undefined}
            onClick={() => {
              if (libId !== undefined) void navigate(LINKS.newSetup(libId));
            }}
          >
            New setup
          </button>
        </div>
        {setups.loading && !setups.data && <Loading />}
        {setups.error && <LoadError message={setups.error} onRetry={setups.reload} />}
        {setups.data && groups.length === 0 && <p className="muted">No setups yet.</p>}
        <div data-testid={TEST_IDS.setupList} ref={listRef} onKeyDown={onKey}>
          {groups.map(([lib, items]) => (
            <section key={lib} className="calc-group">
              <h2 className="calc-group-title">{lib}</h2>
              <ul className="calc-list">
                {items.map((s) => (
                  <li key={s.id}>
                    <NavLink
                      to={LINKS.setup(s.id)}
                      data-calc-item
                      data-testid={TEST_IDS.setupItem}
                      className={({ isActive }) =>
                        isActive ? 'calc-item calc-item-active' : 'calc-item'
                      }
                    >
                      <span className="calc-item-name">{s.name}</span>
                      <span className="badge">
                        {s.calculation === 'analyze' ? 'Analyze' : 'Compare'}
                      </span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </aside>
      <div className="split-main">
        {outlet ?? <EmptyState title="Choose a calculation setup or create one" />}
      </div>
    </div>
  );
}
