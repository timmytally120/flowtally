import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildZip } from '../../core/io/zip';
import type { Unit } from '../../core/model';
import { DatabaseService } from './database';
import { importerFor } from '../../core/io/registry';
import { importIntoDatabase, planDestination } from './import-service';
import { templateSource } from './templates';
import {
  getLibraryId,
  listProcesses,
  loadFlow,
  loadProcess,
  loadUnitTable,
  saveUnits,
} from './repositories';

// The open-format path of the import service, with a tiny synthetic openLCA JSON-LD package.

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-import-open-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const unit = (name: string, factor: number, referenceUnit: string, quantity: string): Unit => ({
  name,
  factor,
  referenceUnit,
  quantity,
  metric: true,
  calculate: true,
  edit: false,
});

const ref = (type: string, id: string, name: string) => ({ '@type': type, '@id': id, name });

/** A package with kg and m2*a/ha*a units, one product, one land flow and one process. */
function writePackage(name: string, landAmount = 2): string {
  const entries: Record<string, unknown> = {
    'openlca.json': { schemaVersion: 5 },
    'unit_groups/ug-mass.json': {
      '@type': 'UnitGroup',
      '@id': 'ug-mass',
      name: 'Units of mass',
      defaultFlowProperty: ref('FlowProperty', 'fp-mass', 'Mass'),
      units: [{ '@type': 'Unit', name: 'kg', conversionFactor: 1, isRefUnit: true }],
    },
    'unit_groups/ug-land.json': {
      '@type': 'UnitGroup',
      '@id': 'ug-land',
      name: 'Units of area*time',
      defaultFlowProperty: ref('FlowProperty', 'fp-land', 'Area*time'),
      units: [
        { '@type': 'Unit', name: 'm2*a', conversionFactor: 1, isRefUnit: true },
        { '@type': 'Unit', name: 'ha*a', conversionFactor: 10000 },
      ],
    },
    'flow_properties/fp-mass.json': {
      '@type': 'FlowProperty',
      '@id': 'fp-mass',
      name: 'Mass',
      unitGroup: ref('UnitGroup', 'ug-mass', 'Units of mass'),
    },
    'flow_properties/fp-land.json': {
      '@type': 'FlowProperty',
      '@id': 'fp-land',
      name: 'Area*time',
      unitGroup: ref('UnitGroup', 'ug-land', 'Units of area*time'),
    },
    'flows/f-wheat.json': {
      '@type': 'Flow',
      '@id': 'f-wheat',
      name: 'Wheat',
      flowType: 'PRODUCT_FLOW',
      category: 'Crops',
      flowProperties: [
        {
          isRefFlowProperty: true,
          flowProperty: ref('FlowProperty', 'fp-mass', 'Mass'),
          conversionFactor: 1,
        },
      ],
    },
    'flows/f-occ.json': {
      '@type': 'Flow',
      '@id': 'f-occ',
      name: 'Occupation, arable',
      flowType: 'ELEMENTARY_FLOW',
      category: 'Elementary flows/resource/ground',
      flowProperties: [
        {
          isRefFlowProperty: true,
          flowProperty: ref('FlowProperty', 'fp-land', 'Area*time'),
          conversionFactor: 1,
        },
      ],
    },
    'processes/p-wheat.json': {
      '@type': 'Process',
      '@id': 'p-wheat',
      name: 'Wheat production',
      processType: 'UNIT_PROCESS',
      exchanges: [
        {
          internalId: 1,
          isInput: false,
          isQuantitativeReference: true,
          amount: 1,
          flow: { ...ref('Flow', 'f-wheat', 'Wheat'), flowType: 'PRODUCT_FLOW' },
          unit: { name: 'kg' },
        },
        {
          internalId: 2,
          isInput: true,
          amount: landAmount,
          flow: { ...ref('Flow', 'f-occ', 'Occupation, arable'), flowType: 'ELEMENTARY_FLOW' },
          unit: { name: 'ha*a' },
        },
      ],
    },
  };
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    buildZip(Object.entries(entries).map(([n, v]) => ({ name: n, data: JSON.stringify(v) }))),
  );
  return file;
}

describe('import service: open formats', () => {
  it('detects the format, names the library after the file and stores flows and processes', async () => {
    const out = await importIntoDatabase(svc.db, writePackage('Farm data.zip'));
    expect(out.summary.format).toBe('olca-jsonld');
    expect(out.library).toBe('Farm data');
    const lib = getLibraryId(svc.db, 'Farm data')!;
    const [item] = listProcesses(svc.db, lib);
    const p = loadProcess(svc.db, item!.id);
    expect(p.identifier).toBe('p-wheat');
    expect(p.elementary[0]).toMatchObject({
      section: 'resources',
      amount: 2,
      unit: 'ha*a',
      flow: { uuid: 'f-occ', context: 'Elementary flows/resource/ground' },
    });
    expect(loadFlow(svc.db, 'f-occ')).toMatchObject({ list: 'FEDEFL', compartment: 'raw' });
    const row = svc.db.prepare('SELECT format, library_id FROM imports').get() as {
      format: string;
      library_id: number;
    };
    expect(row).toEqual({ format: 'olca-jsonld', library_id: lib });
  });

  it('stores units against a known reference unit when theirs is an alias of it', async () => {
    saveUnits(svc.db, [unit('m2a', 1, 'm2a', 'Land use')]);
    await importIntoDatabase(svc.db, writePackage('a.zip'));
    const units = loadUnitTable(svc.db);
    expect(units.get('ha*a')).toMatchObject({
      factor: 10000,
      referenceUnit: 'm2a',
      quantity: 'Land use',
    });
    expect(units.get('m2*a')).toMatchObject({ factor: 1, referenceUnit: 'm2a' });
  });

  it('replaces processes by identifier on re-import', async () => {
    await importIntoDatabase(svc.db, writePackage('farm.zip', 2));
    await importIntoDatabase(svc.db, writePackage('farm.zip', 5));
    const lib = getLibraryId(svc.db, 'farm')!;
    const items = listProcesses(svc.db, lib);
    expect(items).toHaveLength(1);
    expect(loadProcess(svc.db, items[0]!.id).elementary[0]!.amount).toBe(5);
  });

  it('refuses a second import while one is running, and stores nothing when cancelled', async () => {
    const file = writePackage('busy.zip');
    const first = importIntoDatabase(svc.db, file);
    await expect(importIntoDatabase(svc.db, file)).rejects.toThrow(/in progress/);
    await first;

    const abort = new AbortController();
    abort.abort();
    await expect(
      importIntoDatabase(svc.db, writePackage('cancelled.zip'), { signal: abort.signal }),
    ).rejects.toThrow(/cancelled/i);
    expect(getLibraryId(svc.db, 'cancelled')).toBeUndefined();
    expect(svc.db.inTransaction).toBe(false);
  });

  it('asks for units before a template or EcoSpold file, not before a package with unit groups ', async () => {
    const template = templateSource(path.resolve(__dirname, '../../../resources'), 'process');
    const plan = () => planDestination(svc.db, template, importerFor('process-template'));
    expect(plan().blockers).toEqual([expect.stringContaining('unit groups first') as string]);
    expect(planDestination(svc.db, template, importerFor('ecospold2')).blockers).toHaveLength(1);
    const pkg = writePackage('units.zip');
    expect(planDestination(svc.db, pkg, importerFor('olca-jsonld')).blockers).toEqual([]);
    // The package brings the units its processes use, so it imports without unit warnings.
    const out = await importIntoDatabase(svc.db, pkg);
    expect(out.summary.diagnosticCounts['unknown-unit']).toBeUndefined();
    expect(plan().blockers).toEqual([]);
  });

  it('rejects files no importer recognises', async () => {
    const file = path.join(dir, 'notes.bin');
    fs.writeFileSync(file, 'nothing to see here');
    await expect(importIntoDatabase(svc.db, file)).rejects.toThrow(/Unrecognised file format/);
  });
});
