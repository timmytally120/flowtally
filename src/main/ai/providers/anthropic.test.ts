import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiMessage, AiTurnRequest } from '../../../core/ai/types';
import { AiProviderError } from '../../../core/ai/types';
import {
  FAKE_KEY,
  startFakeAnthropic,
  text,
  toolUse,
  type FakeAnthropic,
} from '../../../../test/helpers/fake-anthropic';
import { AnthropicProvider } from './anthropic';
import { ANTHROPIC_MODELS } from './anthropic-models';

let fake: FakeAnthropic;
beforeAll(async () => {
  fake = await startFakeAnthropic();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.requests.length = 0;
  fake.setResponder(() => ({ content: [text('Done.')] }));
});

const provider = (over: { apiKey?: string; baseURL?: string } = {}) =>
  new AnthropicProvider({ apiKey: FAKE_KEY, baseURL: fake.url, maxRetries: 0, ...over });

const request = (over: Partial<AiTurnRequest> = {}): AiTurnRequest => ({
  model: 'claude-opus-5-5',
  system: 'You are a helper.',
  tools: [
    {
      name: 'search_processes',
      description: 'Find processes.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    },
  ],
  messages: [{ role: 'user', text: 'Find steel.' }],
  effort: 'medium',
  maxTokens: 2000,
  ...over,
});

const kindOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AiProviderError);
    return (e as AiProviderError).kind;
  }
  return 'none';
};

describe('runTurn request shape', () => {
  it('sends caching, strict tools, effort and server fallback for Opus 5.5', async () => {
    const res = await provider().runTurn(request());
    expect(res.text).toBe('Done.');
    const r = fake.requests[0]!;
    const b = r.body!;
    expect(r.path).toBe('/v1/messages');
    expect(b.model).toBe('claude-opus-5-5');
    expect(b.max_tokens).toBe(2000);
    expect(b.system).toEqual([
      { type: 'text', text: 'You are a helper.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(b.cache_control).toEqual({ type: 'ephemeral' });
    expect((b.tools as unknown as { strict: boolean; input_schema: unknown }[])[0]!.strict).toBe(
      true,
    );
    expect(b.output_config).toEqual({ effort: 'medium' });
    expect(b).not.toHaveProperty('thinking');
    expect(b).not.toHaveProperty('tool_choice');
    expect(b.fallbacks).toBe('default');
    expect(r.beta).toContain('server-side-fallback-2026-07-01');
    expect(b.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Find steel.' }] },
    ]);
  });

  it('omits fallbacks for Haiku 5.5', async () => {
    await provider().runTurn(request({ model: 'claude-haiku-5-5' }));
    const r = fake.requests[0]!;
    expect(r.body).not.toHaveProperty('fallbacks');
    expect(r.beta ?? '').not.toContain('server-side-fallback');
    expect(r.body).toHaveProperty('output_config.effort', 'medium');
  });

  it('omits effort for older models that take none', async () => {
    for (const model of ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-sonnet-4-20250514']) {
      fake.requests.length = 0;
      await provider().runTurn(request({ model }));
      expect(fake.requests[0]!.body).not.toHaveProperty('output_config');
    }
  });

  it('ignores ANTHROPIC_* environment variables', async () => {
    const saved = { ...process.env };
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';
    process.env.ANTHROPIC_API_KEY = 'env-key-should-not-be-used';
    process.env.ANTHROPIC_AUTH_TOKEN = 'env-token-should-not-be-used';
    try {
      const res = await provider().runTurn(request());
      expect(res.text).toBe('Done.');
      expect(fake.requests).toHaveLength(1);
    } finally {
      process.env = saved;
    }
  });
});

describe('runTurn results', () => {
  it('round-trips tool calls and sends providerContent back unchanged', async () => {
    fake.setResponder((_b, call) =>
      call === 0
        ? {
            content: [
              { type: 'thinking', thinking: 'hmm', signature: 'sig123' },
              text('Looking.'),
              toolUse('toolu_1', 'search_processes', { query: 'steel' }),
            ],
          }
        : { content: [text('Found it.')] },
    );
    const p = provider();
    const first = await p.runTurn(request());
    expect(first.stopReason).toBe('tool_use');
    expect(first.text).toBe('Looking.');
    expect(first.toolCalls).toEqual([
      { id: 'toolu_1', name: 'search_processes', input: { query: 'steel' } },
    ]);
    const messages: AiMessage[] = [
      { role: 'user', text: 'Find steel.' },
      {
        role: 'assistant',
        text: first.text,
        toolCalls: first.toolCalls,
        providerContent: first.providerContent,
      },
      { role: 'user', toolResults: [{ toolCallId: 'toolu_1', content: '[]', isError: false }] },
    ];
    const second = await p.runTurn(request({ messages }));
    expect(second.stopReason).toBe('end');
    const sent = fake.requests[1]!.body!.messages;
    expect(sent[1]).toEqual({ role: 'assistant', content: first.providerContent });
    expect((sent[1]!.content as { type: string }[]).map((b) => b.type)).toEqual([
      'thinking',
      'text',
      'tool_use',
    ]);
    expect(sent[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[]', is_error: false }],
    });
  });

  it('maps stop reasons, usage and the serving model', async () => {
    const cases = [
      ['max_tokens', 'max_tokens'],
      ['pause_turn', 'pause'],
      ['end_turn', 'end'],
    ] as const;
    for (const [api, ours] of cases) {
      fake.setResponder(() => ({ content: [text('x')], stop_reason: api }));
      expect((await provider().runTurn(request())).stopReason).toBe(ours);
    }
    fake.setResponder(() => ({
      content: [text('x')],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 7,
        cache_creation_input_tokens: 3,
      },
      model: 'claude-sonnet-5-5',
    }));
    const r = await provider().runTurn(request());
    expect(r.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 7,
      cacheWriteTokens: 3,
    });
    expect(r.model).toBe('claude-sonnet-5-5');
  });

  it('reports refusals', async () => {
    fake.setResponder(() => ({ content: [text('')], stop_reason: 'refusal' }));
    const r = await provider().runTurn(request());
    expect(r.stopReason).toBe('refusal');
    expect(typeof r.refusal).toBe('string');
  });
});

describe('errors', () => {
  it('maps a refused key to auth without echoing it', async () => {
    const p = provider({ apiKey: 'wrong-key-0123456789' });
    let err: unknown;
    try {
      await p.runTurn(request());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AiProviderError);
    expect((err as AiProviderError).kind).toBe('auth');
    expect((err as AiProviderError).message).toBe('The API key was refused. Check it in Settings.');
  });

  it.each([
    [403, 'permission_error', 'permission'],
    [404, 'not_found_error', 'not-found'],
    [429, 'rate_limit_error', 'rate-limit'],
    [400, 'invalid_request_error', 'bad-request'],
    [529, 'overloaded_error', 'overloaded'],
    [500, 'api_error', 'server'],
    [418, 'weird', 'other'],
  ])('maps HTTP %i to %s', async (status, type, kind) => {
    fake.setResponder(() => ({ status, type, message: 'nope' }));
    expect(await kindOf(provider().runTurn(request()))).toBe(kind);
  });

  it('maps an abort to cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await kindOf(provider().runTurn(request(), ac.signal))).toBe('cancelled');
  });

  it('maps a refused connection to network', async () => {
    const p = provider({ baseURL: 'http://127.0.0.1:1' });
    expect(await kindOf(p.runTurn(request()))).toBe('network');
    expect(await kindOf(p.testKey())).toBe('network');
  });
});

describe('listModels and testKey', () => {
  it('lists models in known order with prices', async () => {
    const models = await provider().listModels();
    expect(models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
    expect(models[0]).toMatchObject({
      label: 'Claude Opus 5.5',
      inputPrice: ANTHROPIC_MODELS[0]!.inputPrice,
      outputPrice: 20,
    });
  });

  it('tests a key', async () => {
    await expect(provider().testKey()).resolves.toBeUndefined();
    expect(fake.requests[0]!.path).toBe('/v1/models');
    expect(await kindOf(provider({ apiKey: 'wrong-key-0123456789' }).testKey())).toBe('auth');
  });
});
