import type { CalcSummary, IndicatorChoiceDto, IndicatorStepName } from '../../../shared/dto';
import type { IndicatorState } from './result-helpers';

/** The Indicator list's labels, in the app's spelling (exports keep the steps' own names). */
export const STEP_LABELS: Record<IndicatorStepName, string> = {
  Characterization: 'Characterisation',
  'Damage assessment': 'Damage assessment',
  Normalization: 'Normalisation',
  Weighting: 'Weighting',
  'Single score': 'Single score',
};

/**
 * The Indicator list and, for a step that has them, its Category list. Used by the Inventory tab
 * (with Amount, the plain inventory) and by Process contribution, Tree and Network.
 */
export function IndicatorPicker({
  steps,
  value,
  onChange,
  testIds,
  amount = false,
  stacked = false,
}: {
  steps: CalcSummary['indicatorSteps'];
  /** Undefined is Amount. */
  value: IndicatorChoiceDto | undefined;
  /** Only what changed: a new step keeps the category, for the steps that have it. */
  onChange: (change: Pick<IndicatorState, 'step'> | { category: string }) => void;
  testIds: { step: string; category: string };
  amount?: boolean;
  /** Labels above the lists (Tree and Network) instead of beside them. */
  stacked?: boolean;
}) {
  const label = (text: string) => (stacked ? <span className="field-label">{text}</span> : text);
  const className = stacked ? 'net-control' : 'res-inline';
  const categories = steps.find((s) => s.step === value?.step)?.categories ?? [];
  return (
    <>
      <label className={className}>
        {label('Indicator')}
        <select
          className="select"
          data-testid={testIds.step}
          value={value?.step ?? ''}
          onChange={(e) => onChange({ step: e.target.value as IndicatorState['step'] })}
        >
          {amount && <option value="">Amount</option>}
          {steps.map((s) => (
            <option key={s.step} value={s.step}>
              {STEP_LABELS[s.step]}
            </option>
          ))}
        </select>
      </label>
      {categories.length > 0 && (
        <label className={className}>
          {label('Category')}
          <select
            className="select"
            data-testid={testIds.category}
            value={value?.category ?? ''}
            onChange={(e) => onChange({ category: e.target.value })}
          >
            {categories.map((c) => (
              <option key={c.name} value={c.name}>
                {c.unit ? `${c.name} (${c.unit})` : c.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
