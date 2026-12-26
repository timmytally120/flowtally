import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Worker-thread suites start slowly under load, e.g. in CI.
    testTimeout: 30_000,
  },
});
