import { defineConfig } from 'vitest/config';

// `pnpm test:google`: the tests that write to the player's test copy of the sheet. They
// need its key, so they are no part of `pnpm test` or scripts/check.
export default defineConfig({
  test: {
    include: ['tests/google/**/*.google.ts'],
    reporters: ['./tests/google/reporter.ts'],
    // One copy, one test at a time.
    maxWorkers: 1,
    fileParallelism: false,
    // Before each test they may wait up to a minute for room under Google's quotas.
    hookTimeout: 150_000,
    testTimeout: 60_000,
  },
});
