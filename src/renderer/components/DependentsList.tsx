import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { Dependents, DependentSetup } from '../../shared/dto';
import { LINKS, TEST_IDS } from '../../shared/testids';
import { countLabel, usedByText } from './delete-text';
import './delete-check.css';

/** The processes and product stages that link to an item, per library, as links. */
export function UsersList({ libraries, users }: Pick<Dependents, 'libraries' | 'users'>) {
  return (
    <div className="del-list">
      {libraries.map((l) => {
        const named = users.filter((u) => u.library === l.library);
        const rest = l.processes + l.stages - named.length;
        return (
          <div key={l.library}>
            <strong>{l.library}</strong> <span className="muted">{countLabel(l)}</span>
            <ul>
              {named.map((u) => (
                <li key={`${u.kind}:${u.id}`}>
                  <Link to={u.kind === 'process' ? LINKS.process(u.id) : LINKS.stage(u.id)}>
                    {u.name}
                  </Link>
                </li>
              ))}
              {rest > 0 && (
                <li className="muted">
                  {named.length > 0 ? 'and ' : ''}
                  {rest.toLocaleString('en-US')} more
                </li>
              )}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** The calculation setups that name an item, each with a remark after its library. */
export function SetupsList({
  setups,
  remark,
}: {
  setups: readonly DependentSetup[];
  remark?: (s: DependentSetup) => ReactNode;
}) {
  return (
    <div data-testid={TEST_IDS.deleteSetups}>
      {setups.length === 1 ? 'This setup names it:' : 'These setups name it:'}
      <ul className="del-list">
        {setups.map((s) => (
          <li key={s.id}>
            <Link to={LINKS.setup(s.id)}>{s.name}</Link>{' '}
            <span className="muted">
              {s.library}
              {remark && <> · {remark(s)}</>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What **Used by** shows: what links to the item, and the setups that name it. */
export function UsedBy({
  name,
  dependents,
  onClose,
}: {
  name: string;
  dependents: Dependents;
  onClose: () => void;
}) {
  return (
    <div className="del-check" role="status" data-testid={TEST_IDS.usedByList}>
      <p>{usedByText(name, dependents)}</p>
      {dependents.libraries.length > 0 && <UsersList {...dependents} />}
      {dependents.shared?.map(({ name: product, usedBy }) => (
        <p key={product}>
          "{product}" is also the product of{' '}
          {usedBy && (
            <Link
              to={usedBy.kind === 'process' ? LINKS.process(usedBy.id) : LINKS.stage(usedBy.id)}
            >
              {usedBy.name}
            </Link>
          )}
          , so what uses that name links to neither and isn't listed. Rename one of them.
        </p>
      ))}
      {dependents.setups.length > 0 && <SetupsList setups={dependents.setups} />}
      <div className="del-buttons">
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
