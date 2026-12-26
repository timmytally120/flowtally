import { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { EmptyState, LoadError, Loading } from '../../components/EmptyState';
import { VirtualList } from '../../components/VirtualList';
import { useToasts } from '../../components/Toasts';
import { useInvoke } from '../../lib/hooks';
import { formatNumber } from '../../lib/format';
import { invoke } from '../../lib/ipc';
import { countingDamageCategory } from '../../../core/model';
import type { MethodFactorRow } from '../../../shared/dto';
import { CopyMethod, DeleteMethod, FactorForm } from './MethodEditing';
import { filterFactors, methodSteps } from './method-groups';
import { METHOD_TEST_IDS } from './testids';
import './methods.css';

export function MethodDetail() {
  const id = Number(useParams().id);
  const valid = Number.isInteger(id) && id > 0;
  const method = useInvoke('method:get', [{ id }], [id], {
    skip: !valid,
    refreshOn: ['method'],
  });
  // The impact category whose factors are open, kept with its method: opening another
  // method (or a new copy) starts with none open.
  const [open, setOpen] = useState<{ method: number; category: string }>();
  const shown = open?.method === id ? open.category : undefined;
  const setShown = (category: string | undefined) =>
    setOpen(category === undefined ? undefined : { method: id, category });

  if (!valid) return <EmptyState title="Unknown method" />;
  if (method.error) return <LoadError message={method.error} onRetry={method.reload} />;
  const m = method.data;
  if (!m) return <Loading />;
  const countedIn = countingDamageCategory(m.damageCategories);

  return (
    <section className="screen mth-detail">
      <h2 className="mth-title">{m.name}</h2>
      <p className="muted">
        {m.library}
        {m.category ? ` · ${m.category}` : ''}
        {m.version ? ` · version ${m.version}` : ''}
      </p>
      {m.comment && <p>{m.comment}</p>}
      <div className="mth-actions" role="group" aria-label="Method actions">
        <CopyMethod key={m.id} method={m} />
        {m.editable && <DeleteMethod key={`delete-${m.id}`} method={m} />}
      </div>
      <p className="muted" data-testid={METHOD_TEST_IDS.editableNote}>
        {m.editable
          ? 'A project method: its characterisation factors can be added, edited and deleted.'
          : 'A library method: read-only. Copy it to a project to edit its factors.'}
      </p>

      <h3>Steps used</h3>
      <ul className="mth-steps">
        {methodSteps(m).map((s) => (
          <li
            key={s.label}
            data-testid={METHOD_TEST_IDS.step}
            className={s.used ? 'mth-step mth-step-on' : 'mth-step'}
          >
            <span className="visually-hidden">{s.used ? 'Used: ' : 'Not used: '}</span>
            {s.label}
          </li>
        ))}
      </ul>
      {m.weightingUnit && (
        <p>
          Weighting unit: <span className="mono">{m.weightingUnit}</span>
        </p>
      )}

      <h3>Impact categories ({m.impactCategories.length})</h3>
      {m.impactCategories.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Unit</th>
              <th className="num">Factors</th>
              <th>
                <span className="visually-hidden">Show factors</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {m.impactCategories.map((c) => (
              <tr
                key={c.name}
                data-testid={METHOD_TEST_IDS.impactCategory}
                className={c.name === shown ? 'mth-ic-on' : undefined}
              >
                <td>{c.name}</td>
                <td>{c.unit}</td>
                <td className="num">{formatNumber(c.factorCount)}</td>
                <td className="mth-ic-action">
                  <button
                    type="button"
                    className="btn"
                    data-testid={METHOD_TEST_IDS.showFactors}
                    aria-pressed={c.name === shown}
                    aria-label={`Factors of ${c.name}`}
                    onClick={() => setShown(c.name === shown ? undefined : c.name)}
                  >
                    Factors
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {shown && (
        <FactorList
          key={`${m.id}:${shown}`}
          methodId={m.id}
          impactCategory={shown}
          editable={m.editable}
        />
      )}

      <h3>Damage categories ({m.damageCategories.length})</h3>
      {m.damageCategories.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <div className="mth-blocks">
          {m.damageCategories.map((d, k) => (
            <div key={d.name} className="mth-block" data-testid={METHOD_TEST_IDS.damageCategory}>
              <h4>
                {d.name} <span className="muted">({d.unit})</span>
              </h4>
              {d.factors.length === 0 ? (
                <p className="muted">No impact categories.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Impact category</th>
                      <th className="num">Damage factor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.factors.map((f, i) => {
                      const counted = m.damageCategories[countedIn(f.impactCategory) ?? k];
                      return counted === d ? (
                        <tr key={i}>
                          <td>{f.impactCategory}</td>
                          <NumberCell value={f.factor} />
                        </tr>
                      ) : (
                        <tr
                          key={i}
                          className="mth-not-counted"
                          data-testid={METHOD_TEST_IDS.notCounted}
                          title="An impact category counts only in the last damage category that lists it"
                        >
                          <td>
                            {f.impactCategory}
                            <div className="mth-not-counted-note">
                              Not counted here: counts in {counted?.name}
                            </div>
                          </td>
                          <NumberCell value={f.factor} />
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}

      <h3>Normalisation and weighting sets ({m.nwSets.length})</h3>
      {m.nwSets.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <div className="mth-blocks">
          {m.nwSets.map((s) => (
            <div key={s.name} className="mth-block" data-testid={METHOD_TEST_IDS.nwSet}>
              <h4>
                {s.name} <span className="badge">{s.level} level</span>
              </h4>
              {s.values.length === 0 ? (
                <p className="muted">No values.</p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>{s.level === 'damage' ? 'Damage category' : 'Impact category'}</th>
                      <th className="num" title="Stored as 1/N: results are multiplied by it">
                        Normalisation (1/N)
                      </th>
                      <th className="num">Weighting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.values.map((v) => (
                      <tr key={v.category}>
                        <td>{v.category}</td>
                        <NumberCell value={v.normalization} />
                        <NumberCell value={v.weighting} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** A factor with 6 significant digits; the full stored value in the tooltip. */
function NumberCell({ value }: { value: number | undefined }) {
  return value === undefined ? (
    <td className="num muted">–</td>
  ) : (
    <td className="num" title={String(value)}>
      {formatNumber(value, 6)}
    </td>
  );
}

const FACTOR_ROW_HEIGHT = 28;
const FACTOR_LIST_MAX_HEIGHT = 420;

/**
 * One impact category's characterisation factors with a text filter. In a project method
 * a factor can be added, edited and deleted, each one undo step.
 */
function FactorList({
  methodId,
  impactCategory,
  editable,
}: {
  methodId: number;
  impactCategory: string;
  editable: boolean;
}) {
  const toasts = useToasts();
  const [text, setText] = useState('');
  // The open form: a new factor, or the row being edited.
  const [form, setForm] = useState<{ row?: MethodFactorRow }>();
  const res = useInvoke(
    'method:factors',
    [{ id: methodId, impactCategory }],
    [methodId, impactCategory],
    { refreshOn: ['method'] },
  );
  const remove = (r: MethodFactorRow) => {
    invoke('method:delete-factor', { id: methodId, impactCategory, factorId: r.id })
      .then(() => toasts.info(`Deleted the factor for "${r.substance}"`))
      .catch((e: unknown) => toasts.error(e, 'Delete factor'));
  };
  const data = res.data;
  const rows = useMemo(() => (data ? filterFactors(data.rows, text) : []), [data, text]);

  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!data) return <Loading />;
  const withLocation = data.rows.some((r) => r.location !== undefined);
  const rowClass = [
    'mth-factor-row',
    withLocation && 'mth-factor-row-loc',
    editable && 'mth-factor-row-edit',
  ]
    .filter(Boolean)
    .join(' ');
  const height = Math.min(FACTOR_LIST_MAX_HEIGHT, rows.length * FACTOR_ROW_HEIGHT + 2);
  return (
    <div className="mth-factors" data-testid={METHOD_TEST_IDS.factors}>
      <h4>
        {impactCategory}: characterisation factors <span className="muted">({data.unit})</span>
      </h4>
      <div className="toolbar">
        <input
          className="input"
          type="search"
          aria-label="Filter factors"
          placeholder="Filter by substance, CAS or compartment"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {editable && (
          <button
            type="button"
            className="btn btn-small"
            data-testid={METHOD_TEST_IDS.addFactor}
            disabled={form !== undefined && form.row === undefined}
            onClick={() => setForm({})}
          >
            Add factor
          </button>
        )}
        <span className="muted">
          {rows.length === data.rows.length
            ? `${formatNumber(data.total)} factors`
            : `${formatNumber(rows.length)} of ${formatNumber(data.rows.length)} factors`}
        </span>
      </div>
      {editable && form && (
        <FactorForm
          key={form.row?.id ?? 'new'}
          methodId={methodId}
          impactCategory={impactCategory}
          {...(form.row && { row: form.row })}
          onDone={() => setForm(undefined)}
        />
      )}
      {data.truncated && (
        <p className="muted">
          Showing the first {formatNumber(data.rows.length)} of {formatNumber(data.total)} factors.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="muted">{data.rows.length === 0 ? 'No factors.' : 'No factors match.'}</p>
      ) : (
        <>
          <div className={`${rowClass} mth-factor-head`} aria-hidden="true">
            <span>Substance</span>
            <span>Compartment</span>
            <span>Sub-compartment</span>
            <span>CAS</span>
            {withLocation && <span>Location</span>}
            <span className="num">Factor</span>
            <span>Unit</span>
            {editable && <span className="visually-hidden">Actions</span>}
          </div>
          <VirtualList
            items={rows}
            rowHeight={FACTOR_ROW_HEIGHT}
            height={height}
            label={`Characterisation factors of ${impactCategory}`}
            rowKey={(r) => r.id}
            renderRow={(r) => (
              <div className={rowClass} data-testid={METHOD_TEST_IDS.factorRow}>
                <span title={r.substance}>{r.substance}</span>
                <span>{r.compartment}</span>
                <span title={r.subCompartment}>{r.subCompartment}</span>
                <span className="mono">{r.cas ?? ''}</span>
                {withLocation && <span>{r.location ?? ''}</span>}
                <span className="num" title={String(r.value)}>
                  {formatNumber(r.value, 6)}
                </span>
                <span>{r.unit}</span>
                {editable && (
                  <span className="mth-factor-actions">
                    <button
                      type="button"
                      className="btn btn-small"
                      data-testid={METHOD_TEST_IDS.editFactor}
                      aria-label={`Edit the factor for ${r.substance}, ${r.subCompartment}`}
                      onClick={() => setForm({ row: r })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      data-testid={METHOD_TEST_IDS.deleteFactor}
                      aria-label={`Delete the factor for ${r.substance}, ${r.subCompartment}`}
                      onClick={() => remove(r)}
                    >
                      Delete
                    </button>
                  </span>
                )}
              </div>
            )}
          />
        </>
      )}
    </div>
  );
}
