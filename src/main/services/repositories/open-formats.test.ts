import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MappingRule } from '../../../core/mapping/types';
import type { ElementaryFlow, Method, Process } from '../../../core/model';
import { DatabaseService } from '../database';
import {
  countFlows,
  loadFlow,
  loadMethod,
  loadProcess,
  loadRules,
  saveFlows,
  saveMethod,
  saveProcess,
  saveRules,
  searchFlows,
  setRuleStatus,
  upsertLibrary,
  getMethodId,
} from './index';

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-open-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});

afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const co2: ElementaryFlow = {
  uuid: 'b6f010fb-a764-3063-af2d-bcb8309a97b7',
  list: 'FEDEFL',
  name: 'Carbon dioxide',
  compartment: 'air',
  subCompartment: '(unspecified)',
  context: 'Elementary flows/emission/air',
  unit: 'kg',
  cas: '124-38-9',
  formula: 'CO2',
  synonyms: ['carbonic acid gas', 'CO2'],
};

describe('flows', () => {
  it('stores, updates by UUID and finds flows by name, synonym and CAS', () => {
    saveFlows(svc.db, [co2, { ...co2, uuid: 'u2', name: 'Methane', cas: '74-82-8', synonyms: [] }]);
    expect(loadFlow(svc.db, co2.uuid)).toEqual(co2);
    saveFlows(svc.db, [{ ...co2, synonyms: ['dry ice gas'] }]);
    expect(countFlows(svc.db)).toBe(2);
    expect(loadFlow(svc.db, co2.uuid)?.synonyms).toEqual(['dry ice gas']);
    expect(searchFlows(svc.db, 'dry ice').map((f) => f.uuid)).toEqual([co2.uuid]);
    expect(searchFlows(svc.db, '74-82-8').map((f) => f.name)).toEqual(['Methane']);
    expect(searchFlows(svc.db, 'carbonic')).toEqual([]);
  });
});

describe('flow references on exchanges and CFs', () => {
  it('round-trips provider ids, flow refs, CF locations and the method version', () => {
    const lib = upsertLibrary(svc.db, { name: 'USLCI', kind: 'library' });
    const p: Process = {
      kind: 'unit',
      categoryType: 'Material',
      identifier: 'p-1',
      name: 'Widget production',
      infrastructure: false,
      metadata: {},
      externalDocuments: [],
      literatureReferences: [],
      products: [
        {
          name: 'Widget',
          amount: 1,
          unit: 'kg',
          allocation: 100,
          wasteType: 'not defined',
          category: '',
        },
      ],
      technosphere: [
        { section: 'materialsFuels', name: 'Steel', amount: 2, unit: 'kg', provider: 'p-2' },
      ],
      elementary: [
        {
          section: 'emissionsToAir',
          substance: 'Carbon dioxide',
          subCompartment: '(unspecified)',
          amount: 0.5,
          unit: 'kg',
          flow: { uuid: co2.uuid, context: co2.context },
        },
      ],
      wasteFractions: [],
      parameters: [],
    };
    expect(loadProcess(svc.db, saveProcess(svc.db, lib, p))).toEqual(p);

    const m: Method = {
      name: 'EF 3.1',
      version: '00.00.037',
      useDamage: false,
      useNormalization: false,
      useWeighting: false,
      useAddition: false,
      impactCategories: [
        {
          name: 'Climate change',
          unit: 'kg CO2 eq',
          factors: [
            {
              compartment: 'air',
              subCompartment: '(unspecified)',
              substance: 'Carbon dioxide',
              value: 1,
              unit: 'kg',
              flow: { uuid: co2.uuid, context: co2.context },
              location: 'FR',
            },
          ],
        },
      ],
      damageCategories: [],
      nwSets: [],
    };
    saveMethod(svc.db, lib, m);
    expect(loadMethod(svc.db, getMethodId(svc.db, lib, 'EF 3.1')!)).toEqual(m);
  });
});

const rule = (p: Partial<MappingRule> = {}): MappingRule => ({
  sourceListName: 'Flowtally',
  sourceFlowName: 'Carbon dioxide, fossil',
  sourceFlowContext: 'Air/(unspecified)',
  sourceUnit: 'kg',
  matchCondition: '=',
  conversionFactor: 1,
  targetFlowName: 'Carbon dioxide',
  targetFlowUuid: co2.uuid,
  targetFlowContext: 'emission/air',
  targetUnit: 'kg',
  targetListName: 'FEDEFL',
  status: 'proposed',
  origin: 'auto:name',
  confidence: 0.9,
  ...p,
});

describe('mapping rules', () => {
  it('inserts, keeps reviewed rules on re-seed, and records review decisions', () => {
    expect(saveRules(svc.db, [rule()])).toEqual({ inserted: 1, updated: 0, kept: 0 });
    // Same pair, different case: still the same rule, updated while unreviewed.
    const again = rule({ sourceFlowName: 'CARBON DIOXIDE, FOSSIL', confidence: 0.8 });
    expect(saveRules(svc.db, [again])).toEqual({ inserted: 0, updated: 1, kept: 0 });
    const [stored] = loadRules(svc.db);
    expect(stored).toMatchObject({ confidence: 0.8, status: 'proposed', origin: 'auto:name' });

    setRuleStatus(svc.db, stored!.id!, 'accepted', 'me');
    expect(saveRules(svc.db, [rule({ confidence: 0.1 })])).toEqual({
      inserted: 0,
      updated: 0,
      kept: 1,
    });
    expect(loadRules(svc.db)[0]).toMatchObject({ status: 'accepted', verifier: 'me' });
    expect(saveRules(svc.db, [rule({ confidence: 0.1 })], 'always').updated).toBe(1);

    saveRules(svc.db, [
      rule({ targetFlowName: 'CO2', targetFlowUuid: 'x', origin: 'fedefl:a.csv' }),
    ]);
    expect(loadRules(svc.db, { originPrefix: 'fedefl:' })).toHaveLength(1);
    expect(loadRules(svc.db, { statuses: ['accepted'] })).toHaveLength(0);
    expect(loadRules(svc.db, { statuses: ['proposed'] })).toHaveLength(2);
    expect(() => setRuleStatus(svc.db, 999, 'rejected')).toThrow(/No mapping rule/);
  });
});
