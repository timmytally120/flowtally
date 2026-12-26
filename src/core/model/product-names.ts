import type { Process } from './process';
import type { ProductStage } from './process';

/** A name that links can find, and the editor field that holds it. */
export interface ProvidedName {
  readonly path: string;
  readonly name: string;
}

/** The names a process provides, as the engine makes its columns (`matrix/build.ts`). */
export function providedNames(p: Process): ProvidedName[] {
  const scenario = p.categoryType === 'Waste scenario';
  const out = scenario
    ? []
    : p.products.map((x, i) => ({ path: `products.${i}.name`, name: x.name }));
  if (p.wasteOutput && (scenario || p.wasteOutput.kind === 'treatment')) {
    out.push({ path: 'wasteOutput.name', name: p.wasteOutput.name });
  }
  return out;
}

/** A product stage provides its first product. */
export function providedStageNames(s: ProductStage): ProvidedName[] {
  return s.products.slice(0, 1).map((x) => ({ path: 'products.0.name', name: x.name }));
}

/** A product name that is already used in the project. */
export interface TakenName {
  /** The index in the names asked about. */
  readonly index: number;
  readonly name: string;
  /** What uses it; absent when the item itself names two products the same. */
  readonly usedBy?: {
    readonly kind: 'process' | 'stage';
    readonly id: number;
    readonly name: string;
  };
}

export function takenMessage({ name, usedBy }: TakenName): string {
  const shown = `"${name.trim()}"`;
  if (!usedBy) return `Two products here are named ${shown}. Each needs its own name`;
  const by =
    usedBy.kind === 'stage'
      ? 'a product stage'
      : usedBy.name.trim() === name.trim()
        ? 'another process'
        : `the process "${usedBy.name.trim()}"`;
  return `${shown} is already used by ${by} in this project. Links go by name, so choose another`;
}

const COPY_SUFFIX = / \(copy(?: \d+)?\)$/i;
const key = (name: string) => name.trim().toLowerCase();
const distinct = (names: readonly string[]) => new Set(names.map(key)).size;

/**
 * Product names for a copy of one item: those that are taken all get the same ` (copy)`,
 * ` (copy 2)`, …, the first that makes every one of them free; the others stay as they are. A copy
 * of "X (copy)" is "X (copy 2)".
 */
export function copyNames(names: readonly string[], isTaken: (name: string) => boolean): string[] {
  const clash = names.map(isTaken);
  if (!clash.includes(true)) return [...names];
  const stripped = names.map((n, i) => (clash[i] ? n.trim().replace(COPY_SUFFIX, '') : n));
  // "X" and "X (copy)" in one item: without their suffixes they would get the same name.
  const base = distinct(stripped) !== distinct(names) ? names.map((n) => n.trim()) : stripped;
  for (let k = 1; ; k++) {
    const suffix = k === 1 ? ' (copy)' : ` (copy ${k})`;
    const next = names.map((n, i) => (clash[i] ? base[i]! + suffix : n));
    const free = next.every((n, i) => !clash[i] || !isTaken(n));
    if (free && distinct(next) === distinct(names)) return next;
  }
}
