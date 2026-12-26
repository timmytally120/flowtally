import { useMemo, useState } from 'react';
import type {
  CalcSummary,
  IndicatorChoiceDto,
  InventoryIndicatorDto,
  ResultTableName,
} from '../../../shared/dto';
import { REMAINING_SUBSTANCES, SUBSTANCE_TOTAL } from '../../../core/engine/results';
import { TEST_IDS } from '../../../shared/testids';
import { ImpactBarChart } from '../../charts/ImpactBarChart';
import { StackedBarChart } from '../../charts/StackedBarChart';
import { EmptyState, Loading, LoadError } from '../../components/EmptyState';
import { useInvoke } from '../../lib/hooks';
import { IndicatorPicker, STEP_LABELS } from './IndicatorPicker';
import { ResultGrid } from './ResultGrid';
import { ImpactStackChart } from '../../charts/ImpactStackChart';
import { formatNumber } from '../../lib/format';
import { parseCutoff, useDebounced } from './network/Controls';
import {
  analyzeStacks,
  contributionBars,
  contributionNote,
  contributionView,
  distinctKeys,
  filterRows,
  hasPerImpactCategory,
  indicatorChoice,
  isSideBySide,
  scoreSegments,
  tableToBars,
  withUnit,
  type IndicatorState,
} from './result-helpers';

type ImpactTable = Extract<
  ResultTableName,
  'characterization' | 'damage' | 'normalization' | 'weighting'
>;

const TITLES: Record<ImpactTable, string> = {
  characterization: 'Characterisation',
  damage: 'Damage assessment',
  normalization: 'Normalisation',
  weighting: 'Weighting',
};

/** The Inventory tab's view, kept by the result view so Export writes the one shown. */
export interface InventoryViewState extends IndicatorState {
  perSub?: boolean;
  cutoffText: string;
  column: number;
}

export const INITIAL_INVENTORY_VIEW: InventoryViewState = { step: '', cutoffText: '1', column: 0 };

/**
 * The view's indicator request (cut-off and column included) as Export sends it, or undefined for
 * Amount.
 */
export function inventoryIndicatorOf(
  summary: Pick<CalcSummary, 'indicatorSteps' | 'columns'>,
  v: InventoryViewState,
  cutoff = parseCutoff(v.cutoffText) ?? 0.01,
): InventoryIndicatorDto | undefined {
  const choice = indicatorChoice(summary.indicatorSteps, v);
  if (!choice) return undefined;
  return {
    ...choice,
    cutoff,
    column: Math.min(v.column, Math.max(0, summary.columns.length - 1)),
  };
}

/**
 * Inventory: the amounts (Indicator "Amount"), or, with a method, the inventory
 * characterised for one indicator: which substances make up an impact. Indicator views
 * pin the Total and the substances below the cut-off (summed as "Remaining substances"), order the
 * rest largest first and give each row's share.
 */
export function InventoryTab({
  summary,
  view: v,
  onView,
}: {
  summary: CalcSummary;
  view: InventoryViewState;
  onView: (v: InventoryViewState) => void;
}) {
  const [text, setText] = useState('');
  const [compartment, setCompartment] = useState('');
  const [readable, setReadable] = useState(false);
  const cutoffParsed = parseCutoff(v.cutoffText);
  const cutoff = useDebounced(cutoffParsed ?? 0.01);
  const indicator = inventoryIndicatorOf(summary, v, 0);
  const amount = !indicator;
  const units = useInvoke('units:list', [], [], { skip: !readable || !amount });
  const res = useInvoke(
    'results:table',
    [
      {
        calcId: summary.calcId,
        table: 'inventory',
        ...(v.perSub !== undefined && { perSubCompartment: v.perSub }),
        ...(indicator && {
          inventoryIndicator: {
            step: indicator.step,
            ...(indicator.category !== undefined && { category: indicator.category }),
          },
        }),
      },
    ],
    [summary.calcId, v.perSub, indicator?.step, indicator?.category],
  );
  const table = res.data;
  const col = table ? Math.min(v.column, table.valueColumns.length - 1) : 0;
  const cview = useMemo(
    () =>
      table && !amount
        ? contributionView(table, {
            column: col,
            cutoff,
            text: '',
            totalKey: SUBSTANCE_TOTAL,
            remainingKey: REMAINING_SUBSTANCES,
          })
        : undefined,
    [table, amount, col, cutoff],
  );
  const body = cview ? cview.rows : table?.rows;
  const rows = useMemo(
    () => (body ? filterRows(body, { text, compartment, compartmentIndex: 1 }) : []),
    [body, text, compartment],
  );
  const compartments = useMemo(
    () => (body ? distinctKeys(body, 1).filter((c) => c !== '') : []),
    [body],
  );
  const set = (patch: Partial<InventoryViewState>) => onView({ ...v, ...patch });

  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!table) return <Loading />;
  const isSub = v.perSub ?? table.keyColumns.length > 2;
  const colName = table.valueColumns[col] ?? 'Total';
  const unit = cview?.pinned?.unit ?? '';
  const count = body?.length ?? 0;
  return (
    <div className="res-tab">
      <div className="toolbar">
        {summary.indicatorSteps.length > 0 && (
          <IndicatorPicker
            steps={summary.indicatorSteps}
            value={indicator}
            onChange={set}
            testIds={{ step: TEST_IDS.inventoryIndicator, category: TEST_IDS.inventoryCategory }}
            amount
          />
        )}
        {!amount && table.valueColumns.length > 1 && (
          <label className="res-inline">
            Column
            <select
              className="select res-column-select"
              data-testid={TEST_IDS.inventoryColumn}
              value={col}
              onChange={(e) => set({ column: Number(e.target.value) })}
            >
              {table.valueColumns.map((c, i) => (
                <option key={`${i}-${c}`} value={i}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        {!amount && (
          <label className="res-inline">
            Cut-off %
            <input
              className={`input input-number res-cutoff${cutoffParsed === undefined ? ' input-invalid' : ''}`}
              data-testid={TEST_IDS.inventoryCutoff}
              inputMode="decimal"
              value={v.cutoffText}
              aria-invalid={cutoffParsed === undefined}
              onChange={(e) => set({ cutoffText: e.target.value })}
            />
          </label>
        )}
        <input
          className="input"
          type="search"
          aria-label="Filter substances"
          placeholder="Filter substances"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select
          className="select"
          aria-label="Compartment"
          data-testid={TEST_IDS.compartmentFilter}
          value={compartment}
          onChange={(e) => setCompartment(e.target.value)}
        >
          <option value="">All compartments</option>
          {compartments.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <label className="res-inline">
          <input
            type="checkbox"
            className="checkbox"
            checked={isSub}
            onChange={(e) => set({ perSub: e.target.checked })}
          />
          Per sub-compartment
        </label>
        {amount && (
          <select
            className="select"
            aria-label="Units"
            value={readable ? 'readable' : 'reference'}
            onChange={(e) => setReadable(e.target.value === 'readable')}
          >
            <option value="reference">Reference units</option>
            <option value="readable">Readable units</option>
          </select>
        )}
        <span className="muted res-count">
          {rows.length === count ? `${rows.length} rows` : `${rows.length} of ${count} rows`}
        </span>
      </div>
      {cview && (
        <p className="muted res-note" data-testid={TEST_IDS.inventoryHidden}>
          {cview.total === 0
            ? `The Total of ${colName} is 0, so no shares or cut-off apply.`
            : cview.hidden === 0
              ? `Every substance is shown, each characterised with its own sub-compartment's factor. Largest first by |${colName}|; click a header to sort.`
              : `${cview.hidden.toLocaleString('en')} ${cview.hidden === 1 ? 'substance is' : 'substances are'} below the cut-off, summed as Remaining substances (${withUnit(formatNumber(cview.hiddenSum, 3), unit)}, ${formatNumber((cview.hiddenSum / Math.abs(cview.total)) * 100, 3)} % of ${colName}). Largest first by |${colName}|; click a header to sort.`}
        </p>
      )}
      {rows.length === 0 && !cview?.pinned ? (
        <EmptyState title="No rows match the filter" />
      ) : cview ? (
        <ResultGrid table={cview.table} rows={rows} pinned={cview.pinnedRows} />
      ) : (
        <ResultGrid table={table} rows={rows} readableUnits={readable ? units.data : undefined} />
      )}
    </div>
  );
}

/**
 * Checks: the substances without a characterisation factor (with a method), and the materials
 * without a waste type (when there are any).
 */
export function ChecksTab({ summary }: { summary: CalcSummary }) {
  return (
    <div className="res-tab" data-testid={TEST_IDS.checksTab}>
      {summary.tables.includes('wasteTypes') && <UntypedMaterials calcId={summary.calcId} />}
      {summary.tables.includes('checks') && <MissingFactors summary={summary} />}
    </div>
  );
}

/** Materials in the result's assemblies without a waste type. */
function UntypedMaterials({ calcId }: { calcId: string }) {
  const res = useInvoke('results:table', [{ calcId, table: 'wasteTypes' }], [calcId]);
  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!res.data) return <Loading />;
  const { keyColumns, rows } = res.data;
  return (
    <section data-testid={TEST_IDS.untypedMaterials}>
      <h3>Materials without waste type ({rows.length.toLocaleString('en')})</h3>
      <p className="muted res-note">
        A waste scenario can't treat these by waste type, only by their own name, as "All waste
        types" or with the remaining waste. The waste type is set in the material's process.
      </p>
      <div className="res-list">
        <table className="table">
          <thead>
            <tr>
              {keyColumns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key.join('\t')}>
                {r.key.map((k, i) => (
                  <td key={keyColumns[i]}>{k}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Substances in this result that the method has no characterisation factor for, with their amounts,
 * largest first. They are in the inventory but count in no impact category.
 */
function MissingFactors({ summary }: { summary: CalcSummary }) {
  const [text, setText] = useState('');
  const [compartment, setCompartment] = useState('');
  const res = useInvoke(
    'results:table',
    [{ calcId: summary.calcId, table: 'checks' }],
    [summary.calcId],
  );
  const table = res.data;
  const rows = useMemo(
    () => (table ? filterRows(table.rows, { text, compartment, compartmentIndex: 1 }) : []),
    [table, text, compartment],
  );
  const compartments = useMemo(() => (table ? distinctKeys(table.rows, 1) : []), [table]);

  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!table) return <Loading />;
  if (table.rows.length === 0) {
    return <EmptyState title="Every substance in this result has a characterisation factor" />;
  }
  const n = table.rows.length;
  return (
    <>
      <h3>Substances without a characterisation factor</h3>
      <p className="muted res-note">
        {n === 1 ? '1 substance' : `${n.toLocaleString('en')} substances`} in this result{' '}
        {n === 1 ? 'has' : 'have'} no characterisation factor in {summary.method}, so{' '}
        {n === 1 ? 'it counts' : 'they count'} in no impact category. Amounts are in reference
        units.
      </p>
      <div className="toolbar">
        <input
          className="input"
          type="search"
          aria-label="Filter substances"
          placeholder="Filter substances"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select
          className="select"
          aria-label="Compartment"
          value={compartment}
          onChange={(e) => setCompartment(e.target.value)}
        >
          <option value="">All compartments</option>
          {compartments.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <span className="muted res-count">
          {rows.length === n ? `${n} rows` : `${rows.length} of ${n} rows`}
        </span>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No rows match the filter" />
      ) : (
        <ResultGrid table={table} rows={rows} />
      )}
    </>
  );
}

/** The view's "Per impact category" switch, shared by the tabs it applies to. */
export interface PerImpactCategoryProps {
  perImpactCategory: boolean;
  onPerImpactCategory: (on: boolean) => void;
}

function PerImpactCategorySwitch({
  perImpactCategory,
  onPerImpactCategory,
}: PerImpactCategoryProps) {
  return (
    <label className="res-inline">
      <input
        type="checkbox"
        className="checkbox"
        data-testid={TEST_IDS.perImpactCategory}
        checked={perImpactCategory}
        onChange={(e) => onPerImpactCategory(e.target.checked)}
      />
      Per impact category
    </label>
  );
}

export function ImpactTab({
  summary,
  name,
  ...switchProps
}: { summary: CalcSummary; name: ImpactTable } & PerImpactCategoryProps) {
  const canSplit = name !== 'characterization' && hasPerImpactCategory(summary);
  const perCategory = canSplit && switchProps.perImpactCategory;
  const res = useInvoke(
    'results:table',
    [{ calcId: summary.calcId, table: name, ...(perCategory && { perImpactCategory: true }) }],
    [summary.calcId, name, perCategory],
  );
  const table = res.data;
  const analyze = !isSideBySide(summary);
  const absolute = name === 'normalization' || name === 'weighting';
  // Analyze stacks the columns that make up the Total; products or sets are grouped.
  const stacks = useMemo(
    () => (table && analyze ? analyzeStacks(table) : undefined),
    [table, analyze],
  );
  const bars = useMemo(
    () => (table && !analyze ? tableToBars(table) : undefined),
    [table, analyze],
  );
  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!table) return <Loading />;
  return (
    <div className="res-tab">
      {canSplit && (
        <div className="toolbar">
          <PerImpactCategorySwitch {...switchProps} />
        </div>
      )}
      {stacks && (
        <ImpactStackChart
          id={name}
          title={TITLES[name]}
          categories={stacks.categories}
          units={name === 'normalization' ? [] : stacks.units}
          totals={stacks.totals}
          segments={
            stacks.segments.length > 0
              ? stacks.segments
              : [{ name: table.valueColumns[0] ?? 'Total', values: stacks.totals }]
          }
          mode={absolute ? 'absolute' : 'share'}
        />
      )}
      {bars && (
        <ImpactBarChart
          id={name}
          title={TITLES[name]}
          categories={bars.categories}
          units={name === 'normalization' ? [] : bars.units}
          series={bars.series}
          mode={absolute ? 'absolute' : 'relative'}
        />
      )}
      <div className="res-table-box res-table-short">
        <ResultGrid table={table} rows={table.rows} />
      </div>
    </div>
  );
}

export function ScoreTab({
  summary,
  ...switchProps
}: { summary: CalcSummary } & PerImpactCategoryProps) {
  const canSplit = hasPerImpactCategory(summary);
  const perCategory = canSplit && switchProps.perImpactCategory;
  const res = useInvoke(
    'results:table',
    [
      {
        calcId: summary.calcId,
        table: 'weighting',
        ...(perCategory && { perImpactCategory: true }),
      },
    ],
    [summary.calcId, perCategory],
  );
  if (res.error) return <LoadError message={res.error} onRetry={res.reload} />;
  if (!res.data) return <Loading />;
  const table = res.data;
  const unit = summary.singleScore?.unit ?? table.rows[0]?.unit ?? '';
  return (
    <div className="res-tab">
      {canSplit && (
        <div className="toolbar">
          <PerImpactCategorySwitch {...switchProps} />
        </div>
      )}
      <StackedBarChart
        id="score"
        title="Single score"
        columns={[...table.valueColumns]}
        segments={scoreSegments(table)}
        unit={unit}
      />
    </div>
  );
}

/**
 * Which processes make up an impact, at any step. The indicator lives in the result view:
 * Tree and Network share it, and Export writes the one shown.
 */
export function ContributionTab({
  summary,
  indicator,
  onIndicator,
}: {
  summary: CalcSummary;
  indicator: IndicatorChoiceDto | undefined;
  onIndicator: (change: Partial<IndicatorState>) => void;
}) {
  const [text, setText] = useState('');
  const [column, setColumn] = useState(0);
  const [cutoffText, setCutoffText] = useState('1');
  const [showChart, setShowChart] = useState(false);
  const cutoffParsed = parseCutoff(cutoffText);
  const cutoff = useDebounced(cutoffParsed ?? 0.01);
  const res = useInvoke(
    'results:table',
    [{ calcId: summary.calcId, table: 'contribution', ...(indicator && { indicator }) }],
    [summary.calcId, indicator?.step, indicator?.category],
  );
  const table = res.data;
  const view = useMemo(
    () => (table ? contributionView(table, { column, cutoff, text }) : undefined),
    [table, column, cutoff, text],
  );
  const col = table ? Math.min(column, table.valueColumns.length - 1) : 0;
  const colName = table?.valueColumns[col] ?? 'Total';
  const unit = view?.pinned?.unit ?? '';
  const name = [indicator && STEP_LABELS[indicator.step], indicator?.category]
    .filter(Boolean)
    .join(': ');
  return (
    <div className="res-tab">
      <div className="toolbar">
        <IndicatorPicker
          steps={summary.indicatorSteps}
          value={indicator}
          onChange={onIndicator}
          testIds={{ step: TEST_IDS.indicatorSelect, category: TEST_IDS.indicatorCategory }}
        />
        {table && table.valueColumns.length > 1 && (
          <label className="res-inline">
            Column
            <select
              className="select res-column-select"
              data-testid={TEST_IDS.contributionColumn}
              value={col}
              onChange={(e) => setColumn(Number(e.target.value))}
            >
              {table.valueColumns.map((c, i) => (
                <option key={`${i}-${c}`} value={i}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="res-inline">
          Cut-off %
          <input
            className={`input input-number res-cutoff${cutoffParsed === undefined ? ' input-invalid' : ''}`}
            data-testid={TEST_IDS.contributionCutoff}
            inputMode="decimal"
            value={cutoffText}
            aria-invalid={cutoffParsed === undefined}
            onChange={(e) => setCutoffText(e.target.value)}
          />
        </label>
        <input
          className="input"
          type="search"
          aria-label="Filter processes"
          placeholder="Filter processes"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <label className="res-inline">
          <input
            type="checkbox"
            className="checkbox"
            data-testid={TEST_IDS.contributionShowChart}
            checked={showChart}
            onChange={(e) => setShowChart(e.target.checked)}
          />
          Show chart
        </label>
        {view && <span className="muted res-count">{view.rows.length} processes</span>}
      </div>
      {view && (
        <p className="muted res-note" data-testid={TEST_IDS.contributionHidden}>
          {view.total === 0
            ? `The Total of ${colName} is 0, so no shares or cut-off apply.`
            : view.hidden === 0
              ? `Every process is shown. Largest first by |${colName}|; click a header to sort.`
              : `${view.hidden.toLocaleString('en')} ${view.hidden === 1 ? 'process is' : 'processes are'} below the cut-off (together ${withUnit(formatNumber(view.hiddenSum, 3), unit)}, ${formatNumber((view.hiddenSum / Math.abs(view.total)) * 100, 3)} % of ${colName}). Largest first by |${colName}|; click a header to sort.`}
        </p>
      )}
      {res.error && <LoadError message={res.error} onRetry={res.reload} />}
      {!table && !res.error && <Loading />}
      {view &&
        !res.error &&
        (showChart ? (
          <ContributionChart
            bars={contributionBars(view, col)}
            title={`Process contribution, ${name}${unit ? ` (${unit})` : ''}, ${colName}`}
            column={colName}
            note={contributionNote({ cutoff, text, shown: view.rows.length })}
            busy={res.loading}
          />
        ) : view.rows.length === 0 && !view.pinned ? (
          <EmptyState title="No processes to show" />
        ) : (
          <ResultGrid table={view.table} rows={view.rows} pinned={view.pinnedRows} />
        ))}
    </div>
  );
}

/** The contribution chart: one bar per process, largest first, then "Remaining processes". */
function ContributionChart({
  bars,
  title,
  column,
  note,
  busy,
}: {
  bars: { name: string; value: number }[];
  title: string;
  column: string;
  /** The view's cut-off and filter, for the chart's picture. */
  note: string;
  busy: boolean;
}) {
  if (bars.length === 0) return <EmptyState title="No processes to show" />;
  return (
    <ImpactBarChart
      id="contribution"
      title={title}
      categories={bars.map((b) => b.name)}
      units={[]}
      series={[{ name: column, values: bars.map((b) => b.value) }]}
      mode="absolute"
      fileLabel="Process contribution"
      pictureNote={note}
      busy={busy}
    />
  );
}
