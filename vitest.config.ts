import { defineConfig } from 'vitest/config';

// The fast tests: the API, the process and the fake sheet. The browser tests are in
// e2e/ (playwright.config.ts).
//
// Capped at 4 workers: the machine is a WSL2 VM shared by several agents, with
// earlyoom killing the largest process when memory runs low. The cap lives here, not
// in a CLI flag, so every way of running the tests gets it.
export default defineConfig({
  test: {
    maxWorkers: 4,
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/no-outside-network.ts'],
  },
});
