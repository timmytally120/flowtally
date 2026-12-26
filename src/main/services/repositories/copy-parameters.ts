import type Database from 'better-sqlite3';
import {
  createDatabaseScope,
  createScope,
  parseExpression,
  referencedNames,
  type ParameterScope,
} from '../../../core/engine/expressions';
import type { Process, ProductStage } from '../../../core/model';
import { loadDatabaseParameters } from './database-parameters';
import { loadParameters } from './parameters';
import { stmt } from './util';

/** The fields of a process or product stage that can hold an expression. */
const AMOUNT_FIELDS = new Set(['amount', 'allocation', 'percentage', 'expression']);

/** The parameters its amounts use that it doesn't define itself, lower-cased. */
export function outerParameterNames(item: Process | ProductStage): string[] {
  const names = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    for (const [field, v] of Object.entries(value)) {
      if (typeof v !== 'string') walk(v);
      else if (AMOUNT_FIELDS.has(field)) {
        try {
          for (const n of referencedNames(parseExpression(v))) names.add(n);
        } catch {
          // Not an expression that can be read: the editor says so.
        }
      }
    }
  };
  walk(item);
  for (const p of item.parameters) names.delete(p.name.trim().toLowerCase());
  return [...names];
}

const list = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(', ');

/**
 * What to check in a copy whose amounts use project or database parameters: those that the target
 * project doesn't have, and those with another value there. Undefined when the copy means the same.
 */
export function copyParameterNote(
  db: Database.Database,
  item: Process | ProductStage,
  fromLibraryId: number,
  toLibraryId: number,
): string | undefined {
  if (fromLibraryId === toLibraryId) return undefined;
  const names = outerParameterNames(item);
  if (names.length === 0) return undefined;
  const scopeOf = (libraryId: number): ParameterScope | undefined => {
    try {
      return createScope(
        loadParameters(db, libraryId).filter((p) => p.scope === 'project'),
        createDatabaseScope(loadDatabaseParameters(db)),
      );
    } catch {
      return undefined;
    }
  };
  const [from, to] = [scopeOf(fromLibraryId), scopeOf(toLibraryId)];
  const value = (scope: ParameterScope | undefined, name: string): number | undefined => {
    try {
      return scope?.evaluate(name);
    } catch {
      return undefined;
    }
  };
  const missing = names.filter((n) => value(to, n) === undefined);
  const other = names.filter((n) => {
    const [a, b] = [value(from, n), value(to, n)];
    return a !== undefined && b !== undefined && a !== b;
  });
  if (missing.length + other.length === 0) return undefined;
  const target = stmt(db, 'SELECT name FROM libraries WHERE id = ?')
    .pluck()
    .get(toLibraryId) as string;
  return [
    missing.length > 0 &&
      `"${target}" doesn't have the parameters its amounts use: ${list(missing)}`,
    other.length > 0 && `these parameters have another value in "${target}": ${list(other)}`,
  ]
    .filter(Boolean)
    .join('; ');
}
