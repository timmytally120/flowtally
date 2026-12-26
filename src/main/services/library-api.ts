/** Library create, rename, delete and default method (Electron-free; the handlers in `ipc/handlers/library.ts` wire it). */
import type Database from 'better-sqlite3';
import type { Dependents, LibraryInfo, MethodRef } from '../../shared/dto';
import {
  createProjectLibrary,
  deleteLibrary,
  libraryDependents,
  listLibraries,
  refuseIfUsed,
  renameLibrary,
  setLibraryDefaultMethod,
} from './repositories';

function checkId(id: unknown): number {
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    throw new Error('Invalid library id');
  }
  return id;
}

const MAX_COMMENT = 2000;

/** Creates an empty project library. */
export function libraryCreate(
  db: Database.Database,
  req: { name: string; comment?: string },
): LibraryInfo {
  if (typeof req?.name !== 'string') throw new Error('A project name is required');
  const comment: unknown = req.comment;
  if (comment !== undefined && typeof comment !== 'string') throw new Error('Invalid comment');
  if (typeof comment === 'string' && comment.length > MAX_COMMENT) {
    throw new Error(`A comment can have at most ${MAX_COMMENT} characters`);
  }
  const id = createProjectLibrary(db, req.name, comment);
  const info = listLibraries(db).find((l) => l.id === id);
  if (!info) throw new Error(`Library ${id} does not exist`);
  return info;
}

export function libraryRename(
  db: Database.Database,
  req: { id: number; name: string },
): LibraryInfo {
  const id = checkId(req?.id);
  if (typeof req.name !== 'string') throw new Error('A library name is required');
  renameLibrary(db, id, req.name);
  const info = listLibraries(db).find((l) => l.id === id);
  if (!info) throw new Error(`Library ${id} does not exist`);
  return info;
}

export function libraryDependentsOf(db: Database.Database, req: { id: number }): Dependents {
  return libraryDependents(db, checkId(req?.id));
}

/** Refused while another library's process or product stage links to it. */
export function libraryDelete(db: Database.Database, req: { id: number }): void {
  const id = checkId(req?.id);
  const library = listLibraries(db).find((l) => l.id === id);
  if (!library) throw new Error(`Library ${id} does not exist`);
  db.transaction(() => {
    refuseIfUsed(library.name, libraryDependents(db, id));
    deleteLibrary(db, id);
  })();
}

export function librarySetDefaultMethod(
  db: Database.Database,
  req: { id: number; method?: MethodRef },
): LibraryInfo {
  const id = checkId(req?.id);
  const m = req.method;
  let ref: MethodRef | undefined;
  if (m !== undefined) {
    if (typeof m !== 'object' || m === null || typeof m.method !== 'string' || m.method === '') {
      throw new Error('Invalid method');
    }
    if (m.nwSet !== undefined && (typeof m.nwSet !== 'string' || m.nwSet === '')) {
      throw new Error('Invalid NW set');
    }
    if (m.library !== undefined && (typeof m.library !== 'string' || m.library === '')) {
      throw new Error('Invalid method library');
    }
    ref = {
      method: m.method,
      ...(m.nwSet !== undefined && { nwSet: m.nwSet }),
      ...(m.library !== undefined && { library: m.library }),
    };
  }
  setLibraryDefaultMethod(db, id, ref);
  const info = listLibraries(db).find((l) => l.id === id);
  if (!info) throw new Error(`Library ${id} does not exist`);
  return info;
}
