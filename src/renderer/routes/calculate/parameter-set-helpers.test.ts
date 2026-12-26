import { describe, expect, it } from 'vitest';
import type { ParameterRef, ParameterSets } from '../../../core/model';
import {
  addParameters,
  addSet,
  NO_SETS,
  parameterChoices,
  removeParameter,
  removeSet,
  renameSet,
  setValue,
  withParameterSets,
} from './parameter-set-helpers';
import { emptySetup, isValid, validateSetup } from './setup-helpers';

const km: ParameterRef = { level: 'stage', library: 'P', owner: 'Bottle', name: 'km' };
const grid: ParameterRef = { level: 'database', name: 'grid' };
const start: ParameterSets = {
  parameters: [km],
  sets: [
    { name: 'Baseline', values: [100] },
    { name: 'Far', values: [900] },
  ],
};

describe('editing parameter sets', () => {
  it('gives an added parameter its stored value in every set, and adds none twice', () => {
    const more = addParameters(start, [
      { ref: { ...km, name: 'KM' }, value: 5 },
      { ref: grid, value: 0.5 },
    ]);
    expect(more.parameters).toEqual([km, grid]);
    expect(more.sets.map((s) => s.values)).toEqual([
      [100, 0.5],
      [900, 0.5],
    ]);
    expect(removeParameter(more, 0)).toEqual({
      parameters: [grid],
      sets: [
        { name: 'Baseline', values: [0.5] },
        { name: 'Far', values: [0.5] },
      ],
    });
  });

  it('starts a set with the stored values, under a name of its own', () => {
    const one = addSet({ ...NO_SETS, parameters: [km, grid] }, [100, undefined]);
    expect(one.sets).toEqual([{ name: 'Baseline', values: [100, Number.NaN] }]);
    const named = renameSet(addSet(one, [100, 1]), 1, 'set 3');
    expect(addSet(named, [100, 1]).sets.map((s) => s.name)).toEqual(['Baseline', 'set 3', 'Set 4']);
    expect(setValue(start, 1, 0, 7).sets.map((s) => s.values)).toEqual([[100], [7]]);
    expect(removeSet(start, 0).sets.map((s) => s.name)).toEqual(['Far']);
  });

  it('leaves a setup without parameters and sets as one that has none', () => {
    const setup = emptySetup();
    const sets = withParameterSets(setup, start);
    expect(sets.parameterSets).toBe(start);
    expect(withParameterSets(sets, NO_SETS)).toEqual(setup);
    expect(withParameterSets(sets, NO_SETS)).not.toHaveProperty('parameterSets');
  });

  it('offers what isn’t chosen yet, by name and owner', () => {
    const found = [
      { ref: km, value: 1 },
      { ref: grid, value: 2 },
      { ref: { ...km, owner: 'Box' }, value: 3 },
    ];
    const values = (chosen: ParameterRef[], text: string) =>
      parameterChoices(found, chosen, text).map((f) => f.value);
    expect(values([], '')).toEqual([1, 2, 3]);
    expect(values([km], '')).toEqual([2, 3]);
    expect(values([], 'km box')).toEqual([3]);
    expect(values([], 'database')).toEqual([2]);
  });

  it('must be complete before the setup is saved or calculated', () => {
    const setup = {
      ...emptySetup(),
      name: 'S',
      products: [{ amount: 1, unit: 'p', product: 'Bottle', project: 'P' }],
    };
    expect(isValid(validateSetup(withParameterSets(setup, start)))).toBe(true);
    const errors = validateSetup(withParameterSets(setup, setValue(start, 1, 0, Number.NaN)));
    expect(isValid(errors)).toBe(false);
    expect(errors.parameterSets?.values).toEqual({ '1:0': 'Enter a number' });
    expect(isValid(validateSetup(withParameterSets(setup, removeParameter(start, 0))))).toBe(false);
  });
});
