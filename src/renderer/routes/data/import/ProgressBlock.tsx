import { TEST_IDS } from '../../../../shared/testids';

/** A progress bar (determinate when the importer reports a fraction) with a label. */
export function ProgressBlock({ fraction, label }: { fraction?: number; label: string }) {
  const known = fraction !== undefined;
  const pct = known ? Math.round(Math.min(1, Math.max(0, fraction)) * 100) : undefined;
  return (
    <div className="imp-progress">
      <progress
        className="progress"
        data-testid={TEST_IDS.importProgress}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        max={known ? 1 : undefined}
        value={known ? Math.min(1, Math.max(0, fraction)) : undefined}
      />
      <span className="muted">{pct !== undefined ? `${label} ${pct}%` : label}</span>
    </div>
  );
}
