import { useMemo, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { EmptyState, LoadError, Loading } from '../../components/EmptyState';
import { useRovingList } from '../../components/tree/useRoving';
import { useInvoke } from '../../lib/hooks';
import { groupMethods } from './method-groups';
import './methods.css';

export function MethodsPage() {
  const methods = useInvoke('method:list', [], [], { refreshOn: ['method'] });
  const [filter, setFilter] = useState('');
  const groups = useMemo(() => groupMethods(methods.data ?? [], filter), [methods.data, filter]);
  const flat = groups.flatMap((g) => g.methods);
  const roving = useRovingList(flat.length);
  const empty = methods.data?.length === 0;

  return (
    <div className="split">
      <aside className="split-side" aria-label="Methods">
        <h1 data-testid={TEST_IDS.routeTitle}>Methods</h1>
        {methods.error ? (
          <LoadError message={methods.error} onRetry={methods.reload} />
        ) : !methods.data ? (
          <Loading />
        ) : empty ? (
          <EmptyState title="No methods in this database">
            Impact assessment methods arrive with imported libraries.
          </EmptyState>
        ) : (
          <>
            <input
              type="search"
              className="input"
              aria-label="Filter methods"
              placeholder="Filter methods"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {flat.length === 0 ? (
              <p className="muted mth-note">No method matches.</p>
            ) : (
              <div className="mth-list" data-testid={TEST_IDS.methodList} role="list">
                {groups.map((g) => (
                  <section key={g.library} className="mth-group" aria-label={g.library}>
                    <h2 className="mth-group-title">{g.library}</h2>
                    {g.methods.map((m) => {
                      const i = flat.indexOf(m);
                      return (
                        <NavLink
                          key={m.id}
                          to={LINKS.method(m.id)}
                          role="listitem"
                          className="mth-item"
                          data-testid={TEST_IDS.methodItem}
                          {...roving.itemProps(i)}
                        >
                          <span>{m.name}</span>
                          {m.category && <span className="muted mth-cat">{m.category}</span>}
                        </NavLink>
                      );
                    })}
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </aside>
      <div className="split-main">
        <Outlet />
      </div>
    </div>
  );
}
