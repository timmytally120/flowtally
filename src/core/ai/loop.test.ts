import { describe, expect, it } from 'vitest';
import { suggestSources } from '../../../test/helpers/fake-anthropic';
import { runAgent } from './loop';
import { taskMessage } from './prompts';
import {
  AiProviderError,
  ZERO_USAGE,
  type AiCheckedProposal,
  type AiCoverage,
  type AiDataPort,
  type AiProposalCheck,
  type AiProvider,
  type AiRunOptions,
  type AiSourceFlow,
  type AiTask,
  type AiToolCall,
  type AiToolResult,
  type AiTurnRequest,
  type AiTurnResponse,
  type AiUsage,
} from './types';

const USAGE: AiUsage = {
  inputTokens: 100,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

function turn(p: Partial<AiTurnResponse> = {}): AiTurnResponse {
  return {
    text: '',
    toolCalls: [],
    stopReason: 'end',
    providerContent: { blocks: [] },
    usage: USAGE,
    model: 'm-served',
    ...p,
  };
}

function call(name: string, input: unknown, id = `c-${name}`): AiToolCall {
  return { id, name, input };
}

type Script = (AiTurnResponse | Error | ((req: AiTurnRequest) => AiTurnResponse))[];

function fakeProvider(script: Script): AiProvider & { requests: AiTurnRequest[] } {
  const requests: AiTurnRequest[] = [];
  return {
    id: 'anthropic',
    requests,
    listModels: () => Promise.resolve([]),
    testKey: () => Promise.resolve(),
    runTurn: (req) => {
      // Snapshot the message list: the loop keeps appending to the same array.
      requests.push({ ...req, messages: [...req.messages] });
      const next = script[requests.length - 1];
      if (next === undefined) return Promise.reject(new Error('script exhausted'));
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(typeof next === 'function' ? next(req) : next);
    },
  };
}

const SRC: AiSourceFlow = {
  key: 'k1',
  list: 'ecoinvent',
  name: 'Carbon dioxide, fossil',
  context: 'air/low. pop.',
  unit: 'kg',
  uses: 3,
};

function checked(key: string, rationale = 'r'): AiCheckedProposal {
  const f = { list: 'm', name: 'CO2', context: 'air', unit: 'kg' };
  return {
    sourceKey: key,
    source: { ...f, name: key },
    target: f,
    factor: 1,
    condition: '=',
    confidence: 0.9,
    rationale,
  };
}

function fakePort(over: Partial<AiDataPort> = {}): AiDataPort & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    searchProcesses: (q, limit) => {
      calls.push(`sp:${q}:${limit}`);
      return Promise.resolve([
        { id: 7, library: 'L', name: 'Steel', products: ['steel'] },
        { id: 3, library: 'L', name: 'Iron', products: ['iron'] },
      ]);
    },
    searchSubstances: (q, o) => {
      calls.push(`ss:${q}:${o.within}:${o.limit}`);
      return Promise.resolve([
        { list: 'm', name: 'CO2', context: 'air', unit: 'kg', source: 'method' as const },
      ]);
    },
    getProcess: (id) => {
      calls.push(`gp:${id}`);
      return Promise.resolve({
        id,
        library: 'L',
        name: 'P',
        category: 'c',
        products: [],
        inputs: [],
        elementaryCount: 0,
      });
    },
    methodCoverage: (m, lib) => {
      calls.push(`mc:${m}:${lib}`);
      const cov: AiCoverage = {
        method: 'M',
        methodId: m,
        total: 1,
        covered: 0,
        uncovered: [SRC],
      };
      return Promise.resolve(cov);
    },
    checkProposals: (ps) =>
      Promise.resolve(
        ps.map((p): AiProposalCheck => ({
          sourceKey: p.sourceKey,
          ok: true,
          errors: [],
          proposal: checked(p.sourceKey, p.rationale),
        })),
      ),
    ...over,
  };
}

const SEARCH: AiTask = { feature: 'search', text: 'steel' };
const OPTS: AiRunOptions = { model: 'm-req' };

describe('runAgent', () => {
  it('answers without tools', async () => {
    const p = fakeProvider([turn({ text: 'Hello' })]);
    const out = await runAgent(p, fakePort(), SEARCH, OPTS);
    expect(out).toMatchObject({ status: 'ok', text: 'Hello', iterations: 1, model: 'm-served' });
    expect(out.usage.inputTokens).toBe(100);
    expect(req(p, 0).effort).toBe('low');
    expect(req(p, 0).maxTokens).toBe(16000);
    expect(req(p, 0).messages).toEqual([{ role: 'user', text: 'steel' }]);
  });

  it('uses medium effort outside search', async () => {
    const p = fakeProvider([turn()]);
    await runAgent(p, fakePort(), { feature: 'equivalents', process: {} as never }, OPTS);
    expect(req(p, 0).effort).toBe('medium');
  });

  it('round-trips tools and passes providerContent back unchanged', async () => {
    const content = { thinking: 'signed' };
    const calls = [
      call('search_processes', { query: ' steel ' }, 'a'),
      call('get_process', { process_id: 9 }, 'b'),
    ];
    const p = fakeProvider([
      turn({ stopReason: 'tool_use', toolCalls: calls, providerContent: content, text: 'x' }),
      turn({ text: 'Done [[process:7]]' }),
    ]);
    const port = fakePort();
    const steps: string[] = [];
    const out = await runAgent(p, port, SEARCH, { ...OPTS, onStep: (s) => steps.push(s.label) });
    expect(out.status).toBe('ok');
    expect(port.calls).toEqual(['sp:steel:20', 'gp:9']);
    const second = req(p, 1).messages;
    expect(second).toHaveLength(3);
    const asst = second[1];
    expect(asst?.role === 'assistant' && asst.providerContent).toBe(content);
    const results = resultsOf(p, 1);
    expect(results.map((r) => r.toolCallId)).toEqual(['a', 'b']);
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(out.processIds).toEqual([7, 3, 9]);
    expect(steps).toContain('Asking the model');
    expect(steps).toContain('Searching processes: "steel"');
    expect(steps).toContain('Reading process #9');
  });

  it('labels method searches and proposal checks', async () => {
    const p = fakeProvider([
      turn({
        stopReason: 'tool_use',
        toolCalls: [
          call('search_substances', { query: 'co2', within: 'method' }, 'a'),
          call('propose_mapping', { proposals: [] }, 'b'),
        ],
      }),
      turn(),
    ]);
    const steps: string[] = [];
    await runAgent(
      p,
      fakePort(),
      { feature: 'suggest', method: 'M', sources: [SRC] },
      { ...OPTS, onStep: (s) => steps.push(s.label) },
    );
    expect(steps).toContain(`Searching the method's flows: "co2"`);
    expect(steps).toContain('Checking 0 proposals');
  });

  it('stops on refusal without running tools', async () => {
    const p = fakeProvider([
      turn({ stopReason: 'refusal', refusal: 'No.', toolCalls: [call('search_processes', {})] }),
    ]);
    const port = fakePort();
    const out = await runAgent(p, port, SEARCH, OPTS);
    expect(out).toMatchObject({ status: 'refused', message: 'No.' });
    expect(port.calls).toEqual([]);
    const d = await runAgent(fakeProvider([turn({ stopReason: 'refusal' })]), port, SEARCH, OPTS);
    expect(d.message).toBe('The model declined this request.');
  });

  it('reports max_tokens as a limit and runs no tools', async () => {
    const port = fakePort();
    const p = fakeProvider([
      turn({
        stopReason: 'max_tokens',
        text: 'partial',
        toolCalls: [call('search_processes', { query: 'a' })],
      }),
    ]);
    const out = await runAgent(p, port, SEARCH, OPTS);
    expect(out).toMatchObject({ status: 'limit', text: 'partial' });
    expect(out.message).toBeTruthy();
    expect(port.calls).toEqual([]);
  });

  it('continues after pause', async () => {
    const content = { paused: true };
    const p = fakeProvider([
      turn({ stopReason: 'pause', providerContent: content }),
      turn({ text: 'after' }),
    ]);
    const out = await runAgent(p, fakePort(), SEARCH, OPTS);
    expect(out).toMatchObject({ status: 'ok', text: 'after', iterations: 2 });
    const asst = req(p, 1).messages[1];
    expect(asst?.role === 'assistant' && asst.providerContent).toBe(content);
  });

  it('stops at the iteration cap', async () => {
    const again = turn({
      stopReason: 'tool_use',
      toolCalls: [call('search_processes', { query: 'a' })],
    });
    const p = fakeProvider([again, again, again, again]);
    const out = await runAgent(p, fakePort(), SEARCH, { ...OPTS, maxIterations: 2 });
    expect(out).toMatchObject({ status: 'limit', iterations: 2 });
    expect(p.requests).toHaveLength(2);
  });

  it('stops at the token cap before the next turn', async () => {
    const again = turn({
      stopReason: 'tool_use',
      toolCalls: [call('search_processes', { query: 'a' })],
    });
    const p = fakeProvider([again, again]);
    const out = await runAgent(p, fakePort(), SEARCH, { ...OPTS, tokenCap: 110 });
    expect(out.status).toBe('limit');
    expect(out.iterations).toBe(1);
    expect(p.requests).toHaveLength(1);
  });

  it('is cancelled by an aborted signal', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const p = fakeProvider([turn()]);
    const out = await runAgent(p, fakePort(), SEARCH, { ...OPTS, signal: ctl.signal });
    expect(out.status).toBe('cancelled');
    expect(p.requests).toHaveLength(0);
  });

  it('is cancelled when the provider throws a cancelled error', async () => {
    const p = fakeProvider([new AiProviderError('cancelled', 'stopped')]);
    const out = await runAgent(p, fakePort(), SEARCH, OPTS);
    expect(out.status).toBe('cancelled');
    expect(out.usage).toEqual(ZERO_USAGE);
  });

  it('is cancelled when the signal aborts during a turn', async () => {
    const ctl = new AbortController();
    const p = fakeProvider([
      () => {
        ctl.abort();
        return turn({
          stopReason: 'tool_use',
          toolCalls: [call('search_processes', { query: 'a' })],
        });
      },
    ]);
    const port = fakePort();
    const out = await runAgent(p, port, SEARCH, { ...OPTS, signal: ctl.signal });
    expect(out.status).toBe('cancelled');
    expect(port.calls).toEqual([]);
  });

  it('reports other provider errors', async () => {
    const p = fakeProvider([new AiProviderError('auth', 'Key rejected.')]);
    const out = await runAgent(p, fakePort(), SEARCH, OPTS);
    expect(out).toMatchObject({ status: 'error', message: 'Key rejected.', model: 'm-req' });
  });

  it('returns invalid tool input and unknown tools as error results', async () => {
    const p = fakeProvider([
      turn({
        stopReason: 'tool_use',
        toolCalls: [
          call('search_processes', { query: '  ' }, 'a'),
          call('nope', {}, 'b'),
          call('propose_mapping', {}, 'c'),
          call('get_method_coverage', {}, 'd'),
        ],
      }),
      turn(),
    ]);
    const port = fakePort();
    await runAgent(p, port, SEARCH, OPTS);
    const results = resultsOf(p, 1);

    expect(results).toHaveLength(4);
    expect(results.every((r) => r.isError)).toBe(true);
    expect(port.calls).toEqual([]);
  });

  it('returns a port failure as an error result', async () => {
    const p = fakeProvider([
      turn({ stopReason: 'tool_use', toolCalls: [call('get_process', { process_id: 1 }, 'a')] }),
      turn({ text: 'ok' }),
    ]);
    const port = fakePort({ getProcess: () => Promise.reject(new Error('no such process')) });
    const out = await runAgent(p, port, SEARCH, OPTS);
    expect(out.status).toBe('ok');
    const results = resultsOf(p, 1);
    expect(results[0]).toMatchObject({
      isError: true,
      content: 'no such process',
    });
  });

  it('keeps the last ok proposal per source key and tells the model what failed', async () => {
    const proposal = (key: string, why: string): unknown => ({
      source_key: key,
      target: { list: null, name: 'CO2', context: 'air', unit: 'kg', uuid: null },
      factor: null,
      condition: '=',
      confidence: 0.8,
      rationale: why,
    });
    const port = fakePort({
      checkProposals: (ps) =>
        Promise.resolve(
          ps.map((x) =>
            x.sourceKey === 'bad'
              ? { sourceKey: 'bad', ok: false, errors: ['unknown target'] }
              : {
                  sourceKey: x.sourceKey,
                  ok: true,
                  errors: [],
                  proposal: checked(x.sourceKey, x.rationale),
                },
          ),
        ),
    });
    const p = fakeProvider([
      turn({
        stopReason: 'tool_use',
        toolCalls: [
          call(
            'propose_mapping',
            { proposals: [proposal('a', 'first'), proposal('bad', 'x')] },
            '1',
          ),
        ],
      }),
      turn({
        stopReason: 'tool_use',
        toolCalls: [call('propose_mapping', { proposals: [proposal('a', 'second')] }, '2')],
      }),
      turn({ text: 'done' }),
    ]);
    const out = await runAgent(p, port, { feature: 'suggest', method: 'M', sources: [SRC] }, OPTS);
    expect(out.proposals.map((x) => [x.sourceKey, x.rationale])).toEqual([['a', 'second']]);
    const results = resultsOf(p, 1);
    const content = results[0]?.content ?? '';
    expect(JSON.parse(content)).toEqual([
      { source_key: 'a', ok: true, errors: [] },
      { source_key: 'bad', ok: false, errors: ['unknown target'] },
    ]);
  });

  it('runs get_method_coverage for map-gaps with the task ids', async () => {
    const p = fakeProvider([
      turn({ stopReason: 'tool_use', toolCalls: [call('get_method_coverage', {})] }),
      turn({ text: 'ok' }),
    ]);
    const port = fakePort();
    await runAgent(p, port, { feature: 'map-gaps', methodId: 4, method: 'M', libraryId: 2 }, OPTS);
    expect(port.calls).toEqual(['mc:4:2']);
  });

  it('rejects tools outside the feature subset', async () => {
    const p = fakeProvider([
      turn({ stopReason: 'tool_use', toolCalls: [call('get_process', { process_id: 1 }, 'a')] }),
      turn(),
    ]);
    const port = fakePort();
    await runAgent(p, port, { feature: 'suggest', method: 'M', sources: [SRC] }, OPTS);
    expect(port.calls).toEqual([]);
  });

  it('truncates long tool results', async () => {
    const big = 'x'.repeat(30_000);
    const port = fakePort({
      searchProcesses: () => Promise.resolve([{ id: 1, library: 'L', name: big, products: [] }]),
    });
    const p = fakeProvider([
      turn({ stopReason: 'tool_use', toolCalls: [call('search_processes', { query: 'a' })] }),
      turn(),
    ]);
    await runAgent(p, port, SEARCH, OPTS);
    const results = resultsOf(p, 1);
    const content = results[0]?.content ?? '';
    expect(content.length).toBeLessThan(20_300);
    expect(content).toContain('truncated');
  });
});

describe('suggest task message', () => {
  it('is parseable by the fake server helper', () => {
    const task: AiTask = {
      feature: 'suggest',
      method: 'EF 3.1 [x]',
      sources: [SRC, { ...SRC, key: 'k2', name: 'Weird ] "name"', cas: '124-38-9' }],
    };
    const text = taskMessage(task);
    expect(text).toContain('EF 3.1 [x]');
    const got = suggestSources({ model: 'm', messages: [{ role: 'user', content: text }] });
    expect(got.map((g) => g.key)).toEqual(['k1', 'k2']);
    expect(got[1]?.name).toBe('Weird ] "name"');
  });
});

function req(p: { requests: AiTurnRequest[] }, i: number): AiTurnRequest {
  const r = p.requests[i];
  if (!r) throw new Error(`no request ${i}`);
  return r;
}

/** The tool results the loop sent in request `i` (the last user message). */
function resultsOf(p: { requests: AiTurnRequest[] }, i: number): readonly AiToolResult[] {
  const last = req(p, i).messages.at(-1);
  return last?.role === 'user' ? (last.toolResults ?? []) : [];
}
