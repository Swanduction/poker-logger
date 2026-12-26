import { defineConfig } from '@playwright/test';

// The browser tests, against the built page (`pnpm e2e` builds it first). Each test gets
// its own server on a free port, from the fixture in e2e/serve.ts; there is no shared one.
export default defineConfig({
  testDir: 'e2e',
  // One worker: the machine is a WSL2 VM shared by several agents, with earlyoom killing
  // the largest process when memory runs low.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    browserName: 'chromium',
    // The size of the player's phone, a OnePlus 12, held upright.
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    timezoneId: 'America/Denver',
  },
});
