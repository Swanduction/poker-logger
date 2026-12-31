// The published page as a set of files at /poker-logger/: installing it, opening it with no
// connection, and what its own policy lets it load.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, renewButton, reopen, start, tap, test } from './live.ts';
import { figure, main, open } from './reading.ts';

/** Waits until the phone holds all it needs to open the page without a connection. */
const installed = (page: Page) =>
  page.waitForFunction(async () => {
    await navigator.serviceWorker.ready;
    return (await caches.match(location.pathname)) !== undefined;
  });

test('The page, its files, the manifest and the service worker all work under /poker-logger/', async ({ page, site }) => {
  const missing: string[] = [];
  page.on('response', (res) => res.status() >= 400 && missing.push(res.url()));
  await start(page);
  await installed(page);
  expect(new URL(page.url()).pathname).toBe('/poker-logger/');
  for (const view of ['Trends', 'Months', 'Sessions', 'Transfers', 'Figures']) {
    await open(page, view);
    expect(new URL(page.url()).pathname).toBe('/poker-logger/');
  }

  const href = await page.locator('link[rel="manifest"]').evaluate((link) => (link as HTMLLinkElement).href);
  expect(href).toBe(`${site.url}manifest.webmanifest`);
  const manifest = await (await page.request.get(href)).json();
  expect([manifest.start_url, manifest.scope].map((path) => new URL(path, href).href)).toEqual([site.url, site.url]);
  for (const { src } of manifest.icons) expect((await page.request.get(new URL(src, href).href)).status()).toBe(200);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)).toBe(site.url);

  const chromium = await page.context().newCDPSession(page);
  const read = await chromium.send('Page.getAppManifest');
  expect([read.url, read.errors]).toEqual([href, []]);
  expect((await chromium.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  expect(missing).toEqual([]);
});

test('The service worker keeps the page’s own files, and touches nothing of Google’s', async ({ page, context, site, google }) => {
  const byWorker: string[] = [];
  context.on('request', (request) => request.serviceWorker() !== null && byWorker.push(request.url()));
  await start(page);
  await installed(page);
  await reopen(page, 1); // now through the worker
  await expect.poll(() => google.reads.length).toBe(2);
  await expect(figure(page, 'Profit')).toHaveText('$300');

  const kept = await page.evaluate(async () => {
    const all = await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()));
    return all.flat().map(({ url }) => url);
  });
  expect(kept).toContain(site.url);
  expect(kept.some((url) => /main-\w+\.js$/.test(url))).toBe(true);
  expect(kept.filter((url) => !url.startsWith(site.url))).toEqual([]);
  expect(byWorker.length).toBeGreaterThan(0);
  expect(byWorker.filter((url) => !url.startsWith(site.url))).toEqual([]);
});

for (const [when, minutes, says] of [
  ['its sign-in still good', 10, 'Google Sheets could not be reached. These were loaded on Dec 26, 2026, 12:00 PM'],
  ['its sign-in run out', 60, 'Your Google sign-in has run out. What is shown was loaded on Dec 26, 2026, 12:00 PM'],
] as const) {
  test(`With no connection and ${when}, the app opens with the last loaded figures`, async ({ page, site, google }) => {
    await start(page);
    await installed(page);
    await site.stop();
    await google.close();
    await reopen(page, minutes);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(main(page)).toContainText(says);
    await open(page, 'Sessions');
    await expect(page.getByRole('table', { name: 'Sessions' })).toBeVisible();
  });
}

test('Every request goes to the page’s own address or to Google', async ({ page, context, site, google }) => {
  const asked: string[] = [];
  context.on('request', (request) => asked.push(request.url()));
  await start(page);
  await installed(page);
  await reopen(page, 60);
  await tap(page, renewButton);
  await expect(renewButton(page)).toBeHidden();
  const places = new Set(asked.map((url) => (url.startsWith(site.url) ? 'own' : url.startsWith(`${google.url}/`) ? 'Google' : url)));
  expect([...places].sort()).toEqual(['Google', 'own']);
});

test('A script of another origin does not run, nor one written into the page, and nothing is sent elsewhere', async ({ page }) => {
  const reached: string[] = [];
  const elsewhere = createServer((req, res) => {
    reached.push(req.url!);
    res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }).end('window.ran = true;');
  });
  await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
  const other = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  try {
    await start(page);
    const got = await page.evaluate(async (other) => {
      const refused: string[] = [];
      document.addEventListener('securitypolicyviolation', (e) => refused.push(e.effectiveDirective));
      const script = Object.assign(document.createElement('script'), { src: `${other}/script.js` });
      const loaded = new Promise((resolve) => {
        script.onload = () => resolve('loaded');
        script.onerror = () => resolve('refused');
      });
      document.body.append(script, Object.assign(document.createElement('script'), { textContent: 'window.ran = true;' }));
      const sent = await fetch(`${other}/figures`).then(() => 'sent', () => 'refused');
      const outcome = await loaded;
      while (refused.length < 3) await new Promise((resolve) => setTimeout(resolve, 20)); // said a little later
      return { script: outcome, sent, ran: 'ran' in window, refused: refused.sort() };
    }, other);
    expect(got).toEqual({ script: 'refused', sent: 'refused', ran: false, refused: ['connect-src', 'script-src-elem', 'script-src-elem'] });
    expect(reached).toEqual([]);
  } finally {
    elsewhere.close();
  }
});
