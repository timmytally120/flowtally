import { describe, expect, it } from 'vitest';
import type { CalculationResult } from './calculate';
import { activityLabels } from './labels';
import type { Activity } from './types';

const activity = (product: string, processName: string, virtual = false, library = 'L') =>
  ({
    source: virtual ? { kind: 'virtual', key: processName } : { kind: 'process' },
    product,
    processName,
    library,
  }) as Activity;

/** The labels of these activities, all of them running unless `scaling` says otherwise. */
function labels(activities: Activity[], scaling = activities.map(() => 1)): string[] {
  const r = { system: { activities }, columns: [{ scaling }] } as unknown as CalculationResult;
  const label = activityLabels(r);
  return activities.map((_, j) => label(j));
}

describe('activityLabels', () => {
  it('adds the process name only where a product name repeats in one library', () => {
    expect(
      labels([
        activity('Heat', 'Heat A'),
        activity('Heat', 'Heat B'),
        activity('Heat', 'Heat C', false, 'M'),
        activity('Steel', 'Steel mill'),
      ]),
    ).toEqual(['Heat · Heat A', 'Heat · Heat B', 'Heat', 'Steel']);
  });

  it('ignores activities that do not run', () => {
    expect(labels([activity('Heat', 'A'), activity('Heat', 'B')], [1, 0])).toEqual([
      'Heat',
      'Heat',
    ]);
  });

  it('numbers processes that their names do not tell apart', () => {
    expect(
      labels([activity('Heat', 'Heat'), activity('Heat', ''), activity('Heat', 'Heat ')]),
    ).toEqual(['Heat', 'Heat (2)', 'Heat (3)']);
  });

  it('leaves the plain name to a waste scenario, however often it is reached', () => {
    expect(
      labels([
        activity('Waste', 'a', true),
        activity('Waste', 'b', true),
        activity('Waste', 'Waste'),
      ]),
    ).toEqual(['Waste', 'Waste', 'Waste (2)']);
  });
});
