import { describe, expect, it } from 'vitest';
import * as core from './index';

describe('core barrel', () => {
  it('exposes the placeholder namespaces', () => {
    for (const ns of ['model', 'io', 'engine', 'mapping', 'ai'] as const) {
      expect(core[ns]).toBeDefined();
    }
  });
});
