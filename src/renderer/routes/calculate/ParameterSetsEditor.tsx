import { useState } from 'react';
import {
  MAX_PARAMETER_SETS,
  parameterRefKey,
  type CalculationSetup,
  type ParameterSetProblems,
  type ParameterSets,
} from '../../../core/model';
import type { StoredParameterDto } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { useInvoke } from '../../lib/hooks';
import { NumberInput, TextInput } from '../process/fields';
import {
  addParameters,
  addSet,
  levelText,
  NO_SETS,
  parameterChoices,
  removeParameter,
  removeSet,
  renameSet,
  setValue,
} from './parameter-set-helpers';

const PROBLEMS = {
  missing: 'Not found: deleted or renamed',
  ambiguous: 'Several items with this name have it',
  calculated: 'Calculated now, so it can’t be set',
} as const;

const storedValue = (s: StoredParameterDto | undefined): number | undefined =>
  s && 'value' in s ? s.value : undefined;

/**
 * The setup's parameter sets: a row per parameter, a column per set. Calculate gives the
 * results of all sets side by side.
 */
export function ParameterSetsEditor({
  setup,
  libraries,
  problems,
  onChange,
}: {
  setup: CalculationSetup;
  /** The calculation's own choice of libraries, if it has one. */
  libraries: string[] | undefined;
  /** Shown once the setup was saved or calculated with them. */
  problems: ParameterSetProblems | undefined;
  onChange: (s: ParameterSets, key?: string) => void;
}) {
  const sets = setup.parameterSets ?? NO_SETS;
  const [adding, setAdding] = useState(false);
  const refs = [...sets.parameters];
  const stored = useInvoke('parameters:stored', [{ refs }], [refs.map(parameterRefKey).join('|')], {
    skip: refs.length === 0,
    refreshOn: ['process', 'stage', 'parameters', 'database-parameters'],
  });
  // An answer for the list before this one doesn't fit its rows.
  const now = stored.data?.length === refs.length && !stored.loading ? stored.data : [];
  const hasProduct = setup.products.some((p) => p.product.trim() !== '' && p.project !== '');

  return (
    <div data-testid={TEST_IDS.parameterSets}>
      <h2>Parameter sets</h2>
      <p className="muted calc-hint">
        Calculates once with each set of values and shows the results side by side. The stored
        values don’t change.
      </p>
      {problems?.general && <p className="field-error">{problems.general}</p>}
      {sets.parameters.length + sets.sets.length > 0 && (
        <div className="calc-sets-box">
          <table className="table calc-sets" aria-label="Parameter sets">
            <thead>
              <tr>
                <th scope="col">Parameter</th>
                <th scope="col" className="calc-sets-number">
                  Stored value
                </th>
                {sets.sets.map((set, i) => (
                  <th key={i} scope="col">
                    <span className="calc-sets-head">
                      <TextInput
                        path={`parameterSets.${i}.name`}
                        label={`Name of set ${i + 1}`}
                        value={set.name}
                        invalid={problems?.names[i] !== undefined}
                        onChange={(name) => onChange(renameSet(sets, i, name), `set-name${i}`)}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`Remove set ${set.name}`}
                        title="Remove set"
                        onClick={() => onChange(removeSet(sets, i))}
                      >
                        ×
                      </button>
                    </span>
                    {problems?.names[i] && <span className="field-error">{problems.names[i]}</span>}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {sets.parameters.map((p, k) => {
                const s = now[k];
                return (
                  <tr key={parameterRefKey(p)} data-testid={TEST_IDS.parameterSetRow}>
                    <th scope="row">
                      {p.name}
                      <span className="muted calc-sets-owner">{levelText(p)}</span>
                    </th>
                    <td className="calc-sets-number">
                      {s && 'problem' in s ? (
                        <span className="field-error">{PROBLEMS[s.problem]}</span>
                      ) : (
                        (s?.value ?? '')
                      )}
                    </td>
                    {sets.sets.map((set, i) => {
                      const value = set.values[k]!;
                      const problem = problems?.values[`${i}:${k}`];
                      const changed = s !== undefined && storedValue(s) !== value;
                      return (
                        <td key={i} className={changed ? 'calc-sets-changed' : undefined}>
                          <NumberInput
                            path={`parameterSets.${i}.${k}`}
                            label={`${p.name} in ${set.name}`}
                            value={value}
                            invalid={problem !== undefined}
                            onChange={(v) =>
                              onChange(setValue(sets, i, k, v), `set-value${i}:${k}`)
                            }
                          />
                          {problem && <span className="field-error">{problem}</span>}
                        </td>
                      );
                    })}
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`Remove parameter ${p.name}`}
                        title="Remove parameter"
                        onClick={() => onChange(removeParameter(sets, k))}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="calc-sets-actions">
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.addSetParameter}
          disabled={!hasProduct || adding}
          title={hasProduct ? undefined : 'Choose a product first'}
          onClick={() => setAdding(true)}
        >
          Add parameter…
        </button>
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.addParameterSet}
          disabled={
            sets.parameters.length === 0 || stored.loading || sets.sets.length >= MAX_PARAMETER_SETS
          }
          title={
            sets.parameters.length === 0
              ? 'Add a parameter first'
              : 'A new set starts with the stored values'
          }
          onClick={() => onChange(addSet(sets, now.map(storedValue)))}
        >
          Add set
        </button>
      </div>
      {adding && (
        <ParameterPicker
          setup={setup}
          libraries={libraries}
          sets={sets}
          onAdd={(s) => {
            onChange(s);
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

/** The input parameters the setup's products use, to choose from. */
function ParameterPicker({
  setup,
  libraries,
  sets,
  onAdd,
  onClose,
}: {
  setup: CalculationSetup;
  libraries: string[] | undefined;
  sets: ParameterSets;
  onAdd: (s: ParameterSets) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const products = setup.products.filter((p) => p.product.trim() !== '' && p.project !== '');
  const request = {
    // Values and names being typed don't matter here, and may not be valid yet.
    setup: { ...setup, products, parameterSets: NO_SETS },
    ...(libraries && { libraries }),
  };
  const found = useInvoke(
    'calc:parameters',
    [request],
    [
      products.map((p) => `${p.project}|${p.product}`).join('||'),
      setup.excludeInfrastructure,
      libraries?.join('|'),
    ],
    { refreshOn: ['process', 'stage', 'parameters', 'database-parameters'] },
  );
  const open = parameterChoices(found.data ?? [], sets.parameters, '');
  const shown = parameterChoices(found.data ?? [], sets.parameters, text);
  const picked = open.filter((f) => chosen.has(parameterRefKey(f.ref)));
  const toggle = (key: string) =>
    setChosen((c) => {
      const next = new Set(c);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <div
      className="calc-sets-picker"
      role="group"
      aria-label="Add parameters"
      data-testid={TEST_IDS.parameterPicker}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <input
        className="input"
        type="search"
        aria-label="Filter parameters"
        placeholder="Filter by name, process or stage"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {found.error ? (
        <p className="field-error" role="alert">
          {found.error}
        </p>
      ) : found.loading ? (
        <p className="muted" role="status">
          Looking for the parameters the products use…
        </p>
      ) : shown.length === 0 ? (
        <p className="muted">
          {open.length > 0
            ? 'No parameter matches.'
            : sets.parameters.length > 0
              ? 'The products use no other input parameters.'
              : 'The products use no input parameters.'}
        </p>
      ) : (
        <ul className="calc-sets-choices">
          {shown.map((f) => {
            const key = parameterRefKey(f.ref);
            return (
              <li key={key}>
                <label>
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={chosen.has(key)}
                    onChange={() => toggle(key)}
                  />
                  <span>{f.ref.name}</span>
                  <span className="muted">{levelText(f.ref)}</span>
                  <span className="calc-sets-number">{f.value}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="calc-sets-actions">
        <button
          type="button"
          className="btn btn-small btn-primary"
          data-testid={TEST_IDS.addChosenParameters}
          disabled={picked.length === 0}
          onClick={() => onAdd(addParameters(sets, picked))}
        >
          {picked.length > 1 ? `Add ${picked.length} parameters` : 'Add parameter'}
        </button>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
