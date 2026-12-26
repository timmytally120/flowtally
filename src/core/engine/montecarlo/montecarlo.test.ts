/** Monte Carlo on small synthetic models. */
import { describe, expect, it } from 'vitest';
import {
  createUnitTable,
  type CalculationSetup,
  type ElementaryExchange,
  type Method,
  type Parameter,
  type Process,
  type Uncertainty,
  type Unit,
} from '../../model';
import type { LcaModel } from '../model';
import { createRng } from './random';
import { createSampler } from './sample';
import { runMonteCarlo, type MonteCarloInput, type MonteCarloResult } from './run';

const unit = (name: string, quantity: string): Unit => ({
  name,
  factor: 1,
  referenceUnit: name,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});
const units = createUnitTable([unit('kg', 'Mass'), unit('Pt', 'Indicator')]);

const method: Method = {
  name: 'M',
  useDamage: true,
  useNormalization: true,
  useWeighting: true,
  useAddition: true,
  weightingUnit: 'Pt',
  impactCategories: [
    {
      name: 'GW',
      unit: 'kg CO2 eq',
      factors: [
        {
          compartment: 'air',
          subCompartment: '(unspecified)',
          substance: 'CO2',
          value: 1,
          unit: 'kg',
        },
      ],
    },
  ],
  damageCategories: [
    { name: 'HH', unit: 'DALY', factors: [{ impactCategory: 'GW', factor: 0.01 }] },
  ],
  nwSets: [
    {
      name: 'Set',
      level: 'damage',
      normalization: [{ category: 'HH', value: 10 }],
      weighting: [{ category: 'HH', value: 100 }],
    },
  ],
};

const setup: CalculationSetup = {
  name: 'S',
  calculation: 'analyze',
  method: { method: 'M', nwSet: 'Set' },
  products: [{ amount: 1, unit: 'kg', product: 'P', project: 'FG' }],
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
};

const co2 = (amount: number | string, uncertainty?: Uncertainty): ElementaryExchange => ({
  section: 'emissionsToAir',
  substance: 'CO2',
  subCompartment: '(unspecified)',
  amount,
  unit: 'kg',
  ...(uncertainty && { uncertainty }),
});

/** One process P (1 kg) emitting one CO2 exchange: GW equals the exchange amount. */
function model(exchange: ElementaryExchange, parameters: Parameter[] = []): LcaModel {
  const p: Process = {
    kind: 'unit',
    categoryType: 'Material',
    name: 'P process',
    infrastructure: false,
    metadata: {},
    externalDocuments: [],
    literatureReferences: [],
    products: [
      { name: 'P', amount: 1, unit: 'kg', allocation: 100, wasteType: 'not defined', category: '' },
    ],
    technosphere: [],
    elementary: [exchange],
    wasteFractions: [],
    parameters,
  };
  return { units, libraries: [{ name: 'FG', parameters: [], stages: [], processes: [p] }] };
}

const input = (m: LcaModel): MonteCarloInput => ({ model: m, setup, method });
const gwOf = (r: MonteCarloResult) => r.indicators.find((i) => i.step === 'characterization')!;
const xParam = (uncertainty: Uncertainty, value = 2): Parameter[] => [
  { kind: 'input', scope: 'process', name: 'x', value, hidden: false, uncertainty },
];

describe('random and sampler', () => {
  it('gives reproducible, distinct streams per (seed, run)', () => {
    const a = createRng(1, 0);
    const b = createRng(1, 0);
    expect([a.uniform(), a.normal()]).toEqual([b.uniform(), b.normal()]);
    expect(createRng(1, 1).uniform()).not.toBe(createRng(1, 0).uniform());
    expect(createRng(2, 0).uniform()).not.toBe(createRng(1, 0).uniform());
  });

  it('has uniform mean 0.5 and standard normal moments', () => {
    const r = createRng(7, 3);
    let u = 0;
    let n1 = 0;
    let n2 = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      u += r.uniform();
      const z = r.normal();
      n1 += z;
      n2 += z * z;
    }
    expect(u / N).toBeCloseTo(0.5, 1);
    expect(n1 / N).toBeCloseTo(0, 1);
    expect(n2 / N).toBeCloseTo(1, 1);
  });

  it('keeps the value when the uncertainty is unusable, and the sign for lognormal', () => {
    const s = createSampler(createRng(1, 0));
    expect(s(5, { distribution: 'lognormal', sd2: 1 })).toBe(5);
    expect(s(5, { distribution: 'uniform' })).toBe(5);
    expect(s(-5, { distribution: 'lognormal', sd2: 2.25 })).toBeLessThan(0);
  });
});

describe('runMonteCarlo', () => {
  const lognormal = input(model(co2(10, { distribution: 'lognormal', sd2: 2.25 })));

  it('is reproducible per seed and differs between seeds', async () => {
    const a = await runMonteCarlo(lognormal, { runs: 20, seed: 5, keepSamples: true });
    const b = await runMonteCarlo(lognormal, { runs: 20, seed: 5, keepSamples: true });
    const c = await runMonteCarlo(lognormal, { runs: 20, seed: 6, keepSamples: true });
    expect(a).toEqual(b);
    expect(gwOf(a).samples).not.toEqual(gwOf(c).samples);
  });

  it('reproduces a single run on its own', async () => {
    const all = await runMonteCarlo(lognormal, { runs: 10, seed: 3, keepSamples: true });
    const solo = createSampler(createRng(3, 7))(10, { distribution: 'lognormal', sd2: 2.25 });
    expect(gwOf(all).samples![7]).toBe(solo);
  });

  it('reports every indicator step for the first column', async () => {
    const r = await runMonteCarlo(lognormal, { runs: 3, seed: 1 });
    expect(r.indicators.map((i) => i.step)).toEqual([
      'characterization',
      'damage',
      'normalization',
      'weighting',
      'singleScore',
    ]);
    expect(r.column).toBe('Total');
    expect(gwOf(r).deterministic).toBeCloseTo(10, 12);
  });

  it('matches a lognormal exchange: median and geometric SD', async () => {
    const r = await runMonteCarlo(lognormal, { runs: 2000, seed: 11, keepSamples: true });
    const gw = gwOf(r);
    expect(gw.stats.median / 10).toBeGreaterThan(0.96);
    expect(gw.stats.median / 10).toBeLessThan(1.04);
    const logs = Array.from(gw.samples!, (v) => Math.log(v / 10));
    const mean = logs.reduce((s, v) => s + v, 0) / logs.length;
    const sd = Math.sqrt(logs.reduce((s, v) => s + (v - mean) ** 2, 0) / (logs.length - 1));
    expect(Math.abs(sd - Math.log(1.5))).toBeLessThan(0.03);
  });

  it('samples uniform and triangle within bounds', async () => {
    const uni = await runMonteCarlo(
      input(model(co2(10, { distribution: 'uniform', min: 8, max: 14 }))),
      { runs: 1000, seed: 2 },
    );
    expect(gwOf(uni).stats.mean).toBeGreaterThan(10.7);
    expect(gwOf(uni).stats.mean).toBeLessThan(11.3);
    expect(gwOf(uni).stats.min).toBeGreaterThanOrEqual(8);
    expect(gwOf(uni).stats.max).toBeLessThanOrEqual(14);

    const tri = await runMonteCarlo(
      input(model(co2(10, { distribution: 'triangle', min: 8, max: 14 }))),
      { runs: 1000, seed: 2 },
    );
    expect(gwOf(tri).stats.min).toBeGreaterThanOrEqual(8);
    expect(gwOf(tri).stats.max).toBeLessThanOrEqual(14);
    // Triangle mean = (min + mode + max) / 3 = 10.667.
    expect(gwOf(tri).stats.mean).toBeGreaterThan(10.4);
    expect(gwOf(tri).stats.mean).toBeLessThan(10.95);
  });

  it('treats the normal slot as 2 x SD', async () => {
    const r = await runMonteCarlo(input(model(co2(10, { distribution: 'normal', sd2: 2 }))), {
      runs: 2000,
      seed: 4,
    });
    expect(gwOf(r).stats.sd).toBeGreaterThan(0.9);
    expect(gwOf(r).stats.sd).toBeLessThan(1.1);
  });

  it('propagates an input parameter through an expression', async () => {
    const params = xParam({ distribution: 'uniform', min: 1, max: 3 });
    const r = await runMonteCarlo(input(model(co2('x * 5'), params)), { runs: 500, seed: 9 });
    expect(gwOf(r).deterministic).toBeCloseTo(10, 12);
    expect(gwOf(r).stats.min).toBeGreaterThanOrEqual(5);
    expect(gwOf(r).stats.max).toBeLessThanOrEqual(15);
    expect(gwOf(r).stats.sd).toBeGreaterThan(1);
  });

  it('has zero spread without uncertainty', async () => {
    const r = await runMonteCarlo(input(model(co2(10))), { runs: 5, seed: 1 });
    for (const i of r.indicators) {
      expect(i.stats.sd).toBe(0);
      expect(i.stats.min).toBe(i.deterministic);
      expect(i.stats.max).toBe(i.deterministic);
    }
  });

  it('counts failing runs instead of throwing', async () => {
    const params = xParam({ distribution: 'normal', sd2: 6 }, 1);
    const r = await runMonteCarlo(input(model(co2('sqrt(x)'), params)), { runs: 100, seed: 1 });
    expect(r.failed.count).toBeGreaterThan(0);
    expect(r.failed.count).toBeLessThan(100);
    expect(r.failed.firstError).toBeTruthy();
    expect(r.succeeded + r.failed.count).toBe(100);
  });

  it('gives identical results with 2 worker threads (Map unit table survives)', async () => {
    const opts = { runs: 30, seed: 8, keepSamples: true };
    const t0 = Date.now();
    const inProcess = await runMonteCarlo(lognormal, opts);
    const t1 = Date.now();
    const threaded = await runMonteCarlo(lognormal, { ...opts, workers: 2 });
    const t2 = Date.now();
    console.log(`in-process ${t1 - t0} ms, 2 workers ${t2 - t1} ms`);
    expect(threaded).toEqual(inProcess);
  }, 30000);

  it('counts failed runs the same way in workers', async () => {
    const params = xParam({ distribution: 'normal', sd2: 6 }, 1);
    const inp = input(model(co2('sqrt(x)'), params));
    const a = await runMonteCarlo(inp, { runs: 40, seed: 1 });
    const b = await runMonteCarlo(inp, { runs: 40, seed: 1, workers: 3 });
    expect(b.failed).toEqual(a.failed);
  }, 30000);
});
