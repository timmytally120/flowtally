import { useEffect, useState } from 'react';
import type { CalcSummary, IndicatorChoiceDto } from '../../../../shared/dto';
import { TEST_IDS } from '../../../../shared/testids';
import { IndicatorPicker } from '../IndicatorPicker';
import type { IndicatorState } from '../result-helpers';
import '../../../charts/charts.css';
import './network.css';

/** A value that follows `value` after it has been stable for `ms`. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Parses a percent text into a fraction 0-1; undefined when it is not a valid percentage. */
export function parseCutoff(text: string): number | undefined {
  const n = Number(text.replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(n) || n < 0 || n > 100) return undefined;
  return n / 100;
}

export interface ControlsProps {
  steps: CalcSummary['indicatorSteps'];
  indicator: IndicatorChoiceDto | undefined;
  onIndicator: (change: Partial<IndicatorState>) => void;
  cutoffText: string;
  onCutoffText(t: string): void;
  children?: React.ReactNode;
}

export function Controls(p: ControlsProps) {
  const invalid = parseCutoff(p.cutoffText) === undefined;
  return (
    <div className="net-controls">
      <IndicatorPicker
        steps={p.steps}
        value={p.indicator}
        onChange={p.onIndicator}
        testIds={{ step: TEST_IDS.indicatorSelect, category: TEST_IDS.indicatorCategory }}
        stacked
      />
      <label className="net-control">
        <span className="field-label">Cut-off %</span>
        <input
          className={`input input-number${invalid ? ' input-invalid' : ''}`}
          data-testid={TEST_IDS.cutoff}
          inputMode="decimal"
          value={p.cutoffText}
          aria-invalid={invalid}
          onChange={(e) => p.onCutoffText(e.target.value)}
        />
      </label>
      {p.children}
    </div>
  );
}
