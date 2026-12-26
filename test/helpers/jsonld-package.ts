/** A small builder for openLCA JSON-LD test packages (schema 5): made-up data in, zip bytes out. */
import { writeFileSync } from 'node:fs';
import { buildZip } from '../../src/core/io/zip';

const MASS = 'prop-mass';
const AIR = 'Elementary flows/emission/air/unspecified';

const ref = (type: string, id: string, name: string, extra: object = {}): object => ({
  '@type': type,
  '@id': id,
  name,
  ...extra,
});

export interface PackageProcess {
  readonly id: string;
  /** The process and its product have the same name. */
  readonly name: string;
  /** Product amount, in `kg`; 1 by default. */
  readonly amount?: number;
  /** Emissions to air; a formula goes along with the number it gives. */
  readonly emissions: readonly {
    readonly flow: string;
    readonly amount: number;
    readonly unit?: string;
    readonly formula?: string;
  }[];
}

export interface PackageMethod {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly refUnit: string;
  readonly factors: readonly {
    readonly flow: string;
    readonly value: number;
    readonly unit: string;
  }[];
}

export interface PackageContent {
  readonly processes?: readonly PackageProcess[];
  readonly methods?: readonly PackageMethod[];
  /** Input parameters of the whole database, by name. */
  readonly parameters?: Readonly<Record<string, number>>;
}

const flowId = (name: string) => `f-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
const flowRef = (name: string, type: string): object =>
  ref('Flow', flowId(name), name, {
    flowType: type,
    category: type === 'ELEMENTARY_FLOW' ? AIR : 'Products',
  });
const amountOf = (unit: string): object => ({
  unit: ref('Unit', `u-${unit}`, unit),
  flowProperty: ref('FlowProperty', MASS, 'Mass'),
});

/** The package's entries (`{ path in the zip: JSON }`), with `kg` and `g` as units of mass. */
export function packageEntries(content: PackageContent): Record<string, unknown> {
  const { processes = [], methods = [], parameters = {} } = content;
  const entries: Record<string, unknown> = {
    'openlca.json': { schemaVersion: 5 },
    'unit_groups/ug-mass.json': {
      '@type': 'UnitGroup',
      '@id': 'ug-mass',
      name: 'Units of mass',
      defaultFlowProperty: ref('FlowProperty', MASS, 'Mass'),
      units: [
        { '@type': 'Unit', name: 'kg', conversionFactor: 1, isRefUnit: true },
        { '@type': 'Unit', name: 'g', conversionFactor: 0.001 },
      ],
    },
    [`flow_properties/${MASS}.json`]: {
      '@type': 'FlowProperty',
      '@id': MASS,
      name: 'Mass',
      flowPropertyType: 'PHYSICAL_QUANTITY',
      unitGroup: ref('UnitGroup', 'ug-mass', 'Units of mass'),
    },
  };
  const addFlow = (name: string, type: string) => {
    entries[`flows/${flowId(name)}.json`] = {
      ...flowRef(name, type),
      flowProperties: [
        {
          '@type': 'FlowPropertyFactor',
          isRefFlowProperty: true,
          flowProperty: ref('FlowProperty', MASS, 'Mass'),
          conversionFactor: 1,
        },
      ],
    };
  };
  for (const [name, value] of Object.entries(parameters)) {
    entries[`parameters/${name}.json`] = {
      '@type': 'Parameter',
      '@id': `par-${name}`,
      name,
      parameterScope: 'GLOBAL_SCOPE',
      isInputParameter: true,
      value,
    };
  }
  for (const p of processes) {
    addFlow(p.name, 'PRODUCT_FLOW');
    for (const e of p.emissions) addFlow(e.flow, 'ELEMENTARY_FLOW');
    entries[`processes/${p.id}.json`] = {
      '@type': 'Process',
      '@id': p.id,
      name: p.name,
      processType: 'UNIT_PROCESS',
      exchanges: [
        {
          '@type': 'Exchange',
          isInput: false,
          isQuantitativeReference: true,
          amount: p.amount ?? 1,
          flow: flowRef(p.name, 'PRODUCT_FLOW'),
          ...amountOf('kg'),
        },
        ...p.emissions.map((e) => ({
          '@type': 'Exchange',
          isInput: false,
          isQuantitativeReference: false,
          amount: e.amount,
          ...(e.formula !== undefined && { amountFormula: e.formula }),
          flow: flowRef(e.flow, 'ELEMENTARY_FLOW'),
          ...amountOf(e.unit ?? 'kg'),
        })),
      ],
    };
  }
  for (const m of methods) {
    for (const f of m.factors) addFlow(f.flow, 'ELEMENTARY_FLOW');
    entries[`lcia_categories/${m.id}-c.json`] = {
      '@type': 'ImpactCategory',
      '@id': `${m.id}-c`,
      name: m.category,
      refUnit: m.refUnit,
      impactFactors: m.factors.map((f) => ({
        '@type': 'ImpactFactor',
        value: f.value,
        flow: flowRef(f.flow, 'ELEMENTARY_FLOW'),
        ...amountOf(f.unit),
      })),
    };
    entries[`lcia_methods/${m.id}.json`] = {
      '@type': 'ImpactMethod',
      '@id': m.id,
      name: m.name,
      impactCategories: [ref('ImpactCategory', `${m.id}-c`, m.category)],
    };
  }
  return entries;
}

/** Writes the package to `file` and returns the path. */
export function writePackage(file: string, content: PackageContent): string {
  const entries = Object.entries(packageEntries(content));
  writeFileSync(file, buildZip(entries.map(([name, v]) => ({ name, data: JSON.stringify(v) }))));
  return file;
}
