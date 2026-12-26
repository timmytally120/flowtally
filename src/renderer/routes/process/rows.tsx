import { memo } from 'react';
import type {
  DocumentRef,
  ElementaryExchange,
  Parameter,
  ProductOutput,
  TechnosphereExchange,
  Uncertainty,
  WasteFraction,
  WasteOutput,
} from '../../../core/model';
import { SECTION_COMPARTMENT } from '../../../core/model';
import { TEST_IDS } from '../../../shared/testids';
import {
  AmountInput,
  Cell,
  NumberInput,
  RowActions,
  TextInput,
  Typeahead,
  UncertaintyEditor,
  UnitSelect,
  type UnitIndex,
} from './fields';
import type { RowErrors } from './errors';
import { newTypeHint, type WasteTypes } from './waste-types';
import type { ProductFilter } from '../../../shared/dto';

/** What waste to treatment lines and waste scenario destinations suggest. */
const WASTE_DESTINATIONS: ProductFilter = { kinds: ['wasteTreatment', 'wasteScenario'] };
/** What the other technosphere lines suggest: process products and product stages. */
const PRODUCTS: ProductFilter = { kinds: ['product', 'stage'] };
/** The materials a separated row can name. */
const PRODUCTS_ONLY: ProductFilter = { kinds: ['product'] };

const newType = (types: WasteTypes, name: string): string | undefined =>
  types.knows(name) ? undefined : newTypeHint(name);

export type ArrayKey =
  | 'products'
  | 'technosphere'
  | 'elementary'
  | 'wasteFractions'
  | 'parameters'
  | 'externalDocuments'
  | 'literatureReferences';

/** Stable editing callbacks shared by every row. `field` is the coalescing key for undo. */
export interface RowCtx {
  change: (key: ArrayKey, index: number, patch: Record<string, unknown>, field: string) => void;
  remove: (key: ArrayKey, index: number) => void;
  move: (key: ArrayKey, index: number, dir: -1 | 1) => void;
}

interface RowProps<T> {
  row: T;
  index: number;
  ctx: RowCtx;
  errors: RowErrors | undefined;
  ro: boolean;
}

interface ExchangeProps<T> extends RowProps<T> {
  units: UnitIndex;
  showUnc: boolean;
}

const commentOf = (r: { comment?: string }) => r.comment ?? '';

/** Sets or clears an optional comment. */
const comment = (v: string) => ({ comment: v === '' ? undefined : v });

function Uncertainty_({
  keyName,
  index,
  value,
  errors,
  ro,
  ctx,
}: {
  keyName: ArrayKey;
  index: number;
  value: Uncertainty | undefined;
  errors: RowErrors | undefined;
  ro: boolean;
  ctx: RowCtx;
}) {
  return (
    <div className="pe-unc">
      <UncertaintyEditor
        value={value}
        path={`${keyName}.${index}`}
        errors={errors}
        disabled={ro}
        onChange={(u) => ctx.change(keyName, index, { uncertainty: u }, 'uncertainty')}
      />
    </div>
  );
}

export const TechnosphereRow = memo(function TechnosphereRow({
  row,
  index,
  ctx,
  errors,
  ro,
  units,
  showUnc,
  linkHint,
}: ExchangeProps<TechnosphereExchange> & { linkHint?: string | undefined }) {
  const k = 'technosphere';
  const p = `${k}.${index}`;
  return (
    <div className="pe-row pe-row-tech" data-testid={TEST_IDS.exchangeRow}>
      <Cell error={errors?.name} hint={linkHint}>
        <Typeahead
          kind="products"
          productFilter={row.section === 'wasteToTreatment' ? WASTE_DESTINATIONS : PRODUCTS}
          value={row.name}
          path={`${p}.name`}
          label="Name"
          disabled={ro}
          invalid={!!errors?.name}
          testId={TEST_IDS.exchangeName}
          onText={(v) => ctx.change(k, index, { name: v }, 'name')}
          onPick={(s) =>
            ctx.change(k, index, { name: s.label, ...(s.unit && { unit: s.unit }) }, 'pick')
          }
        />
      </Cell>
      <Cell error={errors?.amount}>
        <AmountInput
          value={row.amount}
          path={`${p}.amount`}
          label="Amount"
          disabled={ro}
          invalid={!!errors?.amount}
          testId={TEST_IDS.exchangeAmount}
          onChange={(v) => ctx.change(k, index, { amount: v }, 'amount')}
        />
      </Cell>
      <Cell error={errors?.unit}>
        <UnitSelect
          value={row.unit}
          units={units}
          path={`${p}.unit`}
          label="Unit"
          disabled={ro}
          invalid={!!errors?.unit}
          testId={TEST_IDS.exchangeUnit}
          onChange={(v) => ctx.change(k, index, { unit: v }, 'unit')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.name || 'row'}
        disabled={ro}
        onRemove={() => ctx.remove(k, index)}
        onUp={() => ctx.move(k, index, -1)}
        onDown={() => ctx.move(k, index, 1)}
      />
      {showUnc && (
        <Uncertainty_
          keyName={k}
          index={index}
          value={row.uncertainty}
          errors={errors}
          ro={ro}
          ctx={ctx}
        />
      )}
    </div>
  );
});

export const ElementaryRow = memo(function ElementaryRow({
  row,
  index,
  ctx,
  errors,
  ro,
  units,
  showUnc,
  listId,
}: ExchangeProps<ElementaryExchange> & { listId: string }) {
  const k = 'elementary';
  const p = `${k}.${index}`;
  return (
    <div className="pe-row pe-row-elem" data-testid={TEST_IDS.exchangeRow}>
      <Cell error={errors?.substance}>
        <Typeahead
          kind="substances"
          compartment={SECTION_COMPARTMENT[row.section]}
          value={row.substance}
          path={`${p}.substance`}
          label="Substance"
          disabled={ro}
          invalid={!!errors?.substance}
          testId={TEST_IDS.exchangeName}
          onText={(v) => ctx.change(k, index, { substance: v }, 'substance')}
          onPick={(s) =>
            ctx.change(k, index, { substance: s.label, ...(s.unit && { unit: s.unit }) }, 'pick')
          }
        />
      </Cell>
      <Cell error={errors?.subCompartment}>
        <TextInput
          value={row.subCompartment}
          list={listId}
          path={`${p}.subCompartment`}
          label="Sub-compartment"
          disabled={ro}
          invalid={!!errors?.subCompartment}
          onChange={(v) => ctx.change(k, index, { subCompartment: v }, 'sub')}
        />
      </Cell>
      <Cell error={errors?.amount}>
        <AmountInput
          value={row.amount}
          path={`${p}.amount`}
          label="Amount"
          disabled={ro}
          invalid={!!errors?.amount}
          testId={TEST_IDS.exchangeAmount}
          onChange={(v) => ctx.change(k, index, { amount: v }, 'amount')}
        />
      </Cell>
      <Cell error={errors?.unit}>
        <UnitSelect
          value={row.unit}
          units={units}
          path={`${p}.unit`}
          label="Unit"
          disabled={ro}
          invalid={!!errors?.unit}
          testId={TEST_IDS.exchangeUnit}
          onChange={(v) => ctx.change(k, index, { unit: v }, 'unit')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.substance || 'row'}
        disabled={ro}
        onRemove={() => ctx.remove(k, index)}
        onUp={() => ctx.move(k, index, -1)}
        onDown={() => ctx.move(k, index, 1)}
      />
      {showUnc && (
        <Uncertainty_
          keyName={k}
          index={index}
          value={row.uncertainty}
          errors={errors}
          ro={ro}
          ctx={ctx}
        />
      )}
    </div>
  );
});

export const ProductRow = memo(function ProductRow({
  row,
  index,
  ctx,
  errors,
  ro,
  units,
  canRemove,
  wasteTypes,
}: RowProps<ProductOutput> & { units: UnitIndex; canRemove: boolean; wasteTypes: WasteTypes }) {
  const k = 'products';
  const p = `${k}.${index}`;
  return (
    <div className="pe-row pe-row-product" data-testid={TEST_IDS.exchangeRow}>
      <Cell error={errors?.name}>
        <TextInput
          value={row.name}
          path={`${p}.name`}
          label="Product name"
          disabled={ro}
          invalid={!!errors?.name}
          testId={TEST_IDS.exchangeName}
          onChange={(v) => ctx.change(k, index, { name: v }, 'name')}
        />
      </Cell>
      <Cell error={errors?.amount}>
        <AmountInput
          value={row.amount}
          path={`${p}.amount`}
          label="Amount"
          disabled={ro}
          invalid={!!errors?.amount}
          testId={TEST_IDS.exchangeAmount}
          onChange={(v) => ctx.change(k, index, { amount: v }, 'amount')}
        />
      </Cell>
      <Cell error={errors?.unit}>
        <UnitSelect
          value={row.unit}
          units={units}
          path={`${p}.unit`}
          label="Unit"
          disabled={ro}
          invalid={!!errors?.unit}
          testId={TEST_IDS.exchangeUnit}
          onChange={(v) => ctx.change(k, index, { unit: v }, 'unit')}
        />
      </Cell>
      <Cell error={errors?.allocation}>
        <AmountInput
          value={row.allocation}
          path={`${p}.allocation`}
          label="Allocation %"
          disabled={ro}
          invalid={!!errors?.allocation}
          onChange={(v) => ctx.change(k, index, { allocation: v }, 'allocation')}
        />
      </Cell>
      <Cell hint={newType(wasteTypes, row.wasteType)}>
        <Typeahead
          kind="none"
          extra={wasteTypes.ofProduct}
          value={row.wasteType}
          path={`${p}.wasteType`}
          label="Waste type"
          disabled={ro}
          onText={(v) => ctx.change(k, index, { wasteType: v }, 'wasteType')}
          onPick={(s) => ctx.change(k, index, { wasteType: s.label }, 'pick')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={row.category}
          path={`${p}.category`}
          label="Category"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, { category: v }, 'category')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.name || 'product'}
        disabled={ro || !canRemove}
        onRemove={() => ctx.remove(k, index)}
        onUp={() => ctx.move(k, index, -1)}
        onDown={() => ctx.move(k, index, 1)}
      />
    </div>
  );
});

export function WasteOutputBlock({
  row,
  errors,
  ro,
  units,
  wasteTypes,
  onChange,
}: {
  row: WasteOutput;
  errors: RowErrors | undefined;
  ro: boolean;
  units: UnitIndex;
  wasteTypes: WasteTypes;
  onChange: (patch: Partial<WasteOutput>, field: string) => void;
}) {
  return (
    <div className="pe-row pe-row-wasteout" data-testid={TEST_IDS.exchangeRow}>
      <Cell error={errors?.name}>
        <TextInput
          value={row.name}
          path="wasteOutput.name"
          label="Waste name"
          disabled={ro}
          invalid={!!errors?.name}
          testId={TEST_IDS.exchangeName}
          onChange={(v) => onChange({ name: v }, 'name')}
        />
      </Cell>
      <Cell error={errors?.amount}>
        <AmountInput
          value={row.amount}
          path="wasteOutput.amount"
          label="Amount"
          disabled={ro}
          invalid={!!errors?.amount}
          testId={TEST_IDS.exchangeAmount}
          onChange={(v) => onChange({ amount: v }, 'amount')}
        />
      </Cell>
      <Cell error={errors?.unit}>
        <UnitSelect
          value={row.unit}
          units={units}
          path="wasteOutput.unit"
          label="Unit"
          disabled={ro}
          invalid={!!errors?.unit}
          testId={TEST_IDS.exchangeUnit}
          onChange={(v) => onChange({ unit: v }, 'unit')}
        />
      </Cell>
      <Cell hint={newType(wasteTypes, row.wasteType)}>
        <Typeahead
          kind="none"
          extra={wasteTypes.ofWaste}
          value={row.wasteType}
          path="wasteOutput.wasteType"
          label="Waste type"
          disabled={ro}
          onText={(v) => onChange({ wasteType: v }, 'wasteType')}
          onPick={(s) => onChange({ wasteType: s.label }, 'pick')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={row.category}
          path="wasteOutput.category"
          label="Category"
          disabled={ro}
          onChange={(v) => onChange({ category: v }, 'category')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path="wasteOutput.comment"
          label="Comment"
          disabled={ro}
          onChange={(v) => onChange(comment(v), 'comment')}
        />
      </Cell>
    </div>
  );
}

export const WasteFractionRow = memo(function WasteFractionRow({
  row,
  index,
  ctx,
  errors,
  ro,
  linkHint,
  wasteTypes,
  wasteTypeHint,
}: RowProps<WasteFraction> & {
  linkHint?: string | undefined;
  wasteTypes: WasteTypes;
  wasteTypeHint?: string | undefined;
}) {
  const k = 'wasteFractions';
  const p = `${k}.${index}`;
  const separated = row.section === 'separatedWaste';
  return (
    <div
      className={separated ? 'pe-row pe-row-frac-sep' : 'pe-row pe-row-frac'}
      data-testid={TEST_IDS.exchangeRow}
    >
      <Cell error={errors?.destination} hint={linkHint}>
        <Typeahead
          kind="products"
          productFilter={WASTE_DESTINATIONS}
          value={row.destination}
          path={`${p}.destination`}
          label="Destination"
          disabled={ro}
          invalid={!!errors?.destination}
          testId={TEST_IDS.exchangeName}
          onText={(v) => ctx.change(k, index, { destination: v }, 'destination')}
          // Fractions are in %, so a pick only sets the name.
          onPick={(s) => ctx.change(k, index, { destination: s.label }, 'pick')}
        />
      </Cell>
      {separated && (
        <Cell error={errors?.wasteType} hint={wasteTypeHint}>
          <Typeahead
            kind="products"
            productFilter={PRODUCTS_ONLY}
            extra={wasteTypes.ofRow}
            value={row.wasteType ?? ''}
            path={`${p}.wasteType`}
            label="Waste type or material"
            disabled={ro}
            invalid={!!errors?.wasteType}
            onText={(v) => ctx.change(k, index, { wasteType: v }, 'wasteType')}
            onPick={(s) => ctx.change(k, index, { wasteType: s.label }, 'pick')}
          />
        </Cell>
      )}
      <Cell error={errors?.percentage}>
        <AmountInput
          value={row.percentage}
          path={`${p}.percentage`}
          label="Percentage"
          disabled={ro}
          invalid={!!errors?.percentage}
          testId={TEST_IDS.exchangeAmount}
          onChange={(v) => ctx.change(k, index, { percentage: v }, 'percentage')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.destination || 'row'}
        disabled={ro}
        onRemove={() => ctx.remove(k, index)}
        onUp={() => ctx.move(k, index, -1)}
        onDown={() => ctx.move(k, index, 1)}
      />
    </div>
  );
});

export const ParameterRow = memo(function ParameterRow({
  row,
  index,
  ctx,
  errors,
  ro,
  showUnc,
}: RowProps<Parameter> & { showUnc: boolean }) {
  const k = 'parameters';
  const p = `${k}.${index}`;
  const input = row.kind === 'input';
  return (
    <div
      className={input ? 'pe-row pe-row-pin' : 'pe-row pe-row-pcalc'}
      data-testid={TEST_IDS.exchangeRow}
    >
      <Cell error={errors?.name}>
        <TextInput
          value={row.name}
          path={`${p}.name`}
          label="Parameter name"
          disabled={ro}
          invalid={!!errors?.name}
          testId={TEST_IDS.exchangeName}
          onChange={(v) => ctx.change(k, index, { name: v }, 'name')}
        />
      </Cell>
      {row.kind === 'input' ? (
        <>
          <Cell error={errors?.value}>
            <NumberInput
              value={row.value}
              path={`${p}.value`}
              label="Value"
              disabled={ro}
              invalid={!!errors?.value}
              testId={TEST_IDS.exchangeAmount}
              onChange={(v) => ctx.change(k, index, { value: v }, 'value')}
            />
          </Cell>
          <Cell>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={row.hidden}
                disabled={ro}
                data-path={`${p}.hidden`}
                onChange={(e) => ctx.change(k, index, { hidden: e.target.checked }, 'hidden')}
              />
              Hidden
            </label>
          </Cell>
        </>
      ) : (
        <Cell error={errors?.expression}>
          <TextInput
            value={row.expression}
            path={`${p}.expression`}
            label="Expression"
            disabled={ro}
            invalid={!!errors?.expression}
            testId={TEST_IDS.exchangeAmount}
            onChange={(v) => ctx.change(k, index, { expression: v }, 'expression')}
          />
        </Cell>
      )}
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(k, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.name || 'parameter'}
        disabled={ro}
        onRemove={() => ctx.remove(k, index)}
        onUp={() => ctx.move(k, index, -1)}
        onDown={() => ctx.move(k, index, 1)}
      />
      {showUnc && row.kind === 'input' && (
        <Uncertainty_
          keyName={k}
          index={index}
          value={row.uncertainty}
          errors={errors}
          ro={ro}
          ctx={ctx}
        />
      )}
    </div>
  );
});

export const DocRefRow = memo(function DocRefRow({
  row,
  index,
  keyName,
  ctx,
  errors,
  ro,
}: RowProps<DocumentRef> & { keyName: 'externalDocuments' | 'literatureReferences' }) {
  const p = `${keyName}.${index}`;
  return (
    <div className="pe-row pe-row-doc" data-testid={TEST_IDS.exchangeRow}>
      <Cell error={errors?.name}>
        <TextInput
          value={row.name}
          path={`${p}.name`}
          label="Name"
          disabled={ro}
          invalid={!!errors?.name}
          testId={TEST_IDS.exchangeName}
          onChange={(v) => ctx.change(keyName, index, { name: v }, 'name')}
        />
      </Cell>
      <Cell>
        <TextInput
          value={commentOf(row)}
          path={`${p}.comment`}
          label="Comment"
          disabled={ro}
          onChange={(v) => ctx.change(keyName, index, comment(v), 'comment')}
        />
      </Cell>
      <RowActions
        label={row.name || 'entry'}
        disabled={ro}
        onRemove={() => ctx.remove(keyName, index)}
      />
    </div>
  );
});

export const MetadataRow = memo(function MetadataRow({
  name,
  value,
  ro,
  onValue,
  onRename,
  onRemove,
}: {
  name: string;
  value: string;
  ro: boolean;
  onValue: (name: string, value: string) => void;
  onRename: (from: string, to: string) => void;
  onRemove: (name: string) => void;
}) {
  return (
    <div className="pe-row pe-row-meta">
      <Cell>
        <input
          key={name}
          className="input"
          type="text"
          list="pe-metadata-labels"
          defaultValue={name}
          disabled={ro}
          aria-label="Label"
          data-path={`metadata.${name}.label`}
          onBlur={(e) => {
            const to = e.target.value.trim();
            if (to === name) return;
            onRename(name, to);
            e.target.value = name;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.currentTarget.value = name;
              e.currentTarget.blur();
            }
          }}
        />
      </Cell>
      <Cell>
        <textarea
          className="textarea pe-meta-value"
          rows={1}
          value={value}
          disabled={ro}
          aria-label={`${name} value`}
          data-path={`metadata.${name}.value`}
          onChange={(e) => onValue(name, e.target.value)}
        />
      </Cell>
      <RowActions label={name} disabled={ro} onRemove={() => onRemove(name)} />
    </div>
  );
});
