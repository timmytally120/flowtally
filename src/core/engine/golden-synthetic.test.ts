/**
 * Synthetic golden tests: the engine against reference results of an independent LCA program, for
 * fully made-up models in `test/fixtures/golden-synthetic/`.
 *
 * B10/B11: a life cycle's end of life ignores any amount and is one Analyze
 * column named after the waste scenario; a product stage has no column of its own; two lines from
 * the same provider stay two columns with the same name.
 *
 * B13, B6-XP, B7-XP: an additional life cycle is the last column; a disposal scenario as
 * end of life is one column under its name; separated waste rows cascade (the material's row, then
 * its waste type's row on what is left); a disposal scenario's waste share, disassembly (one part
 * to its own disposal scenario) and reuse (production credit plus the reuse processes).
 *
 * B7-XP: a disposal scenario analysed on its own has one Analyze column per line (the
 * reuse column holds the credit and the refurbishing); a life cycle's process contribution lists
 * the waste scenarios its end of life reaches (once each, at 0) and no product stage.
 *
 * B14: a parameter with an underscore in its name (`co2_share`) and an expression using it.
 *
 * B16: a 60/40 co-product process (a single product at anything but 100 % is refused:
 * see engine.test.ts).
 *
 * B17: a converging two-process loop and a converging self-loop. A product inside a loop
 * gets one Analyze column, named after it, with no breakdown; a product that only uses a loop
 * product keeps the usual columns.
 *
 * B21: an avoided product inside a waste treatment is credited as in any other process
 * (2 MJ of heat avoided per kg incinerated takes twice the heat's emissions off its column).
 *
 * B22: the Inventory tab's Indicator, category and cut-off (substance contribution), with
 * a made-up method (`method.json`).
 *
 * B23: a life cycle's own parameter wins over the project parameter of the same name, and
 * the assembly it uses keeps the project's.
 *
 * B24: a database parameter that a second import brings again keeps its value (Skip) or
 * takes the new one (Replace), also for processes imported before.
 *
 * B25: process contribution at every indicator step (characterization, damage assessment,
 * normalization, weighting, single score), with a made-up method that has two damage categories.
 *
 * B26: the Network tab. Its inventories are checked here, its boxes in
 * `src/main/calc/convert.test.ts`.
 *
 * B27: an impact category listed under two damage categories counts in the last one.
 *
 * B28: a part that isn't measured by mass keeps its production and is left out of the waste
 * treatment, with a warning.
 *
 * B29: allocations that add up to 99.9999999 % are calculated as entered; 99.9999 % and
 * 99.99 % are refused.
 *
 * With a broken scenario added, everything that doesn't use it keeps its inventory. A
 * calculation using it stops.
 *
 * What a column doesn't use is exactly 0 in it, not a round-off residue (also: every 0 of
 * the inventories above is compared exactly).
 *
 * With an unused loop added that uses exactly what it makes, every product keeps its
 * inventory.
 *
 * The Network and Tree of every Analyze and Compare column start at that column's own
 * result, over the fixtures above (the factors are made up).
 */
import { describe, expect, it } from 'vitest';
import type { Method, Process } from '../model';
import { calculate } from './calculate';
import type { LcaModel } from './model';
import { buildNetwork, expandTree } from './network';
import { processContributionTable, resultTables, untypedMaterialsTable } from './results';
import { EngineError } from './types';
import {
  expectInventory,
  expectSubstanceContribution,
  loadFixture,
  setupOf as setup,
} from '../../../test/helpers/golden-synthetic';

describe('Synthetic golden: fixtures B10 and B11', () => {
  const { model, cases } = loadFixture('b10-b11');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );

  it('B10: the end of life amount and unit are ignored', () => {
    const c = cases.find((x) => x.product === 'B10-LC')!;
    const lib = model.libraries[0]!;
    const edited: LcaModel = {
      ...model,
      libraries: [
        {
          ...lib,
          stages: lib.stages.map((s) =>
            s.products[0]!.name !== 'B10-LC'
              ? s
              : {
                  ...s,
                  lines: s.lines.map((l) =>
                    l.section === 'wasteOrDisposalScenario' ? { ...l, amount: 0.5, unit: 'p' } : l,
                  ),
                },
          ),
        },
      ],
    };
    expectInventory(edited, c, model.units);
  });
});

describe('Synthetic golden: fixtures B13, B6-XP and B7-XP', () => {
  const { model, cases } = loadFixture('b6-b13');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );

  // The rows for 1 p B7-LC: the waste scenarios reached, once each and at 0, and the processes,
  // but no product stage (B7-DS, B7-DIS, B7-RU, B7-DS-Part, B7-Part, B7-A).
  it('B7-XP: process contribution of 1 p B7-LC lists the waste scenarios reached, not the stages', () => {
    const substances = [
      'Carbon dioxide, fossil',
      'Sulfur dioxide',
      'Methane, fossil',
      'Dinitrogen monoxide',
      'Nitrogen oxides',
      'Ammonia',
      'Carbon monoxide, fossil',
    ];
    // A made-up one-category method, so every process has a non-zero score.
    const method: Method = {
      name: 'Made up',
      useDamage: false,
      useNormalization: false,
      useWeighting: false,
      useAddition: false,
      impactCategories: [
        {
          name: 'Score',
          unit: 'pt',
          factors: substances.map((substance, i) => ({
            compartment: 'air',
            subCompartment: '(unspecified)',
            substance,
            value: 10 ** i,
            unit: 'kg',
          })),
        },
      ],
      damageCategories: [],
      nwSets: [],
    };
    const c = cases.find((x) => x.product === 'B7-LC')!;
    const r = calculate(model, { ...setup(c, 'EXAMPLE'), method: { method: method.name } }, method);
    const table = processContributionTable(r, {
      step: 'Characterization',
      category: 'Score',
    });
    expect(table.valueColumns).toEqual(['Total', 'B7-A', 'B7-DS']);
    const [total, ...rows] = table.rows;
    expect(rows.map((x) => x.key[0]).sort()).toEqual([
      'B7 waste I',
      'B7 waste L',
      'XP Incineration',
      'XP Landfill',
      'XP Material',
      'XP Plastic',
      'XP Refurbish',
    ]);
    for (const name of ['B7 waste I', 'B7 waste L']) {
      expect(rows.find((x) => x.key[0] === name)!.values).toEqual([0, 0, 0]);
    }
    table.valueColumns.forEach((_, j) => {
      const sum = rows.reduce((s, x) => s + x.values[j]!, 0);
      expect(sum).toBeCloseTo(total!.values[j]!, 9);
    });
    expect(total!.values[0]).toBeCloseTo(r.columns[0]!.impacts!.characterization[0]!, 9);
  });

  // An error in a waste or disposal scenario stops the calculations that use it, no others.
  const lib = model.libraries[0]!;
  const gone = 'A treatment that does not exist';
  const b11 = lib.processes.find((p) => p.name === 'B11-WS')!;
  const withUnusedBroken: LcaModel = {
    ...model,
    libraries: [
      {
        ...lib,
        processes: [
          ...lib.processes,
          {
            ...b11,
            name: 'Unused-WS',
            wasteOutput: { ...b11.wasteOutput!, name: 'Unused waste' },
            wasteFractions: b11.wasteFractions.map((f) => ({ ...f, destination: gone })),
          },
        ],
      },
    ],
  };
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    "%s keeps its inventory next to a broken waste scenario it doesn't use",
    (_label, c) => expectInventory(withUnusedBroken, c, model.units),
  );

  it("a disposal scenario's broken reuse line stops its life cycle, and only that", () => {
    const broken: LcaModel = {
      ...model,
      libraries: [
        {
          ...lib,
          stages: lib.stages.map((s) =>
            s.products[0]!.name !== 'B7-DS'
              ? s
              : {
                  ...s,
                  lines: s.lines.map((l) => (l.section === 'reuses' ? { ...l, name: gone } : l)),
                },
          ),
        },
      ],
    };
    const b7 = cases.find((x) => x.product === 'B7-LC')!;
    const b13 = cases.find((x) => x.product === 'B13-LC')!;
    let error: unknown;
    try {
      calculate(broken, setup(b7, lib.name), undefined);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).diagnostics.filter((d) => d.severity === 'error')).toEqual([
      expect.objectContaining({ message: `No reuse stage "${gone}"`, item: 'B7-DS' }),
    ]);
    expectInventory(broken, b13, model.units);
  });
});

describe('Synthetic golden: fixture B14', () => {
  const { model, cases } = loadFixture('b14');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (a parameter named co2_share, used as co2_share*2)',
    (_label, c) => expectInventory(model, c, model.units),
  );
});

describe('Synthetic golden: fixture B16', () => {
  const { model, cases } = loadFixture('b16');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (60 % of a 60/40 process)',
    (_label, c) => expectInventory(model, c, model.units),
  );
});

describe('Synthetic golden: fixture B17', () => {
  const { model, cases } = loadFixture('b17');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (loops)',
    (_label, c) => expectInventory(model, c, model.units),
  );
});

describe('Synthetic golden: fixture B21', () => {
  const { model, cases } = loadFixture('b21');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (an avoided product inside a waste treatment is credited)',
    (_label, c) => expectInventory(model, c, model.units),
  );
});

describe('Synthetic golden: fixture B22', () => {
  const { model, cases, method } = loadFixture('b22');
  const plain = cases.filter((c) => c.indicator === undefined);
  const byIndicator = cases.filter((c) => c.indicator !== undefined);
  it.each(plain.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );
  // The Inventory tab with an Indicator: each sub-compartment characterised on its own factor, then
  // summed (CO2: 1 kg x 10 + 2 kg x 1 = 12, not 3 kg x 5); a substance without a factor listed at
  // 0; Total of all compartments first; a cut-off sums the rows below it into Remaining substances.
  it.each(
    byIndicator.map(
      (c) =>
        [
          `${c.indicator}${c.category ? ` ${c.category}` : ''}, per sub-compartment ${c.perSubCompartment ? 'Yes' : 'No'}, cut-off ${c.cutoff} %`,
          c,
        ] as const,
    ),
  )('%s', (_label, c) => expectSubstanceContribution(model, method!, 'B22-NW', c, model.units));
  it('has every indicator case', () => {
    expect(byIndicator.length).toBe(11);
    expect(method).toBeDefined();
  });
});

describe('Synthetic golden: fixture B23', () => {
  const { model, cases } = loadFixture('b23');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );
});

describe('Synthetic golden: fixture B24', () => {
  const { model, cases } = loadFixture('b24');
  /** The database after an import: `grid` holds one value, whichever file it came from. */
  const withGrid = (value: number): LcaModel => ({
    ...model,
    libraries: model.libraries.map((l) => ({
      ...l,
      parameters: l.parameters.map((p) =>
        p.kind === 'input' && p.name === 'grid' ? { ...p, value } : p,
      ),
    })),
  });
  it.each([
    ['B24-A', 2],
    ['B24-skip', 2],
    ['B24-replace', 5],
  ] as const)('%s: grid = %d', (label, value) =>
    expectInventory(
      withGrid(value),
      cases.find((c) => c.experiment === label)!,
      model.units,
    ),
  );
});

describe('Synthetic golden: fixture B25', () => {
  const { model, cases, method } = loadFixture('b25');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );

  // The method lists B25-GW under B25-H and B25-E; it counts only in B25-E. Total, B25-P, B25-A,
  // B25-B of the Total row, from the reference results. Each process has its value in Total and in
  // its own column, and 0 elsewhere.
  it.each([
    ['Characterization', 'B25-GW', 'kg CO2 eq', [4.8, 2.8, 2, 0]],
    ['Damage assessment', 'B25-H', 'B25 h', [0, 0, 0, 0]],
    ['Damage assessment', 'B25-E', 'B25 e', [10.8, 2.8, 2, 6]],
    ['Normalization', 'B25-E', '', [1.08, 0.28, 0.2, 0.6]],
    ['Weighting', 'B25-E', 'Pt', [21.6, 5.6, 4, 12]],
    ['Single score', undefined, 'Pt', [21.6, 5.6, 4, 12]],
  ] as const)('process contribution, %s %s', (step, category, unit, [total, p, a, b]) => {
    const s = {
      ...setup(cases[0]!, model.libraries[0]!.name),
      method: { method: 'B25-M', nwSet: 'B25-NW' },
    };
    const t = processContributionTable(calculate(model, s, method), {
      step,
      ...(category !== undefined && { category }),
    });
    expect(t.header.indicator).toBe(step);
    expect(t.header.fields['Category']).toBe(category);
    expect(t.valueColumns).toEqual(['Total', 'B25-P', 'B25-A', 'B25-B']);
    const want: Record<string, readonly number[]> = {
      'Total of all processes': [total, p, a, b],
      'B25-P': [p, p, 0, 0],
      'B25-A': [a, 0, a, 0],
      'B25-B': [b, 0, 0, b],
    };
    expect(t.rows.map((r) => r.key[0]).sort()).toEqual(Object.keys(want).sort());
    for (const row of t.rows) {
      const name = row.key[0]!;
      expect(row.unit, name).toBe(unit);
      row.values.forEach((v, j) =>
        expect(v, `${name}, ${t.valueColumns[j]}`).toBeCloseTo(want[name]![j]!, 9),
      );
    }
  });

  it('damage, B25-GW only in the last damage category listed', () => {
    const s = {
      ...setup(cases[0]!, model.libraries[0]!.name),
      method: { method: 'B25-M', nwSet: 'B25-NW' },
    };
    const t = resultTables(calculate(model, s, method)).damage!;
    expect(t.rows.map((r) => [r.key[0], r.unit])).toEqual([
      ['B25-H', 'B25 h'],
      ['B25-E', 'B25 e'],
    ]);
    expect(t.rows[0]!.values[0]).toBe(0);
    expect(t.rows[1]!.values[0]).toBeCloseTo(10.8, 9);
  });
});

describe('Synthetic golden: fixture B26', () => {
  const { model, cases, method } = loadFixture('b26');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );

  // Each input's column holds that input and the electricity it uses, nothing else. The kWh rows
  // (3.6 MJ) are larger than the diagonal, which used to leave residues such as -1.2E-16.
  it("each input's column and network hold only what that input uses", () => {
    const c = cases.find((x) => x.product === 'B26-R')!;
    const r = calculate(
      model,
      { ...setup(c, 'EXAMPLE'), method: { method: method!.name } },
      method,
    );
    const nameOf = (j: number) => r.system.activities[j]!.product;
    const used = r.columns.map((col) => [
      col.name,
      [...col.scaling].flatMap((v, j) => (v === 0 ? [] : [nameOf(j)])),
    ]);
    expect(used).toEqual([
      ['Total', ['B26-R', 'B26-A', 'B26-B', 'B26-C', 'B26-E']],
      ['B26-R', ['B26-R']],
      ['B26-A', ['B26-A', 'B26-E']],
      ['B26-B', ['B26-B', 'B26-E']],
      ['B26-C', ['B26-C', 'B26-E']],
    ]);
    const boxes = r.columns.map((_, i) =>
      [...buildNetwork(r, i).nodes.values()].map((x) => x.product),
    );
    expect(boxes).toEqual(used.map(([, products]) => products));
  });
});

describe('Synthetic golden: next to an unused loop that uses exactly what it makes', () => {
  /** A copy of one of the fixture's processes that makes 1 kg of `name` from the given input. */
  const copy = (from: Process, name: string, inputName: string, amount: number): Process => ({
    ...from,
    name,
    products: [{ ...from.products[0]!, name, amount: 1, unit: 'kg', allocation: 100 }],
    technosphere: [{ section: 'materialsFuels', name: inputName, amount, unit: 'kg' }],
  });
  const LOOPS: readonly (readonly [string, (from: Process) => Process[], string])[] = [
    [
      'a process that uses all of its own output',
      (p) => [copy(p, 'Self', 'Self', 1)],
      'Not used by this setup: "Self" uses all it makes, so it has no result',
    ],
    [
      'two processes that use all of each other',
      (p) => [copy(p, 'Half', 'Double', 2), copy(p, 'Double', 'Half', 0.5)],
      'Not used by this setup: The loop of "Half", "Double" uses all it makes, so it has no result',
    ],
  ];
  for (const folder of ['b6-b13', 'b17']) {
    const { model, cases } = loadFixture(folder);
    const lib = model.libraries[0]!;
    for (const [label, loop, message] of LOOPS) {
      const added: LcaModel = {
        ...model,
        libraries: [{ ...lib, processes: [...lib.processes, ...loop(lib.processes[0]!)] }],
      };
      it.each(cases.map((c) => [`${folder}: 1 ${c.unit} ${c.product}`, c] as const))(
        `%s keeps its inventory next to ${label}`,
        (_label, c) => {
          expectInventory(added, c, model.units);
          const r = calculate(added, setup(c, lib.name), undefined);
          expect(
            r.diagnostics.filter((d) => d.code === 'singular').map((d) => [d.severity, d.message]),
          ).toEqual([['warning', message]]);
        },
      );
    }
  }
});

describe('Synthetic golden: fixture B27', () => {
  const { model, cases, method } = loadFixture('b27');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column',
    (_label, c) => expectInventory(model, c, model.units),
  );

  // The method lists B27-GW and B27-AC under two damage categories each. An impact category counts
  // in the last damage category that lists it. Normalisation and weighting are all 1.
  it('damage and single score, each impact category in the last damage category listed', () => {
    const s = {
      ...setup(cases[0]!, model.libraries[0]!.name),
      method: { method: 'B27-M', nwSet: 'B27-NW' },
    };
    const t = resultTables(calculate(model, s, method));
    expect(t.damage!.rows.map((r) => [r.key[0], r.unit, r.values[0]])).toEqual([
      ['B27-K', 'B27 k', 5],
      ['B27-T', 'B27 t', 200],
      ['B27-C', 'B27 c', 300],
    ]);
    const score = processContributionTable(calculate(model, s, method), { step: 'Single score' });
    expect([score.rows[0]!.unit, score.rows[0]!.values[0]]).toEqual(['Pt', 505]);
  });

  // The links that don't count are named, not dropped in silence.
  it('warns once for each impact category listed under two damage categories', () => {
    const s = { ...setup(cases[0]!, model.libraries[0]!.name), method: { method: 'B27-M' } };
    const warnings = (m: typeof method) =>
      calculate(model, s, m)
        .diagnostics.filter((d) => d.code === 'damage-counted-once')
        .map((d) => [d.severity, d.message]);
    expect(warnings(method)).toEqual([
      [
        'warning',
        '"B27-GW" is listed under "B27-K" and "B27-T". It counts only in "B27-T", the last one listed',
      ],
      [
        'warning',
        '"B27-AC" is listed under "B27-T" and "B27-C". It counts only in "B27-C", the last one listed',
      ],
    ]);
    expect(warnings({ ...method!, useDamage: false })).toEqual([]);
  });
});

describe("Network and Tree start at the column's result", () => {
  /** One made-up impact category: 1, 2, 3 … pt per kg for the model's air emissions in order. */
  const scoreMethod = (model: LcaModel): Method => {
    const substances = new Set(
      model.libraries.flatMap((l) =>
        l.processes.flatMap((p) => p.elementary.map((e) => e.substance)),
      ),
    );
    return {
      name: 'Made up',
      useDamage: false,
      useNormalization: false,
      useWeighting: false,
      useAddition: false,
      impactCategories: [
        {
          name: 'Score',
          unit: 'pt',
          factors: [...substances].map((substance, i) => ({
            compartment: 'air',
            subCompartment: '(unspecified)',
            substance,
            value: i + 1,
            unit: 'kg',
          })),
        },
      ],
      damageCategories: [],
      nwSets: [],
    };
  };
  /** [column, top of the tree] of each column, after checking it against the column's table value. */
  const tops = (r: ReturnType<typeof calculate>) =>
    r.columns.map((col, i) => {
      const net = buildNetwork(r, i);
      const tree = expandTree(net);
      const want = col.impacts!.characterization[0]!;
      expect(tree.cumulative[0], `${col.name}: tree`).toBeCloseTo(want, 12);
      expect(net.total[0], `${col.name}: network`).toBeCloseTo(want, 12);
      return [col.name, Number(tree.cumulative[0]!.toPrecision(6))] as const;
    });

  const EXPECTED: Record<string, Record<string, readonly (readonly [string, number])[]>> = {
    'b10-b11': {
      'B11-LC': [
        ['Total', 1.23],
        ['B11-A', 1.02],
        ['XP Electricity', 0.04],
        ['B11 waste', 0.17],
      ],
      'B11-P': [
        ['Total', 3],
        ['B11-P', 0],
        ['XP Material', 1],
        ['XP Material', 2],
      ],
    },
    'b6-b13': {
      'B7-LC': [
        ['Total', 5.9075],
        ['B7-A', 7],
        ['B7-DS', -1.0925],
      ],
    },
    // A product inside a loop: the result for the 1 kg asked for, not for the 1.11 kg it makes.
    b17: {
      'XL-U': [['XL-U', 2.22222]],
      'XL-S': [['XL-S', 1.11111]],
      'XL-P': [
        ['Total', 5.22222],
        ['XL-P', 3],
        ['XL-U', 2.22222],
      ],
    },
    b21: {
      'XW user': [
        ['Total', 0.556],
        ['XW user', 0.5],
        ['XW incineration', 0.056],
      ],
    },
  };

  for (const [folder, expected] of Object.entries(EXPECTED)) {
    const { model, cases } = loadFixture(folder);
    const method = scoreMethod(model);
    it.each(cases.map((c) => [`${folder}: ${c.product}`, c] as const))(
      '%s, every Analyze column',
      (_label, c) => {
        const r = calculate(
          model,
          { ...setup(c, model.libraries[0]!.name), method: { method: method.name } },
          method,
        );
        const got = tops(r);
        if (expected[c.product]) expect(got).toEqual(expected[c.product]);
      },
    );
  }

  it('B17: every Compare column, and an Analyze of several products under one Total', () => {
    const { model, cases } = loadFixture('b17');
    const method = scoreMethod(model);
    const [u, s, p] = ['XL-U', 'XL-S', 'XL-P'].map((n) => cases.find((c) => c.product === n)!);
    const base = { ...setup(u!, 'EXAMPLE'), method: { method: method.name } };
    const products = [u!, s!, p!].flatMap((c) => setup(c, 'EXAMPLE').products);
    const compared = calculate(model, { ...base, calculation: 'compare', products }, method);
    expect(tops(compared)).toEqual([
      ['XL-U', 2.22222],
      ['XL-S', 1.11111],
      ['XL-P', 5.22222],
    ]);
    const several = calculate(model, { ...base, products }, method);
    expect(tops(several)).toEqual([['Total', 8.55556]]);
    const tree = expandTree(buildNetwork(several, 0));
    expect(tree.product).toBe('Total');
    expect(tree.children.map((c) => c.product)).toEqual(['XL-U', 'XL-S', 'XL-P']);
  });

  it("the product's own column holds its direct emissions only, without inputs", () => {
    const { model, cases } = loadFixture('b17');
    const method = scoreMethod(model);
    const c = cases.find((x) => x.product === 'XL-P')!;
    const r = calculate(model, { ...setup(c, 'EXAMPLE'), method: { method: method.name } }, method);
    const net = buildNetwork(r, 1);
    expect(net.edges).toEqual([]);
    expect([...net.nodes.values()].map((n) => n.product)).toEqual(['XL-P']);
    expect(expandTree(net).children).toEqual([]);
  });
});

describe('Synthetic golden: fixture B28', () => {
  const { model, cases } = loadFixture('b28');
  const lib = model.libraries[0]!;
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (a part in pieces isn’t treated)',
    (_label, c) => expectInventory(model, c, model.units),
  );

  // The warning comes for the assembly alone too, not only for the life cycle.
  it.each(cases.map((c) => [c.product, c] as const))('%s warns once about the part', (_p, c) => {
    const { diagnostics } = calculate(model, setup(c, lib.name), undefined);
    expect(diagnostics.map((d) => [d.severity, d.item, d.message])).toEqual([
      ['warning', 'B28 AS', expect.stringMatching(/^Material "B28 chip" is in p, not a mass unit/)],
    ]);
  });

  it('a calculation that uses neither says nothing about it', () => {
    const plate = { ...cases[0]!, product: 'B28 plate', unit: 'kg' };
    const r = calculate(model, setup(plate, lib.name), undefined);
    expect(r.diagnostics).toEqual([]);
    expect(r.untypedMaterials).toEqual([]);
  });

  // The Checks list has the plate, not the chip, which no waste handling can process.
  it.each(cases.map((c) => [c.product, c] as const))(
    '%s: the plate is a material without a waste type',
    (_p, c) => {
      const table = untypedMaterialsTable(calculate(model, setup(c, lib.name), undefined));
      expect(table.rows.map((r) => r.key)).toEqual([['B28 plate', lib.name, 'B28 AS']]);
    },
  );

  it('a material with a waste type is not listed', () => {
    const typed = {
      ...model,
      libraries: [
        {
          ...lib,
          processes: lib.processes.map((p) => ({
            ...p,
            products: p.products.map((x) => ({ ...x, wasteType: 'Steel' })),
          })),
        },
      ],
    };
    expect(calculate(typed, setup(cases[1]!, lib.name), undefined).untypedMaterials).toEqual([]);
  });
});

describe('Synthetic golden: fixture B30', () => {
  const { model, cases } = loadFixture('b30');
  it.each(cases.map((c) => [c.experiment, c] as const))('%s', (_label, c) =>
    expectInventory(model, c, model.units),
  );

  it('names both when two processes provide the product, and says what to do', () => {
    const lib = model.libraries[0]!;
    const twin = lib.processes.find((p) => p.products[0]?.name === 'B30-P')!;
    const twice = {
      ...model,
      libraries: [{ ...lib, processes: [...lib.processes, { ...twin, name: 'Twin' }] }],
    };
    for (const product of ['B30-U', 'B30-P']) {
      let error: unknown;
      try {
        calculate(twice, setup({ ...cases[0]!, product }, lib.name), undefined);
      } catch (e) {
        error = e;
      }
      const found = (error as EngineError).diagnostics.filter((d) => d.severity === 'error');
      expect(found.map((d) => [d.code, d.message])).toEqual([
        [
          'ambiguous-provider',
          `Several items in "${lib.name}" provide "B30-P": the process "${twin.name}" and the process "Twin". Links go by product name, so give each its own name`,
        ],
      ]);
    }
  });
});

describe('Synthetic golden: fixture B29', () => {
  const { model, cases } = loadFixture('b29');
  it.each(cases.map((c) => [`${c.experiment}: 1 ${c.unit} ${c.product}`, c] as const))(
    '%s, inventory per Analyze column (3 × 33.3333333 %)',
    (_label, c) => expectInventory(model, c, model.units),
  );

  it.each(['B29-B1', 'B29-C1'])('%s is refused (3 × 33.3333 %, 3 × 33.33 %)', (product) => {
    let error: unknown;
    try {
      calculate(model, setup({ ...cases[0]!, product }, model.libraries[0]!.name), undefined);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EngineError);
    const errors = (error as EngineError).diagnostics.filter((d) => d.severity === 'error');
    expect(errors.map((d) => d.code)).toEqual(['allocation-sum']);
  });
});
