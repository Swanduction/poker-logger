// The first page: the Sessions list one tap away on made-up data, what it says when the sheet can't be
// read, and what Android needs to offer to install the app. The last group checks the
// controls of the `app` fixture itself, which every browser test leans on.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { BUILT_PAGE_DIR } from '../src/server/server.ts';
import { sidewaysOverflow } from './layout.ts';
import { expect, test } from './serve.ts';

test.use({
  seed: {
    sessions: [
      ['2026-02-14', 8, -410],
      ['2025-01-03', 4, 200],
      ['2025-01-03', 3, -150.5],
      ['2025-02-10', 6.5, 1325],
      ['2025-03-01', 5, 0],
    ],
  },
});

const sessionList = (page: Page): Locator => page.getByRole('table', { name: 'Sessions' });

/** Goes from the open page to the Sessions list, wherever the page keeps it: behind its own link. */
async function openSessionList(page: Page): Promise<void> {
  await page.getByRole('navigation').getByRole('link', { name: 'Sessions' }).click();
  await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
}

/** The text of each cell of each Session listed, top first. */
const listed = async (page: Page): Promise<string[][]> => {
  const rows = await sessionList(page).getByRole('row').filter({ has: page.getByRole('cell') }).all();
  return Promise.all(rows.map((row) => row.getByRole('cell').allInnerTexts()));
};

test('The Sessions list shows Sessions newest first, with date, hours and Result', async ({ page }) => {
  await page.goto('/');
  await openSessionList(page);

  await expect(sessionList(page)).toBeVisible();
  expect(await listed(page)).toEqual([
    ['Feb 14, 2026', '8', '−$410'],
    ['Mar 1, 2025', '5', '$0'],
    ['Feb 10, 2025', '6.5', '$1,325'],
    ['Jan 3, 2025', '3', '−$150.50'],
    ['Jan 3, 2025', '4', '$200'],
  ]);
  expect(await sidewaysOverflow(page)).toBe(0);
});

test('The page says the data is made up while the fake sheet is in use', async ({ page, app }) => {
  await page.goto('/');
  await expect(page.getByText('Made-up data')).toBeVisible();

  app.sheet.failNext('did-not-happen');
  await page.reload();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('Made-up data')).toBeVisible();
});

test('When the sheet cannot be read the page says so, and trying again shows the Sessions', async ({ page, app }) => {
  app.sheet.failNext('did-not-happen');
  await page.goto('/');

  await expect(page.getByRole('alert')).toContainText('The sheet could not be reached.');
  await expect(sessionList(page)).toBeHidden();
  await expect(page.getByText('No Sessions')).toBeHidden();

  await page.getByRole('button', { name: 'Try again' }).click();

  await openSessionList(page);
  await expect(sessionList(page)).toBeVisible();
  await expect(page.getByRole('alert')).toBeHidden();
});

test('When the server cannot be reached the page says so and offers to try again', async ({ page, app }) => {
  app.answer502('/api');
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();

  app.answerNormally();
  await page.getByRole('button', { name: 'Try again' }).click();
  await openSessionList(page);
  await expect(sessionList(page)).toBeVisible();
});

test.describe('With nothing in the sheet', () => {
  test.use({ seed: {} });

  test('The page says there are no Sessions', async ({ page }) => {
    await page.goto('/');
    await openSessionList(page);
    await expect(page.getByText('No Sessions yet')).toBeVisible();
  });
});

test('The app can be installed: a manifest with a name, icons at 192 and 512 px, and standalone display', async ({ page }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: 'Poker Logger', display: 'standalone', start_url: '/' });

  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i: { sizes: string }) => i.sizes === `${size}x${size}`);
    const image = await page.request.get(icon.src);
    expect(image.headers()['content-type']).toBe('image/png');
    const png = await image.body();
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  }

  // Chromium's own reading of the manifest: no errors, and nothing in the way of installing.
  const chromium = await page.context().newCDPSession(page);
  expect((await chromium.send('Page.getAppManifest')).errors).toEqual([]);
  expect((await chromium.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
});

test.describe('The app fixture', () => {
  // These are about the server. With a service worker the page opens without it: e2e/unsaved.spec.ts.
  test.use({ serviceWorkers: 'block' });

  test('refuses access when told to, the page included', async ({ page, app }) => {
    app.refuseAccess();
    expect((await page.goto('/'))!.status()).toBe(403);
    expect((await page.request.get('/api/results')).status()).toBe(403);
    app.answerNormally();
    expect((await page.goto('/'))!.status()).toBe(200);
  });

  test('leaves requests unanswered when told to, the page included', async ({ page, context, app }) => {
    app.leaveUnanswered();
    // On a page of its own: the navigation that never ends would interrupt the next one.
    const waiting = await context.newPage();
    await expect(waiting.goto('/', { timeout: 500 })).rejects.toThrow(/Timeout/);
    await waiting.close(); // while it waits, Chromium holds back other requests for the same address
    app.leaveUnanswered((request) => new URL(request.url).pathname === '/api/results');
    expect((await page.goto('/'))!.status()).toBe(200);
    await expect(page.request.get('/api/results', { timeout: 500 })).rejects.toThrow(/Timeout/);
    expect(app.requests).toContainEqual({ method: 'GET', path: '/api/results' });
  });

  test('stops, and starts again on the same port with the same sheet and another build', async ({ page, context, app }) => {
    const build = mkdtempSync(join(tmpdir(), 'poker-logger-e2e-'));
    try {
      cpSync(BUILT_PAGE_DIR, build, { recursive: true });
      const index = join(build, 'index.html');
      writeFileSync(index, readFileSync(index, 'utf8').replace(/<title>.*<\/title>/, '<title>Next build</title>'));

      await page.goto('/');
      await expect(page).toHaveTitle('Poker Logger');
      await app.stop();
      // On a page of its own: Chromium's error page would interrupt the next navigation.
      const refused = await context.newPage();
      await expect(refused.goto('/')).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
      app.sheet.changeRow('sessions', 2, ['2026-02-14', 9, -410]);
      await app.start({ pageDir: build });

      await page.goto('/');
      await expect(page).toHaveTitle('Next build');
      await openSessionList(page);
      await expect(sessionList(page)).toBeVisible();
      expect((await listed(page))[0]).toEqual(['Feb 14, 2026', '9', '−$410']);
    } finally {
      rmSync(build, { recursive: true, force: true });
    }
  });
});
