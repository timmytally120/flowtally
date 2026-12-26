import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseService } from './database';
import { seedFedeflFiles } from './mapping-service';
import { loadRules } from './repositories';

let dir: string;
let svc: DatabaseService;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-seed-'));
  svc = DatabaseService.open(path.join(dir, 'test.db'));
});
afterEach(() => {
  svc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const HEADER =
  'SourceListName,SourceFlowName,SourceFlowUUID,SourceFlowContext,SourceUnit,MatchCondition,' +
  'ConversionFactor,TargetFlowName,TargetFlowUUID,TargetFlowContext,TargetUnit,Mapper,Verifier,LastUpdated';

describe('seedFedeflFiles', () => {
  it('stores rules per file, counts bad rows, and reports non-mapping files as skipped', () => {
    const good = path.join(dir, 'tiny.csv');
    fs.writeFileSync(
      good,
      [
        HEADER,
        'openLCA,Lead,o-pb,Elementary flows/Emission to air/unspecified,kg,=,1,Lead,f-pb,Elementary flows/emission/air,kg,m,v,2020-01-01',
        'openLCA,Zinc,o-zn,Elementary flows/Emission to air/unspecified,kg,=,-2,Zinc,f-zn,Elementary flows/emission/air,kg,m,v,2020-01-01',
        'openLCA,,,,,,,,,,,,,',
      ].join('\n'),
    );
    const other = path.join(dir, 'flows.csv');
    fs.writeFileSync(other, 'Flowable,Context\nLead,air\nZinc,air\n');

    const first = seedFedeflFiles(svc.db, [good, other]);
    expect(first.files).toEqual([
      { file: 'tiny.csv', inserted: 1, updated: 0, kept: 0, skipped: 2 },
      { file: 'flows.csv', inserted: 0, updated: 0, kept: 0, skipped: 2 },
    ]);
    expect(loadRules(svc.db)).toHaveLength(1);
    expect(loadRules(svc.db)[0]).toMatchObject({ status: 'accepted', origin: 'fedefl:tiny.csv' });

    // A second load leaves the (reviewed) rule alone.
    expect(seedFedeflFiles(svc.db, [good]).files[0]).toMatchObject({ inserted: 0, kept: 1 });
  });
});
