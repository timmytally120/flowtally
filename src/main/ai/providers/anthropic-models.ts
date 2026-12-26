import type { AiModelInfo } from '../../../core/ai/types';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/** Fallback list (and price table); USD per million tokens. */
export const ANTHROPIC_MODELS: AiModelInfo[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    inputPrice: 4,
    outputPrice: 20,
    cacheReadPrice: 0.2,
    cacheWritePrice: 5,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    inputPrice: 2,
    outputPrice: 10,
    cacheReadPrice: 0.2,
    cacheWritePrice: 2.5,
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    inputPrice: 0.1,
    outputPrice: 0.5,
    cacheReadPrice: 0.01,
    cacheWritePrice: 0.125,
  },
  {
    id: 'claude-fable-5-1',
    label: 'Claude Fable 5.1',
    inputPrice: 10,
    outputPrice: 50,
    cacheReadPrice: 0.25,
    cacheWritePrice: 12.5,
  },
];

const FALLBACK_MODELS = new Set([
  'claude-opus-5-5',
  'claude-fable-5-1',
  'claude-sonnet-5-5',
  'claude-opus-5',
]);

/** Whether the model accepts the server-side fallback beta. */
export function supportsServerFallback(model: string): boolean {
  return FALLBACK_MODELS.has(model);
}

/**
 * Older models take no `output_config.effort` (Haiku 4.5, Sonnet 4.5 and earlier, Claude 3); a
 * model the list may offer later is assumed to take it.
 */
export function supportsEffort(model: string): boolean {
  // `-4-2…` also covers the dated ids (`claude-sonnet-4-20250514`).
  return !/^claude-(3|haiku-4|sonnet-4-5|sonnet-4-0|sonnet-4-2|opus-4-0|opus-4-1|opus-4-2)/.test(
    model,
  );
}

/** Adds known prices to live models by id. */
export function withKnownPrices(models: readonly AiModelInfo[]): AiModelInfo[] {
  return models.map((m) => {
    const known = ANTHROPIC_MODELS.find((k) => k.id === m.id);
    if (!known) return { ...m };
    return {
      ...m,
      inputPrice: m.inputPrice ?? known.inputPrice,
      outputPrice: m.outputPrice ?? known.outputPrice,
      cacheReadPrice: m.cacheReadPrice ?? known.cacheReadPrice,
      cacheWritePrice: m.cacheWritePrice ?? known.cacheWritePrice,
    };
  });
}
