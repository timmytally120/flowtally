import { memo } from 'react';
import type { Parameter, ParameterScope } from '../../../core/model';
import type { RowErrors } from './errors';
import { AddButton, Section } from './fields';
import { ParameterRow, type RowCtx } from './rows';
import { PE_IDS } from './testids';
import { blankCalculatedParameter, blankInputParameter } from './sections';

export function HeadRow({ className, labels }: { className: string; labels: string[] }) {
  return (
    <div className={`pe-row pe-head ${className}`} aria-hidden="true">
      {labels.map((l, i) => (
        <span key={`${l}${i}`}>{l}</span>
      ))}
    </div>
  );
}

export function UncertaintyToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="checkbox pe-unc-toggle">
      <input
        type="checkbox"
        checked={checked}
        data-testid={PE_IDS.uncertaintyToggle}
        onChange={onChange}
      />
      Uncertainty
    </label>
  );
}

/** Input and calculated parameters of one scope, as one editor section. */
export const ParameterBlock = memo(function ParameterBlock({
  id,
  title,
  params,
  scope,
  errors,
  ro,
  ctx,
  open,
  onToggle,
  showUnc,
  onToggleUnc,
  onAdd,
}: {
  id: string;
  title: string;
  params: readonly Parameter[];
  scope: ParameterScope;
  /** Errors by row key (`parameters.3`). */
  errors: ReadonlyMap<string, RowErrors>;
  ro: boolean;
  ctx: RowCtx;
  open: boolean;
  onToggle: () => void;
  showUnc: boolean;
  onToggleUnc: () => void;
  onAdd: (row: Parameter) => void;
}) {
  const inputs: number[] = [];
  const calcs: number[] = [];
  params.forEach((p, i) => {
    if (p.scope !== scope) return;
    (p.kind === 'input' ? inputs : calcs).push(i);
  });
  return (
    <Section
      id={id}
      title={title}
      count={inputs.length + calcs.length}
      open={open}
      onToggle={onToggle}
      headerExtra={<UncertaintyToggle checked={showUnc} onChange={onToggleUnc} />}
      actions={
        <>
          <span data-testid={PE_IDS.addInputParameter}>
            <AddButton
              label="Input parameter"
              disabled={ro}
              onClick={() => onAdd(blankInputParameter(scope))}
            />
          </span>
          <span data-testid={PE_IDS.addCalculatedParameter}>
            <AddButton
              label="Calculated parameter"
              disabled={ro}
              onClick={() => onAdd(blankCalculatedParameter(scope))}
            />
          </span>
        </>
      }
    >
      {inputs.length === 0 && calcs.length === 0 && <p className="muted">No parameters.</p>}
      {inputs.length > 0 && (
        <>
          <h3 className="pe-subhead">Input parameters</h3>
          <HeadRow className="pe-row-pin" labels={['Name', 'Value', '', 'Comment', '']} />
          {inputs.map((i) => (
            <ParameterRow
              key={i}
              row={params[i]!}
              index={i}
              ctx={ctx}
              errors={errors.get(`parameters.${i}`)}
              ro={ro}
              showUnc={showUnc}
            />
          ))}
        </>
      )}
      {calcs.length > 0 && (
        <>
          <h3 className="pe-subhead">Calculated parameters</h3>
          <HeadRow className="pe-row-pcalc" labels={['Name', 'Expression', 'Comment', '']} />
          {calcs.map((i) => (
            <ParameterRow
              key={i}
              row={params[i]!}
              index={i}
              ctx={ctx}
              errors={errors.get(`parameters.${i}`)}
              ro={ro}
              showUnc={false}
            />
          ))}
        </>
      )}
    </Section>
  );
});
