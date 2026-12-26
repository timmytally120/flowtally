import type { AiModelInfo, AiUsage } from './types';

/** USD for a usage at a model's per-million prices; undefined when input or output is unpriced. */
export function estimateCost(model: AiModelInfo | undefined, usage: AiUsage): number | undefined {
  if (!model || model.inputPrice === undefined || model.outputPrice === undefined) {
    return undefined;
  }
  const read = model.cacheReadPrice ?? model.inputPrice * 0.1;
  const write = model.cacheWritePrice ?? model.inputPrice * 1.25;
  return (
    (usage.inputTokens * model.inputPrice +
      usage.outputTokens * model.outputPrice +
      usage.cacheReadTokens * read +
      usage.cacheWriteTokens * write) /
    1_000_000
  );
}
