import { describeParameter, parameterKey } from '../../../../core/model';
import type { DatabaseParameterConflict } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';

/**
 * The file's database parameters that this database defines differently: Skip (preset) keeps the
 * current value, Replace takes the file's (B24).
 */
export function DatabaseParameters({
  conflicts,
  replace,
  onReplace,
}: {
  conflicts: readonly DatabaseParameterConflict[];
  /** Keys (`parameterKey`) of the parameters to replace. */
  replace: readonly string[];
  onReplace: (replace: string[]) => void;
}) {
  const chosen = new Set(replace);
  const n = conflicts.length;
  const pick = (key: string, on: boolean) =>
    onReplace(on ? [...new Set([...replace, key])] : replace.filter((k) => k !== key));
  return (
    <section
      className="banner imp-replace"
      aria-label="Database parameters"
      data-testid={TEST_IDS.importParameters}
    >
      <p>
        <strong>
          {n === 1 ? '1 database parameter' : `${n.toLocaleString('en-US')} database parameters`}
        </strong>{' '}
        in this file already {n === 1 ? 'exists' : 'exist'} with another definition. Replace changes
        the results of every process and product stage that uses the name, in all projects, except
        where a project has its own parameter of that name.
      </p>
      {n > 1 && (
        <div className="imp-actions">
          <button type="button" className="btn btn-small" onClick={() => onReplace([])}>
            Skip all
          </button>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => onReplace(conflicts.map((c) => parameterKey(c.imported.name)))}
          >
            Replace all
          </button>
        </div>
      )}
      <div className="imp-params">
        <table className="table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Current</th>
              <th>Imported</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {conflicts.map(({ current, imported }) => {
              const key = parameterKey(imported.name);
              const option = (label: string, on: boolean) => (
                <label className="checkbox">
                  <input
                    type="radio"
                    name={`imp-param-${key}`}
                    aria-label={`${label} ${current.name}`}
                    checked={chosen.has(key) === on}
                    onChange={() => pick(key, on)}
                  />
                  {label}
                </label>
              );
              return (
                <tr key={key}>
                  <th scope="row">{current.name}</th>
                  <td>{describeParameter(current)}</td>
                  <td>{describeParameter(imported)}</td>
                  <td>
                    <div className="imp-param-action">
                      {option('Skip', false)}
                      {option('Replace', true)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
