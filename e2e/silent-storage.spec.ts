// The published page on a phone whose storage doesn't answer, or only after the page went on
// without it.
import type { Page } from '@playwright/test';
import { createStandIn, SHEET_ID } from '../tests/google-stand-in.ts';
import { expect, NOON, pickButton, pickFile, renewButton, reopen, signInButton, start, tap, test } from './live.ts';
import { button, comeBack, figure, main } from './reading.ts';

/**
 * What of the phone's database doesn't answer. `opening` can be released; the others never answer.
 * A browser may let every later opening wait behind a stuck one; here each waits by itself.
 */
type Silent = 'opening' | 'reads' | 'writes' | 'figures';

const NOT_KEPT = 'The app works until you close it, and asks again the next time.';
const notKept = (page: Page) => page.getByText(NOT_KEPT);
const looking = (page: Page) => page.getByText('Looking for your sign-in on this phone…');
const ranOut = (page: Page) => page.getByText('Your Google sign-in has run out.');

/** Which part is silent is read at every call, from the site's localStorage, so a test can change it as it goes. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const silent = () => {
      try {
        return localStorage.getItem('silent');
      } catch {
        return null; // about:blank has none
      }
    };
    const held: (() => void)[] = [];
    Object.assign(window, { held });

    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args: Parameters<typeof open>) {
      if (silent() !== 'opening') return open.apply(this, args);
      const asked = {} as Record<string, any>;
      held.push(() => {
        const real = open.apply(this, args) as unknown as Record<string, any>;
        for (const on of ['onupgradeneeded', 'onsuccess', 'onerror']) {
          real[on] = (event: Event) => {
            if (on !== 'onerror') asked.result = real.result;
            asked[on]?.(event);
          };
        }
      });
      return asked as unknown as IDBOpenDBRequest;
    };

    const PARTS = { get: 'reads', getAll: 'reads', count: 'reads', put: 'writes', delete: 'writes' } as const;
    for (const [name, part] of Object.entries(PARTS)) {
      const prototype = IDBObjectStore.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
      const real = prototype[name]!;
      prototype[name] = function (this: IDBObjectStore, ...args: unknown[]) {
        const now = silent();
        return now === part || (now === 'figures' && this.name === 'figures') ? {} : real.apply(this, args);
      };
    }
  });
});

/** From the next call on. Null: everything answers again, but for what is held already. */
const silence = (page: Page, what: Silent | null) =>
  page.evaluate((what) => (what === null ? localStorage.removeItem('silent') : localStorage.setItem('silent', what)), what);

/** As `silence`, for a page that hasn't been open yet. */
const silenceFirst = (page: Page, what: Silent) =>
  page.addInitScript((what) => {
    try {
      if (sessionStorage.getItem('silenced') !== null) return;
      sessionStorage.setItem('silenced', 'yes');
      localStorage.setItem('silent', what);
    } catch {
      // about:blank has no storage
    }
  }, what);

/** The picked sheet as the phone has it. */
const keptSheet = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const asked = indexedDB.open('poker-logger');
        asked.onsuccess = () => {
          const read = asked.result.transaction('sign-in').objectStore('sign-in').get('sheet');
          read.onsuccess = () => resolve(asked.result.close() ?? read.result);
        };
      }),
  );

/** Longer than the page waits for its database, so that what it asked for before is given up on. */
const PATIENCE_MS = 2500;

/** The held openings go through one by one. */
const release = async (page: Page, order: 'first asked first' | 'last asked first' = 'first asked first') => {
  await silence(page, null);
  await page.evaluate(async (order) => {
    const held: (() => void)[] = (window as any).held.splice(0);
    for (const go of order === 'last asked first' ? held.reverse() : held) {
      go();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, order);
};

for (const [what, silent, buttonNotice] of [
  ['opening the database never answers', 'opening', true],
  ['the database opens but a read in it never answers', 'reads', true],
  ['the database opens but a write in it never answers', 'writes', false],
] as const) {
  test(`When ${what}, the page can be used, and says that it will ask again`, async ({ page, google }) => {
    await page.clock.setFixedTime(NOON);
    await silenceFirst(page, silent);
    const from = Date.now();
    await page.goto('./', { waitUntil: 'commit' });
    if (silent !== 'writes') await expect(looking(page)).toBeVisible();
    await expect(signInButton(page)).toBeVisible({ timeout: Math.max(1, 3000 - (Date.now() - from)) });
    await expect(looking(page)).toHaveCount(0);
    await expect(notKept(page)).toHaveCount(buttonNotice ? 1 : 0);

    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(notKept(page)).toBeVisible();
    await button(page, 'Refresh').click();
    await expect.poll(() => google.reads.length).toBe(2);
    await expect(button(page, 'Refresh')).not.toHaveAttribute('aria-disabled');
    expect(google.windows).toHaveLength(1);

    await reopen(page, 1);
    await expect(signInButton(page)).toBeVisible();
  });
}

test.describe('A database that answers after the page gave up waiting', () => {
  test('still gives its sign-in and its sheet, with no tap', async ({ page, google }) => {
    await start(page);
    await silence(page, 'opening');
    await reopen(page, 10);
    await expect(signInButton(page)).toBeVisible();
    await expect(notKept(page)).toBeVisible();
    await release(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(notKept(page)).toHaveCount(0);
    await expect.poll(() => google.reads.length).toBe(2);
    expect([google.windows.length, google.pickers.length]).toEqual([1, 1]);
  });

  test('with a sign-in that has run out gives the sheet, its figures and one tap to renew', async ({ page, google }) => {
    await start(page);
    await silence(page, 'opening');
    await reopen(page, 60);
    await expect(signInButton(page)).toBeVisible();
    await release(page);
    await expect(renewButton(page)).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect(google.reads).toHaveLength(1);
  });

  for (const order of ['first asked first', 'last asked first'] as const) {
    test(`leaves the sign-in and the sheet that the player chose meanwhile, and keeps those (${order})`, async ({ page, google }) => {
      google.files.set('Other', { id: 'other-file', standIn: createStandIn([['2025-01-10', 1, 7]]) });
      await start(page);
      await silence(page, 'opening');
      await reopen(page, 10);
      await tap(page, signInButton);
      await pickFile(page, 'Other');
      await expect(figure(page, 'Profit')).toHaveText('$7');
      await release(page, order);
      await expect(notKept(page)).toHaveCount(0);
      await expect(figure(page, 'Profit')).toHaveText('$7');
      expect(google.reads).toEqual([SHEET_ID, 'other-file']);

      await reopen(page, 60); // only the second sign-in is still good
      await expect(figure(page, 'Profit')).toHaveText('$7');
      await expect.poll(() => google.reads.length).toBe(3);
      expect(google.reads.at(-1)).toBe('other-file');
      expect(google.windows).toHaveLength(2);
    });
  }

  test('does not get a sign-in to keep that Google refused meanwhile', async ({ page, google }) => {
    await page.clock.setFixedTime(NOON);
    await silenceFirst(page, 'opening');
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await page.waitForTimeout(PATIENCE_MS);
    google.withdrawTokens();
    await button(page, 'Refresh').click();
    await expect(renewButton(page)).toBeVisible();
    await release(page, 'last asked first'); // so its removal comes before it
    await comeBack(page);
    await reopen(page, 1);
    await expect(renewButton(page)).toBeVisible(); // so the sheet was kept
    expect(google.reads).toHaveLength(2);
  });
});

test('No token that Google refused comes back from the phone, also not the one before the last', async ({ page, google }) => {
  await start(page);
  await silence(page, 'writes'); // so the first stays on the phone
  for (const reads of [2, 4]) {
    google.withdrawTokens();
    await button(page, 'Refresh').click();
    await expect(renewButton(page)).toBeVisible();
    expect(google.reads).toHaveLength(reads);
    if (reads === 2) {
      await tap(page, renewButton);
      await expect.poll(() => google.reads.length).toBe(3);
      await expect(button(page, 'Refresh')).not.toHaveAttribute('aria-disabled');
    }
  }
  await comeBack(page);
  await page.waitForTimeout(500); // long enough for a load that must not come
  await expect(renewButton(page)).toBeVisible();
  expect(google.reads).toHaveLength(4);
});

test.describe('Coming back to the app asks a database that never answered again', () => {
  test('and takes over what it keeps', async ({ page, google }) => {
    await start(page);
    await silence(page, 'opening');
    await reopen(page, 10);
    await expect(signInButton(page)).toBeVisible();
    await silence(page, null); // what was asked before is never answered
    await comeBack(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(notKept(page)).toHaveCount(0);
    expect(google.windows).toHaveLength(1);
  });

  test('and gives it the sign-in and the sheet it did not take', async ({ page, google }) => {
    await page.clock.setFixedTime(NOON);
    await silenceFirst(page, 'opening');
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(notKept(page)).toBeVisible();
    await page.waitForTimeout(PATIENCE_MS);
    await silence(page, null);
    await comeBack(page);
    await expect(notKept(page)).toHaveCount(0);
    await reopen(page, 1);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect([google.windows.length, google.pickers.length]).toEqual([1, 1]);
  });
});

test.describe('The first return to the app after the storage recovers is enough', () => {
  /** What used the database last, while it was silent. */
  const LAST_USES: [string, ((page: Page) => Promise<unknown>) | null][] = [
    ['nothing more', null],
    ['a Refresh that kept its figures', (page) => button(page, 'Refresh').click()],
    ['a return to the app', comeBack],
  ];
  const openings = (page: Page) => page.evaluate(() => (window as any).held.length as number);
  for (const [last, use] of LAST_USES) {
    test(`after ${last}`, async ({ page, google }) => {
      await page.clock.setFixedTime(NOON);
      await silenceFirst(page, 'opening');
      await page.goto('./');
      await tap(page, signInButton);
      await pickFile(page);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      if (use !== null) {
        await page.waitForTimeout(PATIENCE_MS); // the uses before it were given up on
        const before = await openings(page);
        await use(page);
        await expect.poll(() => openings(page)).toBeGreaterThan(before);
        await expect.poll(() => google.reads.length).toBe(2);
        await page.waitForTimeout(300); // for the figures to be there and kept
      }
      await silence(page, null); // what was asked before is never answered
      await comeBack(page);
      await expect(notKept(page)).toHaveCount(0, { timeout: 1000 });
      await page.waitForTimeout(PATIENCE_MS); // what is given up on now says nothing new
      await expect(notKept(page)).toHaveCount(0);
      await reopen(page, 1);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      expect([google.windows.length, google.pickers.length]).toEqual([1, 1]);
    });
  }

  test('after the removal of a refused sign-in', async ({ page, google }) => {
    await page.clock.setFixedTime(NOON);
    await silenceFirst(page, 'opening');
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await page.waitForTimeout(PATIENCE_MS);
    google.withdrawTokens();
    await button(page, 'Refresh').click();
    await expect(renewButton(page)).toBeVisible();
    await silence(page, null);
    await comeBack(page);
    await expect.poll(() => keptSheet(page), { timeout: 1000 }).toBe(SHEET_ID);
  });
});

test.describe('When only the kept figures never come', () => {
  test('a load that fails still says so', async ({ page, google }) => {
    await start(page);
    await silence(page, 'figures');
    google.takeBack(SHEET_ID);
    await reopen(page, 1);
    await expect(page.getByRole('alert')).toContainText("The app can't open the sheet any more");
    await expect(pickButton(page)).toBeVisible();
    await expect(button(page, 'Refresh')).not.toHaveAttribute('aria-disabled');
  });

  test('a page whose sign-in ran out does not say that they were never loaded', async ({ page }) => {
    await start(page);
    await silence(page, 'figures');
    await reopen(page, 60);
    await expect(ranOut(page)).toContainText('This phone hasn’t given what it kept of All time yet.');
    await expect(main(page)).not.toContainText('was never loaded');
    await tap(page, renewButton);
    await expect(figure(page, 'Profit')).toHaveText('$300');
  });
});

test('With a database that answers at once, a good sign-in shows neither the sign-in button nor a wait', async ({ page, google }) => {
  await start(page);
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => seen.push(document.body?.innerText ?? '')).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const held = google.holdReads();
  await reopen(page, 10);
  await expect.poll(() => held.length).toBe(1);
  await expect(figure(page, 'Profit')).toHaveText('$300');
  await page.waitForTimeout(700); // past the moment after which a wait gets a word
  held[0]!.release();
  await expect(page.getByText('Checking your sheet')).toBeHidden();
  const seen = (await page.evaluate(() => (window as any).seen as string[])).join('\n');
  expect(seen).toContain('$300');
  for (const never of ['Sign in with Google', 'Renew sign-in', 'Looking for', NOT_KEPT]) expect(seen).not.toContain(never);
});
