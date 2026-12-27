// The browser sends a save again by itself when a connection it has used before dies before
// any answer. One tap must still write one row, and the page must say what became of it.
import type { Page } from '@playwright/test';
import { droppingProxy, type DroppingProxy } from './dropping-proxy.ts';
import { cells, figure, open } from './reading.ts';
import { expect, test, type App } from './serve.ts';

test.use({ seed: { sessions: [['2025-01-10', 4, 200]] } });

let proxy: DroppingProxy;
test.beforeEach(async ({ page, app }) => {
  proxy = await droppingProxy(app.url);
  await page.goto(proxy.url);
  await expect(figure(page, 'Profit')).toHaveText('$200');
});
test.afterEach(() => proxy.close());

const save = (page: Page, name = 'Save') => page.getByRole('button', { name, exact: true }).click();
const saved = (page: Page) => page.getByRole('status').filter({ hasText: 'Saved:' });

async function fill(page: Page, result: string): Promise<void> {
  await page.getByRole('link', { name: 'Add Session' }).click();
  await page.getByRole('textbox', { name: 'Hours' }).fill('4');
  await page.getByRole('radio', { name: 'Won' }).check();
  await page.getByRole('textbox', { name: 'Result' }).fill(result);
}

/** Checks that the browser did send the save twice, and that the sheet took one. */
async function writtenOnce(page: Page, app: App, sentBefore: number): Promise<void> {
  await expect(saved(page)).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(proxy.lost).toBe(1);
  expect(app.requests.filter(({ method }) => method !== 'GET')).toHaveLength(sentBefore + 2);
  expect(app.sheet.writes).toBe(1);
}

test('an add sent twice writes one row, and the page says "Saved"', async ({ page, app }) => {
  await fill(page, '50');
  proxy.loseNextAnswer();
  await save(page);
  await writtenOnce(page, app, 0);
  await expect(figure(page, 'Profit')).toHaveText('$250');
});

test('"Save anyway" sent twice writes one more row', async ({ page, app }) => {
  await fill(page, '50');
  const date = await page.getByLabel('Date').inputValue();
  app.sheet.putRows('sessions', [[date, 4, 50]]);
  await save(page);
  await expect(page.getByRole('button', { name: 'Save anyway' })).toBeVisible();
  proxy.loseNextAnswer();
  await save(page, 'Save anyway');
  await writtenOnce(page, app, 1);
  await expect(figure(page, 'Profit')).toHaveText('$300');
});

test('an edit sent twice is written once', async ({ page, app }) => {
  await open(page, 'Sessions');
  await page.getByRole('link', { name: /Edit the Session/ }).click();
  await page.getByRole('textbox', { name: 'Result' }).fill('70');
  proxy.loseNextAnswer();
  await save(page);
  await writtenOnce(page, app, 0);
  expect(await cells(page.getByRole('table', { name: 'Sessions' }))).toEqual([['Jan 10, 2025', '4', '$70']]);
});
