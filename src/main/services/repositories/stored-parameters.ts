import type Database from 'better-sqlite3';
import { productKey } from '../../../core/engine/link';
import { parameterKey, type Parameter, type ParameterRef } from '../../../core/model';
import type { StoredParameterDto } from '../../../shared/dto';
import { loadDatabaseParameters } from './database-parameters';
import { loadParameters, loadProcessParameters, loadStageParameters } from './parameters';
import { PROVIDED, type ItemKind } from './product-names';
import { libraryRowByName } from './project-libraries';
import { stmt } from './util';

/**
 * What the database holds now for each parameter of a setup's parameter sets, found as a
 * calculation finds it (`core/engine/parameter-sets.ts`).
 */
export function storedParameters(
  db: Database.Database,
  refs: readonly ParameterRef[],
): StoredParameterDto[] {
  const memo = <T>(make: (id: number) => T) => {
    const known = new Map<number, T>();
    return (id: number): T => {
      if (!known.has(id)) known.set(id, make(id));
      return known.get(id)!;
    };
  };
  const providers = memo((id) => {
    const owners = new Map<string, Map<number, string | null>>();
    const rows = stmt(db, PROVIDED).iterate({ id }) as Iterable<{
      kind: ItemKind;
      owner: number;
      product: string;
      processId: string | null;
    }>;
    for (const r of rows) {
      const key = `${r.kind}:${productKey(r.product)}`;
      const list = owners.get(key);
      if (list) list.set(r.owner, r.processId);
      else owners.set(key, new Map([[r.owner, r.processId]]));
    }
    return owners;
  });
  const projectParameters = memo((id) =>
    loadParameters(db, id).filter((p) => p.scope === 'project'),
  );
  const listsFor = (ref: ParameterRef): (readonly Parameter[])[] => {
    if (ref.level === 'database') return [loadDatabaseParameters(db)];
    const library = libraryRowByName(db, ref.library ?? '');
    if (!library) return [];
    if (ref.level === 'project') return [projectParameters(library.id)];
    const { level } = ref;
    const owners = providers(library.id).get(`${level}:${productKey(ref.owner ?? '')}`) ?? [];
    const named = [...owners].filter(([, id]) => !ref.process || id === ref.process.identifier);
    return named.map(([id]) =>
      level === 'process' ? loadProcessParameters(db, id) : loadStageParameters(db, id),
    );
  };
  return refs.map((ref): StoredParameterDto => {
    const found = listsFor(ref).flatMap((list) => {
      const p = list.find((x) => parameterKey(x.name) === parameterKey(ref.name));
      return p ? [p] : [];
    });
    const [p] = found;
    if (!p) return { problem: 'missing' };
    if (found.length > 1) return { problem: 'ambiguous' };
    return p.kind === 'input' ? { value: p.value } : { problem: 'calculated' };
  });
}
