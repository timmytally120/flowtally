import { describe, expect, it } from 'vitest';
import { estimateCost } from './cost';
import type { AiUsage } from './types';

const usage: AiUsage = {
  inputTokens: 1_000_000,
  outputTokens: 500_000,
  cacheReadTokens: 2_000_000,
  cacheWriteTokens: 400_000,
};

describe('estimateCost', () => {
  it('uses explicit cache prices', () => {
    const m = {
      id: 'm',
      label: 'M',
      inputPrice: 3,
      outputPrice: 15,
      cacheReadPrice: 0.5,
      cacheWritePrice: 4,
    };
    expect(estimateCost(m, usage)).toBeCloseTo(3 + 7.5 + 1 + 1.6);
  });

  it('falls back to 0.1x and 1.25x of the input price', () => {
    const m = { id: 'm', label: 'M', inputPrice: 4, outputPrice: 20 };
    expect(estimateCost(m, usage)).toBeCloseTo(4 + 10 + 0.8 + 2);
  });

  it('is undefined without prices', () => {
    expect(estimateCost(undefined, usage)).toBeUndefined();
    expect(estimateCost({ id: 'm', label: 'M', inputPrice: 1 }, usage)).toBeUndefined();
    expect(estimateCost({ id: 'm', label: 'M', outputPrice: 1 }, usage)).toBeUndefined();
  });
});
