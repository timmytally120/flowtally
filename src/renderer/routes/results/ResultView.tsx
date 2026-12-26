import { useMemo, useState, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router';
import { parameterSetTexts } from '../../../core/model';
import type { CalcDone, CalcProgress, CalcSummary, DiagnosticDto } from '../../../shared/dto';
import { TEST_IDS } from '../../../shared/testids';
import { ChartSourceContext } from '../../charts/chart-source';
import { EmptyState } from '../../components/EmptyState';
import { useToasts } from '../../components/Toasts';
import { useAppState } from '../../lib/app-state';
import { formatNumber } from '../../lib/format';
import { invoke } from '../../lib/ipc';
import { useRepeatedMethodNames } from '../../lib/method-names';
import { useShortcut } from '../../lib/shortcuts';
import { methodLabel } from '../calculate/setup-helpers';
import { CalculateAgain } from './CalculateAgain';
import { ContributionTree } from './network/ContributionTree';
import { NetworkGraph } from './network/NetworkGraph';
import {
  availableTabs,
  calculationLine,
  calculationType,
  excludedText,
  hasPerImpactCategory,
  indicatorChoice,
  initialIndicator,
  isSideBySide,
  productText,
  type IndicatorState,
  type TabName,
} from './result-helpers';
import {
  ChecksTab,
  ContributionTab,
  ImpactTab,
  INITIAL_INVENTORY_VIEW,
  inventoryIndicatorOf,
  InventoryTab,
  ScoreTab,
  type InventoryViewState,
} from './ResultTabs';
import './results.css';

const TAB_LABELS: Record<TabName, string> = {
  inventory: 'Inventory',
  characterization: 'Characterisation',
  damage: 'Damage',
  normalization: 'Normalisation',
  weighting: 'Weighting',
  score: 'Single score',
  contribution: 'Process contribution',
  tree: 'Tree',
  network: 'Network',
  checks: 'Checks',
};

export function ResultView() {
  const { calcId = '' } = useParams();
  const app = useAppState();
  const run = app.calc(calcId);

  if (!run) {
    return (
      <section className="screen" data-testid={TEST_IDS.resultView}>
        <h1 data-testid={TEST_IDS.routeTitle}>Result</h1>
        <EmptyState
          title="This calculation is no longer available"
          action={
            <Link className="btn" to="/results">
              Back to Results
            </Link>
          }
        >
          Results are kept for this session only, and are cleared when another database is opened.
        </EmptyState>
      </section>
    );
  }
  if (run.dropped) {
    return (
      <section className="screen" data-testid={TEST_IDS.resultView}>
        <h1 data-testid={TEST_IDS.routeTitle}>{run.name || 'Result'}</h1>
        <EmptyState
          title="This result is no longer kept"
          action={
            <span className="res-actions">
              {run.request && <CalculateAgain request={run.request} primary />}
              <Link className="btn" to="/results">
                Back to Results
              </Link>
            </span>
          }
        >
          Only the newest five results are kept, fewer with many parameter sets. Calculating again
          uses the data as it is saved now, so the numbers differ if something has changed since.
        </EmptyState>
      </section>
    );
  }
  if (!run.done) return <Running calcId={calcId} name={run.name} stage={run.progress} />;
  return <Finished done={run.done} name={run.name} />;
}

// ---- running -----------------------------------------------------------------------------------

function Running({
  calcId,
  name,
  stage,
}: {
  calcId: string;
  name: string;
  stage: Pick<CalcProgress, 'stage' | 'fraction' | 'set'> | undefined;
}) {
  const app = useAppState();
  const toasts = useToasts();
  const [cancelling, setCancelling] = useState(false);
  const cancel = () => {
    if (cancelling) return;
    setCancelling(true);
    app.cancelCalc(calcId).catch((e: unknown) => {
      setCancelling(false);
      toasts.error(e, 'Cancel');
    });
  };
  useShortcut('Escape', cancel);
  return (
    <section className="screen" data-testid={TEST_IDS.resultView}>
      <h1 data-testid={TEST_IDS.routeTitle}>Calculating {name}</h1>
      <progress
        className="progress"
        data-testid={TEST_IDS.calcProgress}
        max={1}
        value={stage?.fraction ?? 0}
      />
      <p className="muted" role="status">
        {cancelling
          ? 'Cancelling…'
          : `Stage: ${stage?.stage ?? 'queued'}${stage?.set ? ` (set ${stage.set.number} of ${stage.set.of})` : ''}`}
      </p>
      <button
        type="button"
        className="btn"
        data-testid={TEST_IDS.cancelCalc}
        disabled={cancelling}
        onClick={cancel}
      >
        Cancel
      </button>
    </section>
  );
}

// ---- finished ----------------------------------------------------------------------------------

function Finished({ done, name }: { done: CalcDone; name: string }) {
  if (done.status === 'cancelled') {
    return (
      <section className="screen" data-testid={TEST_IDS.resultView}>
        <h1 data-testid={TEST_IDS.routeTitle}>Result</h1>
        <EmptyState
          title={`Calculation of ${name || 'the setup'} was cancelled`}
          action={
            <Link className="btn" to="/calculations">
              Back to Calculations
            </Link>
          }
        />
      </section>
    );
  }
  if (done.status === 'error' || !done.summary) {
    return (
      <section className="screen" data-testid={TEST_IDS.resultView}>
        <h1 data-testid={TEST_IDS.routeTitle}>Result</h1>
        <div className="banner banner-error" role="alert">
          {done.error?.message ?? 'The calculation failed.'}
        </div>
        <DiagnosticsList diagnostics={done.error?.diagnostics ?? []} counts={undefined} open />
        <Link className="btn" to="/calculations">
          Back to Calculations
        </Link>
      </section>
    );
  }
  return <Summary summary={done.summary} />;
}

function Summary({ summary }: { summary: CalcSummary }) {
  const tabs = availableTabs(summary);
  const [chosen, setChosen] = useState<TabName>();
  const tab = chosen && tabs.includes(chosen) ? chosen : tabs[0];
  const [column, setColumn] = useState(0);
  // View state that Export follows: the Inventory tab's view, the indicator of Process contribution
  // (Tree and Network show the same one) and the per-impact-category switch.
  const [inventoryView, setInventoryView] = useState<InventoryViewState>(INITIAL_INVENTORY_VIEW);
  const steps = summary.indicatorSteps;
  const [indicatorState, setIndicatorState] = useState(() => initialIndicator(steps));
  const indicator =
    indicatorChoice(steps, indicatorState) ?? indicatorChoice(steps, initialIndicator(steps));
  const onIndicator = (change: Partial<IndicatorState>) =>
    setIndicatorState((s) => ({ ...s, ...change }));
  const shared = { summary, indicator, onIndicator };
  const [perImpactCategory, setPerImpactCategory] = useState(false);
  const split = { perImpactCategory, onPerImpactCategory: setPerImpactCategory };
  const toasts = useToasts();
  const method = useMethodText(summary);
  const chartSource = useMemo(
    () => ({ name: summary.setupName, details: calculationLine(summary, method) }),
    [summary, method],
  );

  const exportAs = async (format: 'xlsx' | 'csv') => {
    try {
      const inventoryIndicator = inventoryIndicatorOf(summary, inventoryView);
      const r = await invoke('results:export', {
        calcId: summary.calcId,
        tables: summary.tables,
        format,
        ...(indicator && { indicator }),
        ...(perImpactCategory && hasPerImpactCategory(summary) && { perImpactCategory: true }),
        ...(inventoryView.perSub !== undefined && { perSubCompartment: inventoryView.perSub }),
        ...(inventoryIndicator && { inventoryIndicator }),
      });
      if (r.path) toasts.info(`Exported to ${r.path}`);
    } catch (e) {
      toasts.error(e, 'Export');
    }
  };

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = tab ? tabs.indexOf(tab) : 0;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (!next) return;
    setChosen(next);
    e.preventDefault();
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-testid="${TEST_IDS.resultTab(next)}"]`)?.focus(),
    );
  };

  return (
    <section className="screen res-view" data-testid={TEST_IDS.resultView}>
      <div className="toolbar">
        <h1 data-testid={TEST_IDS.routeTitle}>{summary.setupName}</h1>
        {!isSideBySide(summary) && <SingleScore summary={summary} />}
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.exportXlsx}
          onClick={() => void exportAs('xlsx')}
        >
          Export XLSX
        </button>
        <button
          type="button"
          className="btn"
          data-testid={TEST_IDS.exportCsv}
          onClick={() => void exportAs('csv')}
        >
          Export CSV
        </button>
      </div>

      <div className="res-meta">
        <Header summary={summary} method={method} />
        <Diagnostics summary={summary} />
      </div>
      {isSideBySide(summary) && <SingleScore summary={summary} />}

      <div className="tabs" role="tablist" onKeyDown={onTabKey}>
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            className="tab"
            data-testid={TEST_IDS.resultTab(t)}
            aria-selected={t === tab}
            tabIndex={t === tab ? 0 : -1}
            onClick={() => setChosen(t)}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      {(tab === 'tree' || tab === 'network') && summary.columns.length > 1 && (
        <div className="toolbar">
          <label className="res-inline">
            Result column
            <select
              className="select"
              value={column}
              onChange={(e) => setColumn(Number(e.target.value))}
            >
              {summary.columns.map((c, i) => (
                <option key={i} value={i}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <ChartSourceContext.Provider value={chartSource}>
        <div role="tabpanel">
          {tab === 'inventory' && (
            <InventoryTab summary={summary} view={inventoryView} onView={setInventoryView} />
          )}
          {(tab === 'characterization' ||
            tab === 'damage' ||
            tab === 'normalization' ||
            tab === 'weighting') && <ImpactTab summary={summary} name={tab} key={tab} {...split} />}
          {tab === 'score' && <ScoreTab summary={summary} {...split} />}
          {tab === 'contribution' && <ContributionTab {...shared} />}
          {tab === 'tree' && <ContributionTree {...shared} column={column} />}
          {tab === 'network' && <NetworkGraph {...shared} column={column} />}
          {tab === 'checks' && <ChecksTab summary={summary} />}
          {!tab && <EmptyState title="Nothing to show for this calculation" />}
        </div>
      </ChartSourceContext.Provider>
    </section>
  );
}

/** The method and its NW set, with the method's library when another one has the same name. */
function useMethodText(summary: CalcSummary): string {
  const repeated = useRepeatedMethodNames();
  if (!summary.method) return 'No method';
  const label = methodLabel({ method: summary.method, library: summary.methodLibrary }, repeated);
  return summary.nwSet ? `${label} / ${summary.nwSet}` : label;
}

/** One line (what was calculated · method · size · duration); the full details open below it. */
function Header({ summary, method }: { summary: CalcSummary; method: string }) {
  const size = `${summary.activities.toLocaleString('en')} activities, ${summary.flows.toLocaleString('en')} flows`;
  const duration = `${(summary.durationMs / 1000).toFixed(2)} s`;
  const rows: [string, string][] = [
    [
      summary.products.length > 1 ? 'Products' : 'Product',
      summary.products.map((p) => `${productText(p)} (${p.project})`).join(', '),
    ],
    ['Type', calculationType(summary.calculation)],
    ...(summary.parameterSets?.sets.map((s, i): [string, string] => [
      `Parameter set “${s.name}”`,
      parameterSetTexts(summary.parameterSets!, i).join('; '),
    ]) ?? []),
    ['Method', method],
    ['Excluded', excludedText(summary).join(', ') || 'Nothing'],
    ['Libraries', summary.libraries.join(', ') || 'None'],
    [
      'Flow mapping',
      { off: 'Off', accepted: 'Accepted rules', proposed: 'Accepted and proposed' }[
        summary.mapping
      ],
    ],
    ['Size', size],
    ['Duration', duration],
  ];
  return (
    <details className="res-details" data-testid={TEST_IDS.resultDetails}>
      <summary title="Show the calculation details">
        {[calculationLine(summary, method), size, duration].join(' · ')}
      </summary>
      <dl className="res-header">
        {rows.map(([k, v]) => (
          <div key={k} className="res-header-item">
            <dt className="field-label">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function SingleScore({ summary }: { summary: CalcSummary }) {
  const s = summary.singleScore;
  if (!s) return null;
  if (!isSideBySide(summary)) {
    return (
      <span className="res-score-inline">
        <span className="field-label">Single score</span>
        <span className="res-score-value" data-testid={TEST_IDS.singleScore}>
          {formatNumber(s.values[0] ?? 0, 4) + ' ' + s.unit}
        </span>
      </span>
    );
  }
  return (
    <div className="res-score">
      <span className="field-label">Single score</span>
      <ul className="res-score-list" data-testid={TEST_IDS.singleScore}>
        {s.values.map((v, i) => (
          <li key={i}>
            <span className="res-score-name">
              {summary.products[i] && !summary.parameterSets
                ? productText(summary.products[i])
                : summary.columns[i]}
            </span>
            <span className="res-score-value">{formatNumber(v, 4) + ' ' + s.unit}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Diagnostics({ summary }: { summary: CalcSummary }) {
  return (
    <DiagnosticsList
      diagnostics={summary.diagnostics}
      counts={summary.diagnosticCounts}
      testId={TEST_IDS.calcDiagnostics}
    />
  );
}

function DiagnosticsList({
  diagnostics,
  counts,
  testId = TEST_IDS.calcDiagnostics,
  open = false,
}: {
  diagnostics: DiagnosticDto[];
  counts: Record<string, number> | undefined;
  testId?: string;
  /** Shown open at first: a failed calculation's reasons. */
  open?: boolean;
}) {
  const entries = Object.entries(counts ?? countByCode(diagnostics));
  const total = entries.reduce((n, [, c]) => n + c, 0);
  return (
    <details className="res-diag" data-testid={testId} open={open && total > 0}>
      <summary>
        {total === 0 ? 'No diagnostics' : `Diagnostics (${total})`}
        {entries.slice(0, 6).map(([code, n]) => (
          <span key={code} className="badge res-diag-badge">
            {code} {n}
          </span>
        ))}
      </summary>
      {diagnostics.length > 0 && (
        <ul className="res-diag-list">
          {diagnostics.map((d, i) => (
            <li key={i} className={`res-diag-${d.severity}`}>
              <span className="mono">{d.code}</span> {d.message}
              {d.item && <span className="muted"> ({d.item})</span>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function countByCode(list: DiagnosticDto[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of list) out[d.code] = (out[d.code] ?? 0) + 1;
  return out;
}
