import { describe, expect, it } from 'vitest';
import { groupErrors, isTouched, sectionIdOfPath } from './errors';

describe('groupErrors', () => {
  const errs = [
    { path: 'technosphere.2.amount', message: 'a' },
    { path: 'technosphere.2.uncertainty.sd2', message: 'b' },
    { path: 'name', message: 'c' },
    { path: 'wasteOutput.unit', message: 'd' },
  ];

  it('groups by row and keeps the field path', () => {
    const g = groupErrors(errs);
    expect(g.get('technosphere.2')).toEqual({ amount: 'a', 'uncertainty.sd2': 'b' });
    expect(g.get('name')).toEqual({ '': 'c' });
    expect(g.get('wasteOutput')).toEqual({ unit: 'd' });
    expect(groupErrors([{ path: 'products.sum', message: 'e' }]).get('products')).toEqual({
      sum: 'e',
    });
  });

  it('reuses unchanged rows and the whole map when nothing changed', () => {
    const first = groupErrors(errs);
    expect(groupErrors(errs, first)).toBe(first);
    const changed = groupErrors([...errs.slice(1), { path: 'name', message: 'c' }], first);
    expect(changed).not.toBe(first);
    expect(changed.get('name')).toBe(first.get('name'));
  });
});

describe('sectionIdOfPath', () => {
  const p = {
    technosphere: [{ section: 'materialsFuels' }],
    elementary: [{ section: 'emissionsToAir' }],
    wasteFractions: [{ section: 'remainingWaste' }],
  };
  it('maps rows to their section blocks', () => {
    expect(sectionIdOfPath(p, 'technosphere.0.amount')).toBe('materialsFuels');
    expect(sectionIdOfPath(p, 'elementary.0.unit')).toBe('emissionsToAir');
    expect(sectionIdOfPath(p, 'wasteFractions.0.percentage')).toBe('remainingWaste');
    expect(sectionIdOfPath(p, 'products.0.allocation')).toBe('products');
    expect(sectionIdOfPath(p, 'products.sum')).toBe('products');
    expect(sectionIdOfPath(p, 'wasteFractions.sum')).toBe('remainingWaste');
    expect(sectionIdOfPath(p, 'name')).toBeUndefined();
  });
});

describe('isTouched', () => {
  const touched = new Set(['name', 'technosphere.3.amount']);

  it('matches the same path, the row of a touched field, and deeper paths of a touched control', () => {
    expect(isTouched(touched, 'name')).toBe(true);
    expect(isTouched(touched, 'technosphere.3.amount')).toBe(true);
    expect(isTouched(touched, 'technosphere.3')).toBe(true);
    expect(isTouched(touched, 'technosphere.3.amount.expr')).toBe(true);
  });

  it('counts a total as touched once any amount it adds up is', () => {
    expect(isTouched(new Set(['products.1.allocation']), 'products.sum')).toBe(true);
    expect(isTouched(new Set(['products.1.name']), 'products.sum')).toBe(false);
    expect(isTouched(new Set(['wasteFractions.2.percentage']), 'wasteFractions.sum')).toBe(true);
    expect(isTouched(new Set(['wasteFractions.2.destination']), 'wasteFractions.sum')).toBe(false);
  });

  it('leaves untouched fields alone, including look-alike prefixes', () => {
    expect(isTouched(touched, 'products.0.name')).toBe(false);
    expect(isTouched(touched, 'technosphere.3.unit')).toBe(false);
    expect(isTouched(touched, 'technosphere.30.amount')).toBe(false);
    expect(isTouched(new Set(), 'name')).toBe(false);
  });
});
