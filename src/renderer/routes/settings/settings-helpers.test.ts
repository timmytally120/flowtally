import { describe, expect, it } from 'vitest';
import { keyStatusText, modelOptions, priceHint } from './settings-helpers';

describe('settings helpers', () => {
  it('prices', () => {
    expect(priceHint({ id: 'a', label: 'A', inputPrice: 5, outputPrice: 25 })).toBe(
      '$5 / $25 per M tokens',
    );
    expect(priceHint({ id: 'a', label: 'A', inputPrice: 0.8, outputPrice: 4 })).toBe(
      '$0.80 / $4 per M tokens',
    );
    expect(priceHint({ id: 'a', label: 'A' })).toBe('');
    expect(priceHint(undefined)).toBe('');
  });
  it('keeps the current model selectable', () => {
    expect(modelOptions([{ id: 'a', label: 'A' }], 'b').map((m) => m.id)).toEqual(['b', 'a']);
    expect(modelOptions([{ id: 'a', label: 'A' }], 'a')).toHaveLength(1);
  });
  it('key status', () => {
    expect(keyStatusText(true)).toBe('A key is stored');
    expect(keyStatusText(false)).toBe('No key stored');
  });
});
