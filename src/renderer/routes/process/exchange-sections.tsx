import type {
  ElementaryExchange,
  ElementarySection,
  TechnosphereExchange,
  TechnosphereSection,
} from '../../../core/model';
import { SECTION_COMPARTMENT } from '../../../core/model';
import type { RowErrors } from './errors';
import { AddButton, Section, type UnitIndex } from './fields';
import { HeadRow, UncertaintyToggle } from './parameter-block';
import { ElementaryRow, TechnosphereRow, type RowCtx } from './rows';
import { SUBCOMPARTMENT_SUGGESTIONS } from './sections';

interface BlockProps {
  title: string;
  errors: ReadonlyMap<string, RowErrors>;
  ro: boolean;
  ctx: RowCtx;
  units: UnitIndex;
  open: boolean;
  onToggle: () => void;
  showUnc: boolean;
  onToggleUnc: () => void;
}

export function TechnosphereBlock({
  sectionKey,
  rows,
  onAdd,
  unlinked,
  ...p
}: BlockProps & {
  sectionKey: TechnosphereSection;
  rows: readonly TechnosphereExchange[];
  onAdd: () => void;
  /** Names that link to nothing (hinted under the row). */
  /** Name → hint for names that won't link. */
  unlinked: ReadonlyMap<string, string>;
}) {
  const mine: number[] = [];
  rows.forEach((r, i) => {
    if (r.section === sectionKey) mine.push(i);
  });
  return (
    <Section
      id={sectionKey}
      title={p.title}
      count={mine.length}
      open={p.open}
      onToggle={p.onToggle}
      headerExtra={<UncertaintyToggle checked={p.showUnc} onChange={p.onToggleUnc} />}
      actions={<AddButton label="Add row" disabled={p.ro} onClick={onAdd} />}
    >
      {mine.length === 0 ? (
        <p className="muted">No rows.</p>
      ) : (
        <>
          <HeadRow className="pe-row-tech" labels={['Name', 'Amount', 'Unit', 'Comment', '']} />
          {mine.map((i) => (
            <TechnosphereRow
              key={i}
              row={rows[i]!}
              index={i}
              ctx={p.ctx}
              errors={p.errors.get(`technosphere.${i}`)}
              ro={p.ro}
              units={p.units}
              showUnc={p.showUnc}
              linkHint={unlinked.get(rows[i]!.name)}
            />
          ))}
        </>
      )}
    </Section>
  );
}

export function ElementaryBlock({
  sectionKey,
  rows,
  onAdd,
  ...p
}: BlockProps & {
  sectionKey: ElementarySection;
  rows: readonly ElementaryExchange[];
  onAdd: () => void;
}) {
  const mine: number[] = [];
  rows.forEach((r, i) => {
    if (r.section === sectionKey) mine.push(i);
  });
  const listId = `pe-sub-${sectionKey}`;
  return (
    <Section
      id={sectionKey}
      title={p.title}
      count={mine.length}
      open={p.open}
      onToggle={p.onToggle}
      headerExtra={<UncertaintyToggle checked={p.showUnc} onChange={p.onToggleUnc} />}
      actions={<AddButton label="Add row" disabled={p.ro} onClick={onAdd} />}
    >
      <datalist id={listId}>
        {SUBCOMPARTMENT_SUGGESTIONS[SECTION_COMPARTMENT[sectionKey]].map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {mine.length === 0 ? (
        <p className="muted">No rows.</p>
      ) : (
        <>
          <HeadRow
            className="pe-row-elem"
            labels={['Substance', 'Sub-compartment', 'Amount', 'Unit', 'Comment', '']}
          />
          {mine.map((i) => (
            <ElementaryRow
              key={i}
              row={rows[i]!}
              index={i}
              ctx={p.ctx}
              errors={p.errors.get(`elementary.${i}`)}
              ro={p.ro}
              units={p.units}
              showUnc={p.showUnc}
              listId={listId}
            />
          ))}
        </>
      )}
    </Section>
  );
}
