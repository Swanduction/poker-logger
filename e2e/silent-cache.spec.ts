// The published page on a phone whose browser cache answers, answers late or doesn't, with a
// server that answers, is slow, is silent or can't be reached. e2e/unsaved.spec.ts has fewer
// such cases for the app with a server.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { PageServer } from '../tests/page-server.ts';
import { expect, later, start, test } from './live.ts';
import { titled } from './next-build.ts';
import { figure } from './reading.ts';
import { inCharge, openUntilReplaced, stopWorker, troubleCache, WORKER, WORKER_BEFORE, type Trouble } from './silent-cache.ts';

/** A next version on the server, whose script the phone doesn't have. Without `script` that isn't there. */
function update(site: PageServer, build: string, script = true): void {
  const index = readFileSync(join(build, 'index.html'), 'utf8');
  const name = /src="(main-\w+\.js)"/.exec(index)![1]!;
  site.put('index.html', titled(index, 'Next').replace(name, 'main-AAAA2222.js'));
  if (script) site.put('main-AAAA2222.js', readFileSync(join(build, name), 'utf8'));
}

/** Opens the app again, and gives its title and how long the figures took. */
async function openAgain(page: Page, minutes = 1): Promise<{ title: string; took: number }> {
  await page.goto('about:blank');
  await page.clock.setFixedTime(later(minutes));
  const began = Date.now();
  await page.goto('./', { waitUntil: 'commit' });
  await expect(figure(page, 'Profit')).toHaveText('$300', { timeout: 25_000 });
  return { title: await page.title(), took: Date.now() - began };
}

test.beforeEach(({ site }) => site.put('sw.js', WORKER));

const SERVERS: Record<string, (site: PageServer) => unknown> = {
  answers: () => {},
  'takes 6 seconds for the page': (site) => site.answerAfter(6000, (name) => name === 'index.html'),
  'is silent': (site) => site.answerAfter(Infinity),
  'cannot be reached': (site) => site.stop(),
};

/** Which version opens, and within how many seconds. */
const TABLE: [cache: Trouble | 'answers', server: string, opens: 'Next' | 'the kept one', within: number][] = [
  ['answers', 'answers', 'Next', 3],
  ['late', 'answers', 'Next', 4],
  ['never', 'answers', 'Next', 4],
  ['no body', 'answers', 'Next', 4],
  ['answers', 'takes 6 seconds for the page', 'the kept one', 7],
  ['late', 'takes 6 seconds for the page', 'the kept one', 9],
  ['never', 'takes 6 seconds for the page', 'Next', 10],
  ['no body', 'takes 6 seconds for the page', 'Next', 10],
  ['answers', 'is silent', 'the kept one', 7],
  ['late', 'is silent', 'the kept one', 9],
  ['answers', 'cannot be reached', 'the kept one', 3],
  ['late', 'cannot be reached', 'the kept one', 6],
];

for (const [cache, server, opens, seconds] of TABLE) {
  test(`Cache: ${cache}. The server ${server}. What opens: ${opens}`, async ({ page, site, build }) => {
    await start(page);
    await inCharge(page);
    const before = await page.title();
    update(site, build);
    await troubleCache(page, cache === 'answers' ? null : cache);
    await SERVERS[server]!(site);
    const { title, took } = await openAgain(page);
    expect(title).toBe(opens === 'Next' ? 'Next' : before);
    expect(took).toBeLessThan(seconds * 1000);
  });
}

for (const cache of ['never', 'no body'] as const) {
  test(`Cache: ${cache}. The page opens the second and third time too`, async ({ page }) => {
    await start(page);
    await inCharge(page);
    await troubleCache(page, cache);
    for (const minutes of [1, 2, 3]) expect((await openAgain(page, minutes)).took).toBeLessThan(4000);
  });

  test(`Cache: ${cache}. With no server either, the browser says so in the end`, async ({ page, site }) => {
    await start(page);
    await inCharge(page);
    await troubleCache(page, cache);
    await site.stop();
    await page.goto('about:blank');
    await expect(page.goto('./', { timeout: 20_000 })).rejects.toThrow('ERR_FAILED');
  });
}

test('Cache: late. A new version whose script is missing does not open in place of the kept one', async ({ page, site, build }) => {
  await start(page);
  await inCharge(page);
  const before = await page.title();
  update(site, build, false);
  await troubleCache(page, 'late');
  expect((await openAgain(page)).title).toBe(before);
});

test('Cache: late. The kept page starts though the server no longer has its script', async ({ page, site, build }) => {
  await start(page);
  await inCharge(page);
  const before = await page.title();
  update(site, build);
  const script = /main-\w+\.js/.exec(readFileSync(join(build, 'index.html'), 'utf8'))![0];
  site.takeAway(script);
  await troubleCache(page, 'late');
  site.answerAfter(Infinity, (name) => name === 'index.html');
  expect((await openAgain(page)).title).toBe(before);
});

test.describe('A phone that has the worker from before', () => {
  test('gets the new one though the cache is stuck', async ({ page, site }) => {
    test.setTimeout(45_000);
    site.put('sw.js', WORKER_BEFORE);
    await start(page);
    await inCharge(page);
    await troubleCache(page, 'never');
    site.put('sw.js', WORKER);
    await openUntilReplaced(page, './');
    expect((await openAgain(page)).took).toBeLessThan(4000);
  });

  for (const cache of ['healthy', 'late'] as const) {
    test(`gets the new one with a ${cache} cache, and still opens without a connection`, async ({ page, context, site, build }) => {
      test.setTimeout(45_000);
      site.put('sw.js', WORKER_BEFORE);
      await start(page);
      await inCharge(page);
      await troubleCache(page, cache === 'late' ? cache : null);
      site.put('sw.js', WORKER);
      update(site, build);
      const next = context.waitForEvent('serviceworker');
      expect((await openAgain(page)).title).toBe('Next');
      const state = async () => (await next).evaluate(() => (self as unknown as { serviceWorker: ServiceWorker }).serviceWorker.state);
      await expect.poll(state, { timeout: 25_000 }).toBe('activated');
      await site.stop();
      await stopWorker(page);
      expect((await openAgain(page, 2)).title).toBe('Next');
    });
  }
});
