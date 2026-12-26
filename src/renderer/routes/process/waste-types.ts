import { WASTE_TYPE_ALL, WASTE_TYPE_NOT_DEFINED, WASTE_TYPE_OTHERS } from '../../../core/model';
import type { Suggestion } from './fields';

/**
 * Waste types. A waste scenario's separated row treats a material by its own name, by its waste
 * type or, with "All waste types", whatever it is; names compare trimmed and in any case, as the
 * engine compares them. A type that matches nothing treats nothing, so new spellings get a hint.
 */
export interface WasteTypes {
  /** For a product: the types, and that it has none. */
  readonly ofProduct: readonly Suggestion[];
  /** For a waste output: also "All waste types". */
  readonly ofWaste: readonly Suggestion[];
  /** For a separated row: also "Others", a waste scenario's own waste when that has no type. */
  readonly ofRow: readonly Suggestion[];
  /** Whether the name is a type in use, in the stored list, or a special value; or none is known yet. */
  readonly knows: (name: string) => boolean;
}

const norm = (s: string) => s.trim().toLowerCase();

export function wasteTypesOf(names: readonly string[] | undefined): WasteTypes {
  const all = names ?? [];
  const known = new Set(
    [...all, WASTE_TYPE_ALL, WASTE_TYPE_NOT_DEFINED, WASTE_TYPE_OTHERS, ''].map(norm),
  );
  const suggest = (list: readonly string[]) => list.map((label) => ({ label }));
  return {
    ofProduct: suggest([WASTE_TYPE_NOT_DEFINED, ...all]),
    ofWaste: suggest([WASTE_TYPE_ALL, WASTE_TYPE_NOT_DEFINED, ...all]),
    ofRow: suggest([
      WASTE_TYPE_ALL,
      WASTE_TYPE_NOT_DEFINED,
      WASTE_TYPE_OTHERS,
      ...all.filter((n) => norm(n) !== norm(WASTE_TYPE_OTHERS)),
    ]),
    knows: (name) => names === undefined || known.has(norm(name)),
  };
}

/** Under a product's or waste output's type that nothing has yet. */
export const newTypeHint = (name: string): string =>
  `"${name.trim()}" is a new waste type: check the spelling, and use the same in the waste scenario`;

/** Under a separated row that names neither a waste type nor a material. */
export const unknownRowHint = (name: string): string =>
  `"${name.trim()}" is neither a known waste type nor a material, so this row treats nothing`;
