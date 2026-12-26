import type { TableSource } from './results';

/**
 * How to name each activity of a result: by its product, with the process's name added when several
 * processes of one library supply a product of that name (open databases do). A stage or
 * waste scenario keeps its own name: its columns are one thing, reached from several places.
 *
 * Only activities that run in some column count, so a name grows only when the result shows both.
 */
export function activityLabels(
  r: Pick<TableSource, 'system' | 'columns'>,
): (activity: number) => string {
  const { activities } = r.system;
  const byProduct = new Map<string, number[]>();
  const alone = new Set<string>();
  activities.forEach((a, j) => {
    if (!r.columns.some((c) => c.scaling[j] !== 0)) return;
    const id = `${a.product}\u0000${a.library}`;
    if (a.source.kind === 'virtual') {
      alone.add(id);
      return;
    }
    const same = byProduct.get(id);
    if (same) same.push(j);
    else byProduct.set(id, [j]);
  });
  const labels = new Map<number, string>();
  for (const [id, same] of byProduct) {
    if (same.length === 1 && !alone.has(id)) continue;
    const used = new Set(alone.has(id) ? [activities[same[0]!]!.product] : []);
    for (const j of same) {
      const { product, processName } = activities[j]!;
      const own = processName.trim();
      const base = own === '' || own === product ? product : `${product} · ${own}`;
      let label = base;
      for (let n = 2; used.has(label); n++) label = `${base} (${n})`;
      used.add(label);
      labels.set(j, label);
    }
  }
  return (j) => labels.get(j) ?? activities[j]?.product ?? '';
}
