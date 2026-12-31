// The fixture of the browser tests of the published page, which has no server: the live build,
// served as GitHub Pages does, over the served stand-in for Google. `page.goto('./')` opens it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { startGoogle, type GoogleServer } from '../tests/google-server.ts';
import { createStandIn } from '../tests/google-stand-in.ts';
import { buildLivePage } from '../tests/page-build.ts';
import { servePage, type PageServer } from '../tests/page-server.ts';
import type { RawRow } from '../src/sheet/rows.ts';
import { button, figure } from './reading.ts';

export interface Rows {
  sessions: RawRow[];
  transfers: RawRow[];
}

/** Noon in Denver; most tests begin here. */
export const NOON = new Date('2026-12-26T19:00:00Z');
export const later = (minutes: number): Date => new Date(NOON.getTime() + minutes * 60_000);

export const test = base.extend<{ google: GoogleServer; site: PageServer; rows: Rows }, { build: string }>({
  build: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads the fixtures it needs from it
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), 'poker-logger-live-e2e-'));
      buildLivePage(dir);
      await use(dir);
      rmSync(dir, { recursive: true, force: true });
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  /** What the sheet holds: a Profit of $300. */
  rows: [{ sessions: [['2025-01-10', 4, 200], ['2026-03-10', 5, 100]], transfers: [['2025-01-01', 1000]] }, { option: true }],
  google: async ({ rows }, use) => {
    const google = await startGoogle(createStandIn(rows.sessions, rows.transfers));
    await use(google);
    await google.close();
  },
  site: async ({ build, google }, use) => {
    const site = await servePage(build, google.url);
    await use(site);
    await site.stop();
  },
  baseURL: async ({ site }, use) => use(site.url),
});

export const signInButton = (page: Page) => button(page, 'Sign in with Google');
export const renewButton = (page: Page) => button(page, 'Renew sign-in');
export const pickButton = (page: Page) => button(page, 'Pick your sheet');
export const picker = (page: Page) => page.frameLocator('iframe[title="Google picker"]');
export const pickFile = (page: Page, name = 'Poker') => picker(page).getByRole('button', { name, exact: true }).click();

/** Taps the button once Google's scripts are there: a sooner tap is a test of its own. */
export async function tap(page: Page, which: (page: Page) => ReturnType<typeof button>): Promise<void> {
  await page.waitForFunction(() => ['accounts', 'picker'].every((part) => part in ((window as { google?: object }).google ?? {})));
  await which(page).click();
}

/** Opens the page for the first time at NOON, signs in, picks the sheet, and waits for its figures. */
export async function start(page: Page): Promise<void> {
  await page.clock.setFixedTime(NOON);
  await page.goto('./');
  await tap(page, signInButton);
  await pickFile(page);
  await expect(figure(page, 'Profit')).toHaveText('$300');
}

/** Closes the app and opens it again, so many minutes after NOON. */
export async function reopen(page: Page, minutes: number): Promise<void> {
  await page.goto('about:blank');
  await page.clock.setFixedTime(later(minutes));
  await page.goto('./', { waitUntil: 'commit' }); // `load` waits for Google's scripts too
}

export { expect };
