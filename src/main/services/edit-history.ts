/**
 * App-level undo/redo of saved changes (Electron-free). Each save, create or delete records the
 * object's state before and after; undo writes the "before" state back (same id), redo the "after".
 * In memory only: cleared when another database is opened and when the app quits.
 */
import type Database from 'better-sqlite3';
import type {
  CalculationSetup,
  CharacterizationFactor,
  ProjectPageKind,
  ProjectTexts,
  Method,
  Parameter,
  Process,
  ProductStage,
} from '../../core/model';
import type { ChangeRef, EditChanged, EditState } from '../../shared/dto';
import {
  deleteFactor,
  deleteMethod,
  findFactorId,
  getFactor,
  getMethodLibraryId,
  impactCategoryId,
  insertFactor,
  insertMethodWithId,
  loadUnitTable,
  updateFactor,
  deleteProcess,
  deleteSetup,
  deleteStage,
  insertProcessWithId,
  insertSetupWithId,
  insertStageWithId,
  replaceDatabaseParameters,
  replaceProjectTexts,
  replaceLibraryParameters,
  replaceProcess,
  replaceProjectLibraries,
  replaceSetup,
  replaceStage,
} from './repositories';
import { getProcessLibraryId } from './repositories/process';
import { getSetupLibraryId } from './repositories/setup';
import { getStageLibraryId } from './repositories/stage';

/** An object's stored state; `undefined` means it does not exist (before a create, after a delete). */
export type EditSnapshot =
  | { kind: 'process'; id: number; libraryId: number; value?: Process }
  | { kind: 'stage'; id: number; libraryId: number; value?: ProductStage }
  | { kind: 'setup'; id: number; libraryId: number; value?: CalculationSetup }
  | { kind: 'parameters'; id: number; libraryId: number; value?: Parameter[] }
  /** The database parameters: they belong to no library, so both ids are 0. */
  | { kind: 'database-parameters'; id: 0; libraryId: 0; value?: Parameter[] }
  /** A project's page of texts: goal and scope, interpretation. */
  | { kind: ProjectPageKind; id: number; libraryId: number; value?: ProjectTexts }
  /** A project's library list: library ids in order; empty = the default. */
  | { kind: 'project-libraries'; id: number; libraryId: number; value?: number[] }
  /** A whole method: a copy (before: none) or a delete (after: none). */
  | { kind: 'method'; id: number; libraryId: number; value?: Method }
  /**
   * One characterisation factor of a project method: `id` is the method's,
   * `factorId` the row's as stored then; `value` undefined means no such row.
   */
  | {
      kind: 'method-factor';
      id: number;
      libraryId: number;
      impactCategory: string;
      factorId: number;
      value?: CharacterizationFactor;
    };

export interface EditEntry {
  /** e.g. `Edit process "Injection moulding"`. */
  readonly label: string;
  readonly before: EditSnapshot;
  readonly after: EditSnapshot;
}

/** A restore that can never succeed (its library is gone): the entry is dropped. */
class GoneError extends Error {}

function libraryExists(db: Database.Database, id: number): boolean {
  return db.prepare('SELECT 1 FROM libraries WHERE id = ?').get(id) !== undefined;
}

/**
 * Puts a method back (or takes it away) as the snapshot says. Its factors get new row ids, which
 * is why factor snapshots find their row by key when the id has gone.
 */
function restoreMethod(
  db: Database.Database,
  target: Extract<EditSnapshot, { kind: 'method' }>,
): void {
  const present = getMethodLibraryId(db, target.id) !== undefined;
  if (target.value === undefined) {
    if (present) deleteMethod(db, target.id);
    return;
  }
  if (present) deleteMethod(db, target.id);
  if (!libraryExists(db, target.libraryId)) throw new GoneError('The library no longer exists');
  insertMethodWithId(db, target.id, target.libraryId, target.value, loadUnitTable(db));
}

/**
 * Makes one factor row look like `target`. The row now stored is the other side of the entry
 * (`from`): found by its id, or, when the method was put back since with new row ids, by its key.
 */
function restoreFactor(
  db: Database.Database,
  target: Extract<EditSnapshot, { kind: 'method-factor' }>,
  from: EditSnapshot,
): void {
  if (getMethodLibraryId(db, target.id) === undefined) {
    throw new GoneError('The method no longer exists');
  }
  const icId = impactCategoryId(db, target.id, target.impactCategory);
  if (icId === undefined) throw new GoneError('The impact category no longer exists');
  const current = from.kind === 'method-factor' ? from : undefined;
  let rowId: number | undefined;
  if (current?.value !== undefined) {
    const byId = getFactor(db, current.factorId);
    rowId =
      byId && byId.methodId === target.id && byId.impactCategory === target.impactCategory
        ? byId.id
        : findFactorId(db, icId, current.value);
  }
  const units = loadUnitTable(db);
  if (target.value === undefined) {
    if (rowId !== undefined) deleteFactor(db, rowId);
  } else if (rowId !== undefined) {
    updateFactor(db, rowId, target.value, units);
  } else {
    insertFactor(db, icId, target.value, units, target.factorId);
  }
}

/** Writes `target` into the database so the object looks exactly like the snapshot. */
function restore(db: Database.Database, target: EditSnapshot, from: EditSnapshot): void {
  if (target.kind === 'method') {
    restoreMethod(db, target);
    return;
  }
  if (target.kind === 'method-factor') {
    restoreFactor(db, target, from);
    return;
  }
  if (target.kind === 'parameters') {
    if (!libraryExists(db, target.libraryId)) throw new GoneError('The library no longer exists');
    replaceLibraryParameters(db, target.libraryId, target.value ?? []);
    return;
  }
  if (target.kind === 'database-parameters') {
    replaceDatabaseParameters(db, target.value ?? []);
    return;
  }
  if (target.kind === 'goal-scope' || target.kind === 'interpretation') {
    if (!libraryExists(db, target.libraryId)) throw new GoneError('The library no longer exists');
    replaceProjectTexts(db, target.kind, target.libraryId, target.value ?? {});
    return;
  }
  if (target.kind === 'project-libraries') {
    if (!libraryExists(db, target.libraryId)) throw new GoneError('The library no longer exists');
    // A listed library deleted since is left out (deleting it removed it from the list too).
    const ids = (target.value ?? []).filter((id) => libraryExists(db, id));
    replaceProjectLibraries(db, target.libraryId, ids);
    return;
  }
  const exists = {
    process: getProcessLibraryId,
    stage: getStageLibraryId,
    setup: getSetupLibraryId,
  }[target.kind](db, target.id);
  const present = exists !== undefined;
  if (target.value === undefined) {
    if (!present) return;
    if (target.kind === 'process') deleteProcess(db, target.id);
    else if (target.kind === 'stage') deleteStage(db, target.id);
    else deleteSetup(db, target.id);
    return;
  }
  if (!present && !libraryExists(db, target.libraryId)) {
    throw new GoneError('The library no longer exists');
  }
  switch (target.kind) {
    case 'process':
      if (present) replaceProcess(db, target.id, target.value);
      else insertProcessWithId(db, target.id, target.libraryId, target.value);
      break;
    case 'stage':
      if (present) replaceStage(db, target.id, target.value);
      else insertStageWithId(db, target.id, target.libraryId, target.value);
      break;
    case 'setup':
      if (present) replaceSetup(db, target.id, target.value);
      else insertSetupWithId(db, target.id, target.libraryId, target.value);
      break;
  }
}

function changeRef(s: EditSnapshot): ChangeRef {
  if (s.kind === 'method' || s.kind === 'method-factor') {
    return {
      kind: 'method',
      id: s.id,
      libraryId: s.libraryId,
      ...(s.kind === 'method' && s.value === undefined && { deleted: true }),
    };
  }
  return {
    kind: s.kind,
    id: s.id,
    libraryId: s.libraryId,
    ...(s.kind !== 'parameters' &&
      s.kind !== 'database-parameters' &&
      s.kind !== 'goal-scope' &&
      s.kind !== 'interpretation' &&
      s.kind !== 'project-libraries' &&
      s.value === undefined && { deleted: true }),
  };
}

export class EditHistory {
  private undoStack: EditEntry[] = [];
  private redoStack: EditEntry[] = [];

  constructor(
    private readonly db: () => Database.Database,
    readonly limit = 100,
  ) {}

  /** Adds a change that has just been written; clears the redo stack. */
  record(entry: EditEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit)
      this.undoStack.splice(0, this.undoStack.length - this.limit);
    this.redoStack = [];
  }

  undo(): EditChanged {
    return this.step(this.undoStack, this.redoStack, 'before', 'undo');
  }

  redo(): EditChanged {
    return this.step(this.redoStack, this.undoStack, 'after', 'redo');
  }

  private step(
    from: EditEntry[],
    to: EditEntry[],
    side: 'before' | 'after',
    verb: string,
  ): EditChanged {
    const entry = from.at(-1);
    if (!entry) throw new Error(`Nothing to ${verb}`);
    try {
      const db = this.db();
      db.transaction(() =>
        restore(db, entry[side], entry[side === 'before' ? 'after' : 'before']),
      )();
    } catch (e) {
      // A fixable failure (e.g. a clashing setup name) keeps the entry, so the user can retry;
      // one that can never succeed is dropped so it doesn't block older entries.
      if (e instanceof GoneError) from.pop();
      throw new Error(
        `Cannot ${verb} "${entry.label}": ${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      );
    }
    from.pop();
    to.push(entry);
    return { state: this.state(), changed: [changeRef(entry[side])] };
  }

  state(): EditState {
    const u = this.undoStack[this.undoStack.length - 1];
    const r = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: u !== undefined,
      canRedo: r !== undefined,
      ...(u && { undoLabel: u.label }),
      ...(r && { redoLabel: r.label }),
    };
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
