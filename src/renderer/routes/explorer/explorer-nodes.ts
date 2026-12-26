import type { CategoryCount, LibraryInfo, StageSummary } from '../../../shared/dto';
import type { TreeNodeBase } from '../../components/tree/tree-logic';
import { invoke } from '../../lib/ipc';
import {
  categoryTypes,
  childFolders,
  directCount,
  joinCategory,
  stageGroups,
  stageTypeLabel,
} from './categories';

export const PAGE_SIZE = 200;

export type ExpData =
  | { t: 'lib'; lib: LibraryInfo }
  | { t: 'group'; libId: number; group: 'processes' | 'stages' }
  | { t: 'ctype'; libId: number; ctype: string }
  | { t: 'cat'; libId: number; ctype: string; path: string[] }
  | { t: 'stype'; libId: number; stype: string }
  | { t: 'process'; id: number }
  | { t: 'stage'; id: number }
  | { t: 'params'; libId: number }
  | { t: 'databaseParams' }
  | { t: 'goalScope'; libId: number }
  | { t: 'projectLibs'; libId: number }
  | { t: 'interpretation'; libId: number };

export interface ExpNode extends TreeNodeBase {
  data: ExpData;
  /** Muted count shown after the label. */
  sub?: string;
  /** Small badge after the label (library kind). */
  badge?: string;
}

export const ids = {
  lib: (id: number) => `lib:${id}`,
  process: (id: number) => `p:${id}`,
  stage: (id: number) => `s:${id}`,
  params: (libId: number) => `params:${libId}`,
  databaseParams: 'database-parameters',
  goalScope: (libId: number) => `goal-scope:${libId}`,
  projectLibs: (libId: number) => `project-libraries:${libId}`,
  interpretation: (libId: number) => `interpretation:${libId}`,
};

export const KIND_LABEL: Record<LibraryInfo['kind'], string> = {
  project: 'project',
  library: 'library',
  aggregated: 'aggregated',
};

export function libraryNodes(libs: readonly LibraryInfo[]): ExpNode[] {
  return libs.map((lib) => ({
    id: ids.lib(lib.id),
    label: lib.name,
    hasChildren: true,
    badge: KIND_LABEL[lib.kind],
    data: { t: 'lib', lib },
  }));
}

/** The database parameters, beside the libraries: they belong to none of them. */
export const databaseParametersNode: ExpNode = {
  id: ids.databaseParams,
  label: 'Database parameters',
  hasChildren: false,
  data: { t: 'databaseParams' },
};

/** Per-library lookups shared by the loader; `clear()` when saved data changed. */
export class TreeData {
  private categories = new Map<number, Promise<CategoryCount[]>>();
  private stages = new Map<number, Promise<StageSummary[]>>();

  private version = -1;

  /** Forgets cached lookups when saved data changed since the last call. */
  sync(version: number) {
    if (version === this.version) return;
    this.version = version;
    this.categories.clear();
    this.stages.clear();
  }
  categoriesOf(libraryId: number) {
    let p = this.categories.get(libraryId);
    if (!p) {
      p = invoke('process:categories', { libraryId });
      p.catch(() => this.categories.delete(libraryId));
      this.categories.set(libraryId, p);
    }
    return p;
  }
  stagesOf(libraryId: number) {
    let p = this.stages.get(libraryId);
    if (!p) {
      p = invoke('stage:list', { libraryId });
      p.catch(() => this.stages.delete(libraryId));
      this.stages.set(libraryId, p);
    }
    return p;
  }
}

const count = (n: number) => n.toLocaleString('en-US');

type Page = { nodes: ExpNode[]; next?: number };

async function processPage(
  libId: number,
  ctype: string,
  path: string[],
  cursor: number,
  data: TreeData,
): Promise<Page> {
  const cats = await data.categoriesOf(libId);
  const nodes: ExpNode[] = [];
  if (cursor === 0) {
    for (const f of childFolders(cats, ctype, path)) {
      const sub = [...path, f.name];
      nodes.push({
        id: `cat:${libId}:${ctype}:${joinCategory(sub)}`.toLowerCase(),
        label: f.name,
        hasChildren: true,
        sub: count(f.count),
        data: { t: 'cat', libId, ctype, path: sub },
      });
    }
  }
  if (directCount(cats, ctype, path) === 0) return { nodes };
  // Only the processes filed exactly in this folder; sub-folders are listed above.
  const page = await invoke('process:list', {
    libraryId: libId,
    categoryType: ctype,
    category: joinCategory(path),
    exactCategory: true,
    offset: cursor,
    limit: PAGE_SIZE,
  });
  for (const p of page.items) {
    nodes.push({
      id: ids.process(p.id),
      label: p.name,
      hasChildren: false,
      data: { t: 'process', id: p.id },
    });
  }
  const offset = cursor + page.items.length;
  return page.items.length === 0 || offset >= page.total ? { nodes } : { nodes, next: offset };
}

export function createLoader(data: TreeData, version: number) {
  return async (node: ExpNode, cursor: number): Promise<Page> => {
    data.sync(version);
    const d = node.data;
    switch (d.t) {
      case 'lib': {
        const { counts, id, kind } = d.lib;
        return {
          nodes: [
            // A project's goal and scope comes first, as the first step of a study.
            ...(kind === 'project'
              ? [
                  {
                    id: ids.goalScope(id),
                    label: 'Goal and scope',
                    hasChildren: false,
                    data: { t: 'goalScope', libId: id } as const,
                  },
                  // The libraries it links to.
                  {
                    id: ids.projectLibs(id),
                    label: 'Libraries',
                    hasChildren: false,
                    data: { t: 'projectLibs', libId: id } as const,
                  },
                ]
              : []),
            {
              id: `${ids.lib(id)}:processes`,
              label: 'Processes',
              hasChildren: counts.processes > 0,
              sub: count(counts.processes),
              data: { t: 'group', libId: id, group: 'processes' },
            },
            {
              id: `${ids.lib(id)}:stages`,
              label: 'Product stages',
              hasChildren: counts.stages > 0,
              sub: count(counts.stages),
              data: { t: 'group', libId: id, group: 'stages' },
            },
            {
              id: ids.params(id),
              label: 'Parameters',
              hasChildren: false,
              data: { t: 'params', libId: id },
            },
            // The last step of a study comes last.
            ...(kind === 'project'
              ? [
                  {
                    id: ids.interpretation(id),
                    label: 'Interpretation',
                    hasChildren: false,
                    data: { t: 'interpretation', libId: id } as const,
                  },
                ]
              : []),
          ],
        };
      }
      case 'group': {
        if (d.group === 'processes') {
          const types = categoryTypes(await data.categoriesOf(d.libId));
          return {
            nodes: types.map((t) => ({
              id: `ct:${d.libId}:${t.name}`.toLowerCase(),
              label: t.name,
              hasChildren: true,
              sub: count(t.count),
              data: { t: 'ctype', libId: d.libId, ctype: t.name },
            })),
          };
        }
        const groups = stageGroups(await data.stagesOf(d.libId));
        return {
          nodes: groups.map((g) => ({
            id: `st:${d.libId}:${g.type}`,
            label: stageTypeLabel(g.type),
            hasChildren: true,
            sub: count(g.count),
            data: { t: 'stype', libId: d.libId, stype: g.type },
          })),
        };
      }
      case 'ctype':
        return processPage(d.libId, d.ctype, [], cursor, data);
      case 'cat':
        return processPage(d.libId, d.ctype, d.path, cursor, data);
      case 'stype': {
        const stages = (await data.stagesOf(d.libId))
          .filter((s) => s.stageType === d.stype)
          .sort((a, b) => a.name.localeCompare(b.name));
        return {
          nodes: stages.map((s) => ({
            id: ids.stage(s.id),
            label: s.name,
            hasChildren: false,
            data: { t: 'stage', id: s.id },
          })),
        };
      }
      default:
        return { nodes: [] };
    }
  };
}

/** The tree node id for the open route, so the tree can highlight it. */
export function selectedNodeId(pathname: string): string | undefined {
  if (/^\/explorer\/database-parameters\/?$/.test(pathname)) return ids.databaseParams;
  const m =
    /^\/explorer\/(process|stage|parameters|goal-scope|project-libraries|interpretation)\/(\d+)\/?$/.exec(
      pathname,
    );
  if (!m) return undefined;
  const id = Number(m[2]);
  switch (m[1]) {
    case 'process':
      return ids.process(id);
    case 'stage':
      return ids.stage(id);
    case 'parameters':
      return ids.params(id);
    case 'project-libraries':
      return ids.projectLibs(id);
    case 'interpretation':
      return ids.interpretation(id);
    default:
      return ids.goalScope(id);
  }
}

/** The open item's kind and id, when a process or stage is open. */
export function openItemOf(
  pathname: string,
): { kind: 'process' | 'stage'; id: number } | undefined {
  const m = /^\/explorer\/(process|stage)\/(\d+)\/?$/.exec(pathname);
  return m ? { kind: m[1] as 'process' | 'stage', id: Number(m[2]) } : undefined;
}
