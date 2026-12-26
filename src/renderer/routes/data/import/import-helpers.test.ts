import { describe, expect, it } from 'vitest';
import type { LibraryInfo, ReviewRow } from '../../../../shared/dto';
import {
  acceptAllSuggestions,
  aiProposalDetails,
  aiSuggestKeys,
  applyDecision,
  isAiProposal,
  buildCommitRequest,
  codeRows,
  countEntries,
  countLabel,
  countPhrase,
  detailLabel,
  defaultDestination,
  defaultGroup,
  filterRows,
  formatBytes,
  formatText,
  makeDecision,
  parseFactor,
  replacementNotice,
  resolveDestination,
  storedRows,
  ruleBadgeText,
  shouldStartPreset,
  stepAfterPreview,
  stepForSession,
  undoDecision,
} from './import-helpers';

const flow = { list: 'x', name: 'Carbon dioxide', context: 'air', unit: 'kg' };
const row = (key: string, group: ReviewRow['group'], name = 'CO2'): ReviewRow => ({
  key,
  source: { ...flow, name },
  uses: 1,
  outcome: group === 'matched' ? 'direct' : 'unmapped',
  group,
});
const lib = (name: string, processes: number): LibraryInfo => ({
  id: 1,
  name,
  kind: 'library',
  editable: false,
  counts: { processes, stages: 0, setups: 0, methods: 0 },
});

describe('labels', () => {
  it('maps known keys and keeps unknown ones', () => {
    expect(countLabel('productStage')).toBe('Product stages');
    expect(countLabel('mystery')).toBe('mystery');
    // Every importer counts single parameters.
    expect(countLabel('parameters')).toBe('Parameters');
    expect(countPhrase('flow', 3)).toBe('3 elementary flows');
    expect(countPhrase('process', 1)).toBe('1 process');
    expect(countPhrase('calculationSetup', 1200)).toBe('1,200 calculation setups');
    expect(countPhrase('mystery', 2)).toBe('2 mystery');
    expect(detailLabel('schemaVersion')).toBe('Schema version');
    expect(detailLabel('lciamethod')).toBe('LCIA methods');
    expect(detailLabel('mystery')).toBe('mystery');
    expect(countEntries({ unit: 3, process: 2, zero: 0, mystery: 1 }).map((e) => e.label)).toEqual([
      'Processes',
      'Units',
      'mystery',
    ]);
  });
  it('formats sizes and formats', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatText({ formatLabel: 'ILCD', confidence: 'likely' })).toBe(
      'ILCD (detected as likely)',
    );
    expect(formatText({ formatLabel: 'ILCD', confidence: 'certain' })).toBe('ILCD');
  });
});

describe('steps', () => {
  it('chooses the step for a session', () => {
    expect(stepForSession(undefined)).toBe('file');
    expect(stepForSession({ phase: 'reading' }, 'mapping')).toBe('preview');
    expect(stepForSession({ phase: 'ready' })).toBe('preview');
    expect(stepForSession({ phase: 'ready' }, 'destination')).toBe('destination');
    expect(stepForSession({ phase: 'ready' }, 'done')).toBe('preview');
    expect(stepForSession({ phase: 'saving' }, 'mapping')).toBe('done');
    expect(stepForSession({ phase: 'failed' })).toBe('done');
    expect(stepAfterPreview({ flows: 0 })).toBe('destination');
    expect(stepAfterPreview({ flows: 4 })).toBe('mapping');
  });
});

describe('mapping decisions', () => {
  it('shows badges', () => {
    expect(ruleBadgeText({ via: 'same' })).toBe('same flow');
    expect(ruleBadgeText({ via: 'uuid' })).toBe('same UUID');
    expect(ruleBadgeText({ via: 'rule', ruleOrigin: 'user' })).toBe('rule · user');
    expect(ruleBadgeText({ via: 'hub', ruleOrigin: 'fedefl:1.0' })).toBe('via FEDEFL · fedefl:1.0');
  });
  it('applies, replaces and undoes', () => {
    let d = applyDecision([], makeDecision('a', 'reject'));
    d = applyDecision(d, makeDecision('a', 'accept', flow, 2));
    expect(d).toEqual([{ key: 'a', action: 'accept', target: flow, factor: 2 }]);
    expect(undoDecision(d, 'a')).toEqual([]);
  });
  it('accepts all undecided suggestions', () => {
    const rows = [row('a', 'suggested'), row('b', 'suggested'), row('c', 'unmatched')];
    const d = acceptAllSuggestions(rows, [makeDecision('a', 'reject')]);
    expect(d.map((x) => `${x.key}:${x.action}`)).toEqual(['a:reject', 'b:accept']);
  });
  it('filters by group and name', () => {
    const rows = [row('a', 'suggested', 'Methane'), row('b', 'suggested', 'Ethane')];
    expect(filterRows(rows, 'suggested', 'xyz').length).toBe(0);
    expect(filterRows(rows, 'suggested', 'METH').map((r) => r.key)).toEqual(['a']);
    expect(filterRows(rows, 'matched', '')).toEqual([]);
  });
  it('picks the first tab and parses factors', () => {
    expect(defaultGroup({ suggested: 0, unmatched: 2, matched: 5 })).toBe('unmatched');
    expect(defaultGroup({ suggested: 0, unmatched: 0, matched: 5 })).toBe('matched');
    expect(parseFactor('')).toBeUndefined();
    expect(parseFactor('0,5')).toBe(0.5);
    expect(parseFactor('abc')).toBeNull();
    expect(parseFactor('-1')).toBeNull();
  });
});

describe('AI suggestions', () => {
  const aiRow = (over: Partial<NonNullable<ReviewRow['proposal']>> = {}): ReviewRow => ({
    ...row('k', 'suggested'),
    source: { ...flow, context: 'Air/high pop.', unit: 'kg' },
    proposal: {
      target: { ...flow, context: 'air/unspecified', unit: 'm3' },
      factor: 0.001,
      origin: 'ai',
      confidence: 0.8,
      condition: '~',
      ...over,
    },
  });
  it('takes unmatched keys in order, up to the limit', () => {
    const rows = [row('a', 'unmatched'), row('b', 'suggested'), row('c', 'unmatched')];
    expect(aiSuggestKeys(rows)).toEqual(['a', 'c']);
    expect(aiSuggestKeys(rows, 1)).toEqual(['a']);
    const many = Array.from({ length: 40 }, (_, i) => row(`k${i}`, 'unmatched'));
    expect(aiSuggestKeys(many)).toHaveLength(25);
  });
  it('recognises assistant proposals', () => {
    expect(isAiProposal(aiRow())).toBe(true);
    expect(isAiProposal(aiRow({ origin: 'auto:name' }))).toBe(false);
    expect(isAiProposal(row('a', 'unmatched'))).toBe(false);
  });
  it('describes what differs from the source', () => {
    expect(aiProposalDetails(aiRow())).toEqual({
      confidencePct: 80,
      proxy: true,
      factorText: '× 0.001',
      unitChange: 'kg → m3',
      contextChange: 'Air/high pop. → air/unspecified',
    });
    const same = aiRow({ factor: 1, condition: '=', target: { ...flow, context: 'air' } });
    expect(aiProposalDetails({ ...same, source: { ...flow } })).toEqual({
      confidencePct: 80,
      proxy: false,
    });
    const otherList = aiRow({ target: { ...flow, list: 'FEDEFL', context: 'emission/air' } });
    expect(aiProposalDetails(otherList).contextChange).toBeUndefined();
  });
});

describe('destination', () => {
  const preview = { library: { name: 'Pack', kind: 'library' as const } };
  it('defaults to an existing library of the same name', () => {
    expect(defaultDestination(preview, [lib('Pack', 3)]).mode).toBe('existing');
    expect(defaultDestination(preview, [lib('Other', 3)]).mode).toBe('new');
  });
  it('resolves a new name that exists to that library, keeping its kind', () => {
    const libs = [lib('Pack', 3), lib('Empty', 0)];
    const choice = { mode: 'new' as const, name: ' Pack ', kind: 'project' as const, library: '' };
    const r = resolveDestination(preview, libs, choice);
    expect(r.existing?.name).toBe('Pack');
    expect(r.destination).toEqual({ name: 'Pack', kind: 'library' });
    expect(
      resolveDestination(preview, libs, { ...choice, name: 'Fresh' }).existing,
    ).toBeUndefined();
    expect(resolveDestination(preview, libs, { ...choice, name: 'Fresh' }).destination).toEqual({
      name: 'Fresh',
      kind: 'project',
    });
    expect(resolveDestination(preview, libs, { ...choice, name: ' ' }).destination).toBeUndefined();
  });
  it('says what an import into an existing library replaces', () => {
    expect(replacementNotice(undefined)).toBeUndefined();
    expect(replacementNotice({ exists: false, groups: [], total: 0 })).toBeUndefined();
    const none = replacementNotice({ exists: true, groups: [], total: 0 });
    expect(none?.tone).toBe('none');
    expect(`${none?.lead}X${none?.rest}`).toBe(
      'Nothing in X is replaced; everything in the file is added.',
    );
    // The file's database parameters are asked about below the notice.
    expect(replacementNotice({ exists: true, groups: [], total: 0 }, true)?.rest).toBe(
      ' is replaced.',
    );
    const n = replacementNotice({
      exists: true,
      total: 9,
      groups: [
        { kind: 'process', by: 'identifier', count: 2, names: ['A', 'B'] },
        { kind: 'process', by: 'name', count: 1, names: ['Steel sheet, at plant'] },
        { kind: 'productStage', by: 'name', count: 1, names: ['Bottle'] },
        { kind: 'calculationSetup', by: 'name', count: 1, names: ['Analysis'] },
        { kind: 'parameters', by: 'name', count: 6, names: ['a', 'b', 'c', 'd', 'e'] },
      ],
    });
    expect(n?.tone).toBe('replace');
    expect(`${n?.lead}X${n?.rest}`).toBe('Importing into X replaces 9 items already there:');
    expect(n?.items).toEqual([
      '2 processes with the same identifier (A, B)',
      '1 process matched by name (Steel sheet, at plant)',
      '1 product stage with the same first product (Bottle)',
      '1 calculation setup (Analysis)',
      '6 parameters (a, b, c, d, e, …)',
    ]);
    expect(n?.footer).toBe("The rest is added. An import can't be undone.");
    const one = replacementNotice({
      exists: true,
      total: 1,
      groups: [{ kind: 'method', by: 'name', count: 1, names: ['M'] }],
    });
    expect(one?.rest).toBe(' replaces 1 item already there:');
  });
  it('lists stored counts with what they replaced', () => {
    expect(storedRows({ process: 3, flow: 2, method: 0 }, { process: 1 })).toEqual([
      { key: 'process', label: 'Processes', count: 3, replaced: 1 },
      { key: 'flow', label: 'Elementary flows', count: 2, replaced: 0 },
    ]);
  });
  it('builds the commit request', () => {
    const d = [makeDecision('a', 'accept')];
    expect(buildCommitRequest('s1', { name: 'N', kind: 'project' }, d)).toEqual({
      sessionId: 's1',
      library: { name: 'N', kind: 'project' },
      decisions: d,
    });
    expect(
      buildCommitRequest('s1', { name: 'N', kind: 'project' }, d, ['grid'])
        .replaceDatabaseParameters,
    ).toEqual(['grid']);
  });
});

describe('diagnostic codes', () => {
  it('lists counts with severity', () => {
    expect(codeRows({ a: 2, b: 5, c: 0 }, [{ code: 'a', severity: 'warning' }])).toEqual([
      { code: 'b', severity: 'info', count: 5 },
      { code: 'a', severity: 'warning', count: 2 },
    ]);
  });
});

describe('preset path', () => {
  it('resumes only a working session for the same file', () => {
    expect(shouldStartPreset(undefined, 'a')).toBe(true);
    expect(shouldStartPreset({ path: 'b', phase: 'ready' }, 'a')).toBe(true);
    expect(shouldStartPreset({ path: 'a', phase: 'reading' }, 'a')).toBe(false);
    expect(shouldStartPreset({ path: 'a', phase: 'ready' }, 'a')).toBe(false);
    expect(shouldStartPreset({ path: 'a', phase: 'saving' }, 'a')).toBe(false);
    expect(shouldStartPreset({ path: 'a', phase: 'done' }, 'a')).toBe(true);
    expect(shouldStartPreset({ path: 'a', phase: 'failed' }, 'a')).toBe(true);
  });
});
