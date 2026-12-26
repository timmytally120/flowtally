import { describe, expect, it } from 'vitest';
import { checkCalcRequest, checkExportRequest, checkScanRequest } from './validate';

const setup = {
  name: 'S',
  calculation: 'analyze',
  products: [{ amount: 1, unit: 'p', product: 'Widget', project: 'Demo project' }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
};

describe('calculation request checks', () => {
  it('accepts a well-formed request', () => {
    const req = { setup, libraries: ['A'], mapping: 'accepted' };
    expect(checkCalcRequest(req)).toBe(req);
  });

  it.each([
    ['no setup', {}],
    ['bad type', { setup: { ...setup, calculation: 'sum' } }],
    ['no products', { setup: { ...setup, products: [] } }],
    ['NaN amount', { setup: { ...setup, products: [{ ...setup.products[0], amount: NaN }] } }],
    ['bad switch', { setup: { ...setup, excludeLongTerm: 'yes' } }],
    ['bad libraries', { setup, libraries: 'A' }],
    ['bad mapping', { setup, mapping: 'all' }],
  ])('rejects %s', (_, req) => {
    expect(() => checkCalcRequest(req)).toThrow(/Invalid request/);
  });

  it('checks parameter sets', () => {
    const parameters = [{ level: 'database', name: 'grid' }];
    const run = (sets: unknown) =>
      checkCalcRequest({ setup: { ...setup, parameterSets: { parameters, sets } } });
    expect(() => run([{ name: 'A', values: [1] }])).not.toThrow();
    expect(() => run([{ name: 'A', values: [Number.NaN] }])).toThrow(
      'Parameter set "A", grid (database): Enter a number',
    );
    expect(() => run([{ name: 'A', values: [] }])).toThrow(/Invalid parameter sets/);
    expect(() => run('A')).toThrow(/Invalid parameter sets/);
  });

  it('checks a parameter search, whose setup needn’t be complete', () => {
    expect(() => checkScanRequest({ setup: { ...setup, name: '' } })).not.toThrow();
    for (const bad of [
      {},
      { setup: {} },
      { setup: { products: [{}] } },
      { setup, libraries: [1] },
    ]) {
      expect(() => checkScanRequest(bad)).toThrow(/Invalid request/);
    }
  });

  it('checks export requests', () => {
    expect(() =>
      checkExportRequest({ calcId: 'x', tables: ['inventory'], format: 'xlsx' }),
    ).not.toThrow();
    expect(() => checkExportRequest({ calcId: 'x', tables: ['secret'], format: 'csv' })).toThrow();
    expect(() =>
      checkExportRequest({ calcId: 'x', tables: ['inventory'], format: 'exe' }),
    ).toThrow();
    const ok = { calcId: 'x', tables: ['weighting'], format: 'xlsx' };
    expect(() => checkExportRequest({ ...ok, perImpactCategory: true })).not.toThrow();
    expect(() => checkExportRequest({ ...ok, perImpactCategory: 'yes' })).toThrow(
      /Invalid request/,
    );
    // The indicator is a step and its category; a name alone would be ambiguous.
    const pc = { calcId: 'x', tables: ['contribution'], format: 'csv' };
    expect(() =>
      checkExportRequest({ ...pc, indicator: { step: 'Damage assessment', category: 'HH' } }),
    ).not.toThrow();
    for (const indicator of ['HH', { step: 'Amount' }, { step: 'Weighting', category: 7 }, null]) {
      expect(() => checkExportRequest({ ...pc, indicator }), JSON.stringify(indicator)).toThrow(
        /Invalid request/,
      );
    }
    // The Inventory tab's view.
    const inv = { calcId: 'x', tables: ['inventory'], format: 'csv' };
    expect(() =>
      checkExportRequest({
        ...inv,
        perSubCompartment: true,
        inventoryIndicator: { step: 'Weighting', category: 'HH', cutoff: 0.01, column: 1 },
      }),
    ).not.toThrow();
    for (const bad of [
      { perSubCompartment: 1 },
      { inventoryIndicator: 'Weighting' },
      { inventoryIndicator: { step: 'Amount' } },
      { inventoryIndicator: { step: 'Weighting', category: 7 } },
      { inventoryIndicator: { step: 'Weighting', cutoff: 2 } },
      { inventoryIndicator: { step: 'Weighting', cutoff: Number.NaN } },
      { inventoryIndicator: { step: 'Weighting', column: -1 } },
    ]) {
      expect(() => checkExportRequest({ ...inv, ...bad }), JSON.stringify(bad)).toThrow(
        /Invalid request/,
      );
    }
  });
});
