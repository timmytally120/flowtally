import type { CategoryCount, StageSummary } from '../../../shared/dto';

/** Splits a stored category path (`\` or `/` separated) into trimmed, non-empty segments. */
export function splitCategory(path: string): string[] {
  return path
    .split(/[\\/]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const joinCategory = (segments: readonly string[]) => segments.join('\\');

const lower = (segments: readonly string[]) => segments.map((s) => s.toLowerCase());

/** True when `path` is exactly `prefix` (case-insensitive). */
export function isDirectCategory(path: string, prefix: readonly string[]): boolean {
  const a = lower(splitCategory(path));
  const b = lower(prefix);
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  const a = lower(path);
  const b = lower(prefix);
  return a.length >= b.length && b.every((s, i) => s === a[i]);
}

/** Category types of a library with their total process counts, sorted by name. */
export function categoryTypes(cats: readonly CategoryCount[]): { name: string; count: number }[] {
  const map = new Map<string, { name: string; count: number }>();
  for (const c of cats) {
    const key = c.categoryType.toLowerCase();
    const hit = map.get(key);
    if (hit) hit.count += c.count;
    else map.set(key, { name: c.categoryType, count: c.count });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface Folder {
  name: string;
  /** Processes in this folder and below. */
  count: number;
}

/** Sub-folders directly below `prefix` within one category type, with counts, sorted by name. */
export function childFolders(
  cats: readonly CategoryCount[],
  categoryType: string,
  prefix: readonly string[],
): Folder[] {
  const type = categoryType.toLowerCase();
  const map = new Map<string, Folder>();
  for (const c of cats) {
    if (c.categoryType.toLowerCase() !== type) continue;
    const segs = splitCategory(c.category);
    if (segs.length <= prefix.length || !startsWith(segs, prefix)) continue;
    const name = segs[prefix.length]!;
    const hit = map.get(name.toLowerCase());
    if (hit) hit.count += c.count;
    else map.set(name.toLowerCase(), { name, count: c.count });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Processes filed exactly at `prefix` (not in a sub-folder). */
export function directCount(
  cats: readonly CategoryCount[],
  categoryType: string,
  prefix: readonly string[],
): number {
  const type = categoryType.toLowerCase();
  let n = 0;
  for (const c of cats) {
    if (c.categoryType.toLowerCase() === type && isDirectCategory(c.category, prefix)) n += c.count;
  }
  return n;
}

/** Stage types present in a library with counts, in the usual order of the types. */
export const STAGE_TYPE_ORDER = [
  'assembly',
  'life cycle',
  'disposal scenario',
  'disassembly',
  'reuse',
] as const;

export function stageTypeLabel(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function stageGroups(stages: readonly StageSummary[]): { type: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const s of stages) counts.set(s.stageType, (counts.get(s.stageType) ?? 0) + 1);
  const rank = (t: string) => {
    const i = (STAGE_TYPE_ORDER as readonly string[]).indexOf(t);
    return i < 0 ? STAGE_TYPE_ORDER.length : i;
  };
  return [...counts]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => rank(a.type) - rank(b.type) || a.type.localeCompare(b.type));
}
