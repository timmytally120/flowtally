import type { Dependents, DependentSetup, DependentsPerLibrary } from '../../shared/dto';

export const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "3 processes and 1 product stage"; a kind with none is left out. */
export function countLabel(n: Pick<DependentsPerLibrary, 'processes' | 'stages'>): string {
  return [
    n.processes > 0 && plural(n.processes, 'process', 'processes'),
    n.stages > 0 && plural(n.stages, 'product stage', 'product stages'),
  ]
    .filter(Boolean)
    .join(' and ');
}

/** What happens to a setup that names it. */
export const setupEffect = ({ instead }: DependentSetup): string =>
  instead === undefined
    ? "can't be calculated without it"
    : `will use the product of the same name in ${instead}, so its results can change`;

/** How many processes and product stages link to it, over all libraries. */
function sumOf(libraries: readonly DependentsPerLibrary[]) {
  const sum = { processes: 0, stages: 0 };
  for (const l of libraries) {
    sum.processes += l.processes;
    sum.stages += l.stages;
  }
  return { ...sum, total: sum.processes + sum.stages };
}

/** What **Used by** says first. */
export function usedByText(name: string, { libraries, setups, shared }: Dependents): string {
  const sum = sumOf(libraries);
  if (sum.total > 0) return `"${name}" is used by ${countLabel(sum)}.`;
  return setups.length > 0 || shared !== undefined
    ? `No process or product stage uses "${name}".`
    : `Nothing uses "${name}".`;
}

/** Why it can't be deleted; undefined when nothing links to it. */
export function refusal(name: string, { libraries }: Dependents): string | undefined {
  const { total, ...sum } = sumOf(libraries);
  if (total === 0) return undefined;
  return `"${name}" can't be deleted: ${countLabel(sum)} ${total === 1 ? 'uses' : 'use'} it.`;
}
