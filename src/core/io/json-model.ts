/**
 * Reads a model and a method from plain JSON, in the engine's own shape (`LcaModel` and `Method`),
 * for scripts and experiments without a database. Fields that a calculation can do without may be
 * left out. Everything else is checked: a misspelt field, a wrong choice or a text where a number
 * belongs is an error that names its place, because the engine would otherwise calculate with
 * something missing. The format is described in `docs/import-formats.md`.
 */
import type { LcaModel, LibraryData } from '../engine/model';
import {
  createUnitTable,
  SECTION_COMPARTMENT,
  UNSPECIFIED,
  type DamageCategory,
  type ImpactCategory,
  type Method,
  type NwSet,
  type Parameter,
  type ParameterScope,
  type Process,
  type ProductStage,
  type Unit,
} from '../model';

/**
 * What a field holds. `amount` is a number or an expression; `other` is read by the caller or not
 * at all; a list is a fixed choice.
 */
type FieldType = 'text' | 'number' | 'amount' | 'flag' | 'other' | readonly string[];
type Shape = Readonly<Record<string, FieldType>>;
type Json = Readonly<Record<string, unknown>>;

const EXCHANGE = { amount: 'amount', unit: 'text', uncertainty: 'other', comment: 'text' } as const;

const SHAPES = {
  model: { description: 'text', units: 'other', libraries: 'other', databaseParameters: 'other' },
  unit: {
    name: 'text',
    factor: 'number',
    referenceUnit: 'text',
    quantity: 'text',
    metric: 'flag',
    calculate: 'flag',
    edit: 'flag',
  },
  library: { name: 'text', processes: 'other', stages: 'other', parameters: 'other' },
  process: {
    kind: ['unit', 'system'],
    categoryType: 'text',
    identifier: 'text',
    name: 'text',
    infrastructure: 'flag',
    metadata: 'other',
    externalDocuments: 'other',
    literatureReferences: 'other',
    products: 'other',
    wasteOutput: 'other',
    technosphere: 'other',
    elementary: 'other',
    wasteFractions: 'other',
    parameters: 'other',
  },
  product: {
    name: 'text',
    amount: 'amount',
    unit: 'text',
    allocation: 'amount',
    wasteType: 'text',
    category: 'text',
    comment: 'text',
  },
  wasteOutput: {
    kind: ['treatment', 'scenario'],
    name: 'text',
    amount: 'amount',
    unit: 'text',
    wasteType: 'text',
    category: 'text',
    comment: 'text',
  },
  technosphere: {
    section: ['avoidedProducts', 'materialsFuels', 'electricityHeat', 'wasteToTreatment'],
    name: 'text',
    provider: 'text',
    ...EXCHANGE,
  },
  elementary: {
    section: Object.keys(SECTION_COMPARTMENT),
    substance: 'text',
    subCompartment: 'text',
    flow: 'other',
    ...EXCHANGE,
  },
  wasteFraction: {
    section: ['separatedWaste', 'remainingWaste'],
    destination: 'text',
    wasteType: 'text',
    percentage: 'amount',
    comment: 'text',
  },
  input: {
    kind: ['input'],
    scope: ['process', 'project', 'database'],
    name: 'text',
    value: 'number',
    uncertainty: 'other',
    hidden: 'flag',
    comment: 'text',
  },
  calculated: {
    kind: ['calculated'],
    scope: ['process', 'project', 'database'],
    name: 'text',
    expression: 'text',
    hidden: 'flag',
    comment: 'text',
  },
  uncertainty: {
    distribution: ['undefined', 'lognormal', 'normal', 'triangle', 'uniform'],
    sd2: 'number',
    min: 'number',
    max: 'number',
  },
  stage: {
    stageType: ['assembly', 'life cycle', 'disposal scenario', 'disassembly', 'reuse'],
    status: 'text',
    products: 'other',
    lines: 'other',
    parameters: 'other',
    unverified: 'flag',
  },
  stageProduct: {
    name: 'text',
    amount: 'amount',
    unit: 'text',
    category: 'text',
    comment: 'text',
  },
  stageLine: {
    section: [
      'materialsAssemblies',
      'processes',
      'assembly',
      'referenceAssembly',
      'wasteOrDisposalScenario',
      'wasteScenarios',
      'disassemblies',
      'disposalScenarios',
      'reuses',
      'additionalLifeCycles',
    ],
    name: 'text',
    ...EXCHANGE,
  },
  method: {
    description: 'text',
    name: 'text',
    version: 'text',
    comment: 'text',
    category: 'text',
    useDamage: 'flag',
    useNormalization: 'flag',
    useWeighting: 'flag',
    useAddition: 'flag',
    weightingUnit: 'text',
    impactCategories: 'other',
    damageCategories: 'other',
    nwSets: 'other',
  },
  impactCategory: { name: 'text', unit: 'text', factors: 'other' },
  factor: {
    compartment: Object.values(SECTION_COMPARTMENT),
    subCompartment: 'text',
    substance: 'text',
    cas: 'text',
    value: 'number',
    unit: 'text',
    flow: 'other',
    location: 'text',
  },
  damageCategory: { name: 'text', unit: 'text', factors: 'other' },
  damageFactor: { impactCategory: 'text', factor: 'number', unitRatio: 'text' },
  nwSet: { name: 'text', level: ['damage', 'impact'], normalization: 'other', weighting: 'other' },
  nwValue: { category: 'text', value: 'number' },
} as const satisfies Record<string, Shape>;

/** What is wrong with a field's value, or undefined. */
function mistake(value: unknown, type: FieldType): string | undefined {
  if (type === 'other') return undefined;
  if (typeof type === 'object') {
    return typeof value === 'string' && type.includes(value)
      ? undefined
      : `Choose: ${type.join(', ')}`;
  }
  const isNumber = typeof value === 'number' && Number.isFinite(value);
  switch (type) {
    case 'text':
      return typeof value === 'string' ? undefined : 'It must be a text';
    case 'number':
      return isNumber ? undefined : 'It must be a number';
    case 'amount':
      return isNumber || (typeof value === 'string' && value.trim() !== '')
        ? undefined
        : 'It must be a number or an expression in quotes';
    case 'flag':
      return typeof value === 'boolean' ? undefined : 'It must be true or false, without quotes';
  }
}

/** The object at `where`, after checking its fields and that the required ones are there. */
function object(
  value: unknown,
  where: string,
  shapeName: keyof typeof SHAPES,
  required: readonly string[] = [],
): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${where}: expected an object`);
  }
  const shape: Shape = SHAPES[shapeName];
  for (const [field, content] of Object.entries(value)) {
    if (!Object.hasOwn(shape, field)) {
      const fields = Object.keys(shape).join(', ');
      throw new Error(`${where}: unknown field "${field}". Fields: ${fields}`);
    }
    const wrong = mistake(content, shape[field]!);
    if (wrong) throw new Error(`${where}: "${field}" is ${JSON.stringify(content)}. ${wrong}`);
  }
  const missing = required.filter((k) => !(k in value));
  if (missing.length > 0) throw new Error(`${where}: "${missing.join('", "')}" is missing`);
  return value as Json;
}

/** The objects of a list; an absent list is empty. */
function list<T>(value: unknown, where: string, read: (item: unknown, where: string) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${where}: expected a list`);
  return value.map((item, i) => read(item, `${where}[${i}]`));
}

/** The object, after checking the uncertainty it may have. */
function withUncertainty(o: Json, where: string): Json {
  if (o['uncertainty'] === undefined) return o;
  const at = `${where}, uncertainty`;
  const u = object(o['uncertainty'], at, 'uncertainty', ['distribution']);
  const needs: Record<string, string[]> = {
    lognormal: ['sd2'],
    normal: ['sd2'],
    triangle: ['min', 'max'],
    uniform: ['min', 'max'],
  };
  object(u, at, 'uncertainty', needs[u['distribution'] as string] ?? []);
  return o;
}

function readUnit(value: unknown, where: string): Unit {
  const o = object(value, where, 'unit', ['name', 'factor', 'referenceUnit', 'quantity']);
  return { metric: true, calculate: true, edit: false, ...o } as unknown as Unit;
}

/** Reads the parameters of one place, which may have the given scopes; the first is the default. */
function readParameter(...scopes: readonly [ParameterScope, ...ParameterScope[]]) {
  return (value: unknown, where: string): Parameter => {
    const calculated = typeof value === 'object' && value !== null && 'expression' in value;
    const o = calculated
      ? object(value, where, 'calculated', ['name'])
      : object(value, where, 'input', ['name']);
    if (!calculated && !('value' in o)) {
      throw new Error(`${where}: a parameter needs a "value" or an "expression"`);
    }
    const scope = o['scope'] as ParameterScope | undefined;
    if (scope !== undefined && !scopes.includes(scope)) {
      throw new Error(`${where}: a parameter here has the scope ${scopes.join(' or ')}`);
    }
    return {
      kind: calculated ? 'calculated' : 'input',
      scope: scopes[0],
      ...(!calculated && { hidden: false }),
      ...withUncertainty(o, where),
    } as unknown as Parameter;
  };
}

function readProcess(value: unknown, where: string): Process {
  const o = object(value, where, 'process', ['name']);
  const at = `${where} "${String(o['name'])}"`;
  const waste =
    o['wasteOutput'] === undefined
      ? undefined
      : object(o['wasteOutput'], `${at}, wasteOutput`, 'wasteOutput', [
          'kind',
          'name',
          'amount',
          'unit',
        ]);
  // The engine recognises a waste scenario by its category type.
  const scenario = waste?.['kind'] === 'scenario';
  const categoryType = scenario ? 'Waste scenario' : waste ? 'Waste treatment' : 'Material';
  if (o['categoryType'] !== undefined && scenario !== (o['categoryType'] === 'Waste scenario')) {
    throw new Error(
      `${at}: the category type "Waste scenario" and a waste output of the kind "scenario" go together`,
    );
  }
  return {
    kind: 'unit',
    categoryType,
    infrastructure: false,
    metadata: {},
    externalDocuments: [],
    literatureReferences: [],
    ...o,
    products: list(o['products'], `${at}, products`, (p, w) => ({
      allocation: 100,
      wasteType: '',
      category: '',
      ...object(p, w, 'product', ['name', 'amount', 'unit']),
    })),
    ...(waste && { wasteOutput: { wasteType: '', category: '', ...waste } }),
    technosphere: list(o['technosphere'], `${at}, technosphere`, (x, w) =>
      withUncertainty(object(x, w, 'technosphere', ['section', 'name', 'amount', 'unit']), w),
    ),
    elementary: list(o['elementary'], `${at}, elementary`, (x, w) => ({
      subCompartment: UNSPECIFIED,
      ...withUncertainty(object(x, w, 'elementary', ['section', 'substance', 'amount', 'unit']), w),
    })),
    wasteFractions: list(o['wasteFractions'], `${at}, wasteFractions`, (x, w) =>
      object(x, w, 'wasteFraction', ['section', 'destination', 'percentage']),
    ),
    parameters: list(o['parameters'], `${at}, parameters`, readParameter('process')),
  } as unknown as Process;
}

function readStage(value: unknown, where: string): ProductStage {
  const o = object(value, where, 'stage', ['stageType', 'products']);
  return {
    unverified: false,
    ...o,
    products: list(o['products'], `${where}, products`, (p, w) => ({
      category: '',
      ...object(p, w, 'stageProduct', ['name', 'amount', 'unit']),
    })),
    lines: list(o['lines'], `${where}, lines`, (x, w) =>
      withUncertainty(object(x, w, 'stageLine', ['section', 'name', 'amount', 'unit']), w),
    ),
    parameters: list(o['parameters'], `${where}, parameters`, readParameter('process')),
  } as unknown as ProductStage;
}

function readLibrary(value: unknown, where: string): LibraryData {
  const o = object(value, where, 'library', ['name']);
  return {
    name: String(o['name']),
    processes: list(o['processes'], `${where}, processes`, readProcess),
    stages: list(o['stages'], `${where}, stages`, readStage),
    parameters: list(o['parameters'], `${where}, parameters`, readParameter('project', 'database')),
  };
}

/** A parsed JSON file as an engine model. Throws an `Error` that names the place of a mistake. */
export function readJsonModel(json: unknown): LcaModel {
  const o = object(json, 'model', 'model', ['units', 'libraries']);
  return {
    units: createUnitTable(list(o['units'], 'units', readUnit)),
    libraries: list(o['libraries'], 'libraries', readLibrary),
    ...(o['databaseParameters'] !== undefined && {
      databaseParameters: list(
        o['databaseParameters'],
        'databaseParameters',
        readParameter('database'),
      ),
    }),
  };
}

function readCategory(value: unknown, where: string): ImpactCategory {
  const o = object(value, where, 'impactCategory', ['name', 'unit', 'factors']);
  return {
    ...o,
    factors: list(o['factors'], `${where} "${String(o['name'])}", factors`, (f, w) => ({
      subCompartment: UNSPECIFIED,
      ...object(f, w, 'factor', ['compartment', 'substance', 'value', 'unit']),
    })),
  } as unknown as ImpactCategory;
}

function readDamageCategory(value: unknown, where: string): DamageCategory {
  const o = object(value, where, 'damageCategory', ['name', 'unit', 'factors']);
  return {
    ...o,
    factors: list(o['factors'], `${where}, factors`, (f, w) =>
      object(f, w, 'damageFactor', ['impactCategory', 'factor']),
    ),
  } as unknown as DamageCategory;
}

/**
 * Reads a normalisation and weighting set for the categories it applies to. A category that isn't
 * one of them is an error; one without a value counts as 0 in the calculation.
 */
function readNwSet(level: NwSet['level'], categories: readonly { readonly name: string }[]) {
  const key = (name: string) => name.trim().toLowerCase();
  const known = new Set(categories.map((c) => key(c.name)));
  return (value: unknown, where: string): NwSet => {
    const o = object(value, where, 'nwSet', ['name', 'level']);
    if (o['level'] !== level) {
      const why =
        level === 'damage' ? 'the method uses damage assessment' : 'it has no damage assessment';
      throw new Error(`${where}: "level" must be "${level}", because ${why}`);
    }
    const values = (field: string) =>
      list(o[field], `${where}, ${field}`, (v, w) => {
        const entry = object(v, w, 'nwValue', ['category', 'value']);
        if (!known.has(key(entry['category'] as string))) {
          const names = categories.map((c) => c.name).join(', ');
          throw new Error(
            `${w}: "${entry['category'] as string}" is not ${level === 'damage' ? 'a damage' : 'an impact'} category of this method. Choose: ${names}`,
          );
        }
        return entry;
      });
    return {
      ...o,
      normalization: values('normalization'),
      weighting: values('weighting'),
    } as unknown as NwSet;
  };
}

/**
 * A parsed JSON file as a method: the method itself, or an object with it under `method`. A step is
 * used when its flag says so; without the flag, when the method has data for it.
 */
export function readJsonMethod(json: unknown): Method {
  const wrapped = typeof json === 'object' && json !== null && 'method' in json;
  const o = object(wrapped ? json.method : json, 'method', 'method', ['name', 'impactCategories']);
  const impactCategories = list(o['impactCategories'], 'impactCategories', readCategory);
  const damageCategories = list(o['damageCategories'], 'damageCategories', readDamageCategory);
  const useDamage = (o['useDamage'] as boolean | undefined) ?? damageCategories.length > 0;
  if (useDamage && damageCategories.length === 0) {
    throw new Error('method: "useDamage" is true, but the method has no damage categories');
  }
  const nwSets = list(
    o['nwSets'],
    'nwSets',
    useDamage ? readNwSet('damage', damageCategories) : readNwSet('impact', impactCategories),
  );
  const useWeighting = nwSets.some((s) => s.weighting.length > 0);
  return {
    useNormalization: nwSets.some((s) => s.normalization.length > 0),
    useWeighting,
    useAddition: useWeighting,
    ...o,
    useDamage,
    impactCategories,
    damageCategories,
    nwSets,
  } as unknown as Method;
}
