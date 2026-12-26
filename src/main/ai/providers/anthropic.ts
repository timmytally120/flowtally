import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import type { BetaContentBlockParam, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta';
import {
  AiProviderError,
  type AiErrorKind,
  type AiMessage,
  type AiModelInfo,
  type AiProvider,
  type AiStopReason,
  type AiToolCall,
  type AiTurnRequest,
  type AiTurnResponse,
} from '../../../core/ai/types';
import { redactSecrets } from '../redact';
import {
  ANTHROPIC_MODELS,
  supportsEffort,
  supportsServerFallback,
  withKnownPrices,
} from './anthropic-models';

export interface AnthropicProviderOptions {
  apiKey: string;
  baseURL?: string;
  maxRetries?: number;
  timeoutMs?: number;
}

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const STOP_REASONS: Record<string, AiStopReason> = {
  end_turn: 'end',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
  pause_turn: 'pause',
};

function toParams(messages: readonly AiMessage[]): BetaMessageParam[] {
  return messages.map((m): BetaMessageParam => {
    if (m.role === 'assistant') {
      return { role: 'assistant', content: m.providerContent as BetaContentBlockParam[] };
    }
    const content: BetaContentBlockParam[] = [];
    if (m.text) content.push({ type: 'text', text: m.text });
    for (const r of m.toolResults ?? []) {
      content.push({
        type: 'tool_result',
        tool_use_id: r.toolCallId,
        content: r.content,
        is_error: r.isError === true,
      });
    }
    return { role: 'user', content };
  });
}

export class AnthropicProvider implements AiProvider {
  readonly id = 'anthropic' as const;
  private readonly client: Anthropic;
  private readonly apiKey: string;

  constructor(opts: AnthropicProviderOptions) {
    this.apiKey = opts.apiKey;
    // Explicit key, no bearer token and explicit base URL: ANTHROPIC_* env vars and SDK
    // profiles are never consulted.
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      authToken: null,
      baseURL: opts.baseURL ?? 'https://api.anthropic.com',
      maxRetries: opts.maxRetries ?? 2,
      ...(opts.timeoutMs !== undefined && { timeout: opts.timeoutMs }),
    });
  }

  async runTurn(request: AiTurnRequest, signal?: AbortSignal): Promise<AiTurnResponse> {
    try {
      const res = await this.client.beta.messages.create(
        {
          model: request.model,
          max_tokens: request.maxTokens,
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          tools: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema as { type: 'object' },
            strict: true,
          })),
          messages: toParams(request.messages),
          ...(supportsEffort(request.model) && { output_config: { effort: request.effort } }),
          cache_control: { type: 'ephemeral' },
          ...(supportsServerFallback(request.model) && {
            fallbacks: 'default' as const,
            betas: [FALLBACK_BETA],
          }),
        },
        { signal },
      );
      const toolCalls: AiToolCall[] = [];
      const texts: string[] = [];
      for (const b of res.content) {
        if (b.type === 'text') texts.push(b.text);
        else if (b.type === 'tool_use') toolCalls.push({ id: b.id, name: b.name, input: b.input });
      }
      const stopReason = STOP_REASONS[res.stop_reason ?? ''] ?? 'other';
      const details = res.stop_details;
      const refusal =
        res.stop_reason === 'refusal'
          ? (details?.explanation ?? details?.category ?? 'The model declined to answer.')
          : undefined;
      return {
        text: texts.join(''),
        toolCalls,
        stopReason,
        providerContent: res.content,
        usage: {
          inputTokens: res.usage.input_tokens ?? 0,
          outputTokens: res.usage.output_tokens ?? 0,
          cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
        },
        model: res.model,
        ...(refusal !== undefined && { refusal }),
      };
    } catch (e) {
      throw this.mapError(e);
    }
  }

  async listModels(signal?: AbortSignal): Promise<AiModelInfo[]> {
    try {
      const live: AiModelInfo[] = [];
      for await (const m of this.client.models.list({}, { signal })) {
        if (m.id.startsWith('claude-')) live.push({ id: m.id, label: m.display_name || m.id });
      }
      const priced = withKnownPrices(live);
      const known = ANTHROPIC_MODELS.map((k) => priced.find((m) => m.id === k.id)).filter(
        (m): m is AiModelInfo => m !== undefined,
      );
      const rest = priced.filter((m) => !ANTHROPIC_MODELS.some((k) => k.id === m.id));
      return [...known, ...rest];
    } catch (e) {
      throw this.mapError(e);
    }
  }

  async testKey(signal?: AbortSignal): Promise<void> {
    try {
      await this.client.models.list({ limit: 1 }, { signal });
    } catch (e) {
      throw this.mapError(e);
    }
  }

  private mapError(e: unknown): AiProviderError {
    if (e instanceof AiProviderError) return e;
    const raw = e instanceof Error ? e.message : String(e);
    const detail = redactSecrets(raw, [this.apiKey]);
    const make = (kind: AiErrorKind, message: string) => new AiProviderError(kind, message);
    const overloaded = () =>
      make('overloaded', 'The Anthropic API is overloaded. Try again shortly.');
    if (e instanceof AuthenticationError)
      return make('auth', 'The API key was refused. Check it in Settings.');
    if (e instanceof PermissionDeniedError)
      return make('permission', `The API key isn't allowed to do that. ${detail}`);
    if (e instanceof NotFoundError) return make('not-found', `Not found. ${detail}`);
    if (e instanceof RateLimitError)
      return make('rate-limit', 'Rate limit reached. Wait a moment and try again.');
    if (e instanceof BadRequestError)
      return make('bad-request', `The request was rejected. ${detail}`);
    if (e instanceof APIUserAbortError) return make('cancelled', 'Cancelled.');
    if (e instanceof APIConnectionTimeoutError || e instanceof APIConnectionError)
      return make('network', 'Could not reach the Anthropic API. Check the internet connection.');
    if (e instanceof InternalServerError && e.status === 529) return overloaded();
    if (e instanceof APIError && e.status === 529) return overloaded();
    if (e instanceof APIError && typeof e.status === 'number' && e.status >= 500)
      return make('server', `The Anthropic API had a problem. ${detail}`);
    return make('other', detail);
  }
}
