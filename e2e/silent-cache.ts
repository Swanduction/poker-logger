// A browser cache that doesn't answer as it should, for the service worker's tests of both apps.
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/**
 * `late`: every lookup and opening takes 1.5 seconds. `never`: neither ends. `no body`: what is
 * kept is found, but its body never comes.
 */
export type Trouble = 'late' | 'never' | 'no body';

/** Put before a service worker: its cache has the trouble that `troubleCache` last named, from the next start of the worker on. */
function troubled(): void {
  const { match, open } = CacheStorage.prototype;
  const inCache = Cache.prototype.match;
  const named = open.call(caches, 'trouble').then((cache) => inCache.call(cache, '/trouble')).then((found) => found?.text());
  const late = () => new Promise((resolve) => setTimeout(resolve, 1500));
  const asked = async (): Promise<string | undefined> => {
    const what = await named;
    if (what === 'late') await late();
    return what === 'never' ? new Promise<never>(() => {}) : what;
  };
  const found = (what: string | undefined, response?: Response) =>
    what === 'no body' && response ? new Response(new ReadableStream(), { headers: response.headers }) : response;
  CacheStorage.prototype.match = async function (...args) {
    return found(await asked(), await match.apply(this, args));
  };
  CacheStorage.prototype.open = async function (...args) {
    await asked();
    return open.apply(this, args);
  };
  Cache.prototype.match = async function (...args) {
    return found(await named, await inCache.apply(this, args));
  };
}

const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const canBeTroubled = (worker: string) => `(${troubled})();\n${worker}`;
/** Today's worker, and the one that phones had before #35, for a server to serve as sw.js: their cache can be troubled. */
export const WORKER = canBeTroubled(text('../src/web/public/sw.js'));
export const WORKER_BEFORE = canBeTroubled(text('./worker-before.js'));

/** Stops the worker, as the phone does between two openings, and troubles its cache from its next start on. */
export async function troubleCache(page: Page, what: Trouble | null): Promise<void> {
  await page.evaluate(async (what) => {
    const cache = await caches.open('trouble');
    await cache.put('/trouble', new Response(what ?? ''));
  }, what);
  await stopWorker(page);
}

/** Stops every service worker, which ends what it still waits for. */
export async function stopWorker(page: Page): Promise<void> {
  const chromium = await page.context().newCDPSession(page);
  await chromium.send('ServiceWorker.enable');
  await chromium.send('ServiceWorker.stopAllWorkers');
  await chromium.detach();
}

/**
 * Opens the app, at `address`, from a worker that is stuck, until the browser has installed the next one. Then
 * stops the old one, which Chromium does by itself only after 5 minutes: until then what it waits for holds the next one back.
 */
export async function openUntilReplaced(page: Page, address: string): Promise<void> {
  const watcher = await page.context().newPage(); // the page itself stays blank
  const chromium = await page.context().newCDPSession(watcher);
  const installed = new Promise<void>((resolve) => {
    chromium.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some(({ status }) => status === 'installed')) resolve();
    });
  });
  await chromium.send('ServiceWorker.enable');
  await page.goto('about:blank');
  await expect(page.goto(address, { waitUntil: 'commit', timeout: 3000 })).rejects.toThrow('Timeout');
  await page.goto('about:blank'); // the player gives up; only then does the browser look for a newer worker
  await installed;
  await watcher.close();
  await stopWorker(page);
}

/** Waits until the worker is in charge, and keeps the page for the next opening. */
export const inCharge = (page: Page) =>
  page.waitForFunction(async () => {
    await navigator.serviceWorker.ready;
    return navigator.serviceWorker.controller !== null && (await caches.match(location.pathname)) !== undefined;
  });
