/**
 * A tiny openLCA JSON-LD package (schema 5) for the import tests: two processes and five
 * flows, made-up numbers only. Against the demo method (`demo-db.ts`) its elementary flows fall
 * into each group of the wizard's mapping review:
 * - `Carbon dioxide` (air, unspecified) is characterised as written (matched);
 * - `Methane, fossil` has the synonym `Methane`, so the matcher suggests it (suggested);
 * - `CO2 (fossil emission)` has no CAS and no synonym: only a person can map it (unmatched).
 */
import { writeFileSync } from 'node:fs';
import { buildZip } from '../../src/core/io/zip';

export const MINI = {
  /** Default library name: the file name without extension. */
  steel: 'Mini steel production',
  power: 'Mini power generation',
  co2: 'Carbon dioxide',
  methane: 'Methane, fossil',
  unmatched: 'CO2 (fossil emission)',
  /** Exchanges of each elementary flow in the package. */
  uses: { co2: 1, methane: 1, unmatched: 2 },
} as const;

const MASS = 'prop-mass';
const ENERGY = 'prop-energy';
const AIR = 'Elementary flows/emission/air/unspecified';

const ref = (type: string, id: string, name: string, extra: object = {}): object => ({
  '@type': type,
  '@id': id,
  name,
  ...extra,
});

interface FlowSpec {
  id: string;
  name: string;
  type: 'ELEMENTARY_FLOW' | 'PRODUCT_FLOW';
  category: string;
  prop: string;
  cas?: string;
  synonyms?: string;
}

const FLOWS: FlowSpec[] = [
  { id: 'mini-f-steel', name: 'Mini steel', type: 'PRODUCT_FLOW', category: 'Metals', prop: MASS },
  {
    id: 'mini-f-power',
    name: 'Mini power',
    type: 'PRODUCT_FLOW',
    category: 'Energy',
    prop: ENERGY,
  },
  {
    id: 'mini-f-co2',
    name: MINI.co2,
    type: 'ELEMENTARY_FLOW',
    category: AIR,
    prop: MASS,
    cas: '124-38-9',
  },
  {
    id: 'mini-f-ch4',
    name: MINI.methane,
    type: 'ELEMENTARY_FLOW',
    category: AIR,
    prop: MASS,
    synonyms: 'Methane',
  },
  { id: 'mini-f-odd', name: MINI.unmatched, type: 'ELEMENTARY_FLOW', category: AIR, prop: MASS },
];

const flow = (id: string): FlowSpec => FLOWS.find((f) => f.id === id)!;

const exchange = (
  id: string,
  amount: number,
  o: { input?: boolean; qref?: boolean; provider?: string } = {},
): object => {
  const f = flow(id);
  return {
    '@type': 'Exchange',
    isInput: o.input ?? false,
    isAvoidedProduct: false,
    isQuantitativeReference: o.qref ?? false,
    amount,
    flow: ref('Flow', f.id, f.name, { flowType: f.type, category: f.category }),
    unit: ref('Unit', 'u', f.prop === ENERGY ? 'MJ' : 'kg'),
    flowProperty: ref('FlowProperty', f.prop, f.prop === ENERGY ? 'Energy' : 'Mass'),
    ...(o.provider && { defaultProvider: ref('Process', o.provider, 'provider') }),
  };
};

/** The package's entries: `{ path in the zip: JSON }`. */
export function miniPackageEntries(): Record<string, unknown> {
  const entries: Record<string, unknown> = {
    'openlca.json': { schemaVersion: 5 },
    'unit_groups/mini-ug-mass.json': {
      '@type': 'UnitGroup',
      '@id': 'mini-ug-mass',
      name: 'Units of mass',
      defaultFlowProperty: ref('FlowProperty', MASS, 'Mass'),
      units: [
        { '@type': 'Unit', name: 'kg', conversionFactor: 1, isRefUnit: true },
        { '@type': 'Unit', name: 'g', conversionFactor: 0.001 },
      ],
    },
    'unit_groups/mini-ug-energy.json': {
      '@type': 'UnitGroup',
      '@id': 'mini-ug-energy',
      name: 'Units of energy',
      defaultFlowProperty: ref('FlowProperty', ENERGY, 'Energy'),
      units: [
        { '@type': 'Unit', name: 'MJ', conversionFactor: 1, isRefUnit: true },
        { '@type': 'Unit', name: 'kWh', conversionFactor: 3.6 },
      ],
    },
    [`flow_properties/${MASS}.json`]: {
      '@type': 'FlowProperty',
      '@id': MASS,
      name: 'Mass',
      flowPropertyType: 'PHYSICAL_QUANTITY',
      unitGroup: ref('UnitGroup', 'mini-ug-mass', 'Units of mass'),
    },
    [`flow_properties/${ENERGY}.json`]: {
      '@type': 'FlowProperty',
      '@id': ENERGY,
      name: 'Energy',
      flowPropertyType: 'PHYSICAL_QUANTITY',
      unitGroup: ref('UnitGroup', 'mini-ug-energy', 'Units of energy'),
    },
  };
  for (const f of FLOWS) {
    entries[`flows/${f.id}.json`] = {
      '@type': 'Flow',
      '@id': f.id,
      name: f.name,
      category: f.category,
      flowType: f.type,
      ...(f.cas && { cas: f.cas }),
      ...(f.synonyms && { synonyms: f.synonyms }),
      flowProperties: [
        {
          '@type': 'FlowPropertyFactor',
          isRefFlowProperty: true,
          flowProperty: ref('FlowProperty', f.prop, f.prop === ENERGY ? 'Energy' : 'Mass'),
          conversionFactor: 1,
        },
      ],
    };
  }
  entries['processes/mini-p-power.json'] = {
    '@type': 'Process',
    '@id': 'mini-p-power',
    name: MINI.power,
    processType: 'UNIT_PROCESS',
    category: 'Energy',
    exchanges: [
      exchange('mini-f-power', 1, { qref: true }),
      exchange('mini-f-co2', 0.1),
      exchange('mini-f-odd', 0.05),
    ],
  };
  entries['processes/mini-p-steel.json'] = {
    '@type': 'Process',
    '@id': 'mini-p-steel',
    name: MINI.steel,
    processType: 'UNIT_PROCESS',
    category: 'Metals',
    exchanges: [
      exchange('mini-f-steel', 1, { qref: true }),
      exchange('mini-f-power', 2, { input: true, provider: 'mini-p-power' }),
      exchange('mini-f-odd', 1.5),
      exchange('mini-f-ch4', 0.01),
    ],
  };
  return entries;
}

export interface MiniOptions {
  /** The value of a global (database) parameter named `grid`; none by default. */
  readonly grid?: number;
}

/** The package as zip bytes. */
export function miniPackageZip(options: MiniOptions = {}): Buffer {
  const entries: Record<string, unknown> = { ...miniPackageEntries() };
  if (options.grid !== undefined) {
    entries['parameters/mini-grid.json'] = {
      '@type': 'Parameter',
      '@id': 'mini-grid',
      name: 'grid',
      parameterScope: 'GLOBAL_SCOPE',
      isInputParameter: true,
      value: options.grid,
    };
  }
  return Buffer.from(
    buildZip(
      Object.entries(entries).map(([name, v]) => ({
        name,
        data: JSON.stringify(v),
      })),
    ),
  );
}

/** Writes the package to `file` and returns the path. */
export function writeMiniPackage(file: string, options?: MiniOptions): string {
  writeFileSync(file, miniPackageZip(options));
  return file;
}

/** A catalog (for `FLOWTALLY_CATALOG`) with one direct entry served from `url`. */
export function miniCatalog(url: string, size: number): unknown {
  return {
    checkedOn: '2026-10-14',
    entries: [
      {
        id: 'mini-db',
        name: 'Mini open database',
        publisher: 'flowtally tests',
        version: '1.0',
        format: 'olca-jsonld',
        access: 'direct',
        landingUrl: 'https://example.org/mini-db',
        files: [{ name: 'mini-db.zip', url, size }],
        licence: {
          name: 'Test data licence',
          url: 'https://example.org/mini-db/licence',
          summary: 'Made-up data for tests. Use it for anything.',
          requiresAcceptance: true,
        },
      },
      {
        id: 'mini-login',
        name: 'Mini login-only database',
        publisher: 'flowtally tests',
        version: '1.0',
        format: 'ilcd',
        access: 'login',
        landingUrl: 'https://example.org/mini-login',
        files: [],
        licence: {
          name: 'Test terms',
          url: 'https://example.org/mini-login/terms',
          summary: 'Download it yourself after signing in.',
          requiresAcceptance: true,
        },
      },
    ],
  };
}
