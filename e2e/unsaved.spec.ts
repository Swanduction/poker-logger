// Bad signal: adds kept on the phone as Unsaved Entries until the player sees to them, and
// the app opening with the last figures it loaded while the PC can't be reached. What the
// page says of tries with equal values is e2e/doubts.spec.ts.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { sidewaysOverflow } from './layout.ts';
import { renamedScript, titled, withNextBuild } from './next-build.ts';
import {
  button,
  cells,
  changeStored,
  choose,
  comeBack,
  field,
  figure,
  fillLost,
  fillSession,
  isLoad,
  isWrite,
  LATE_EVENING,
  LOST,
  main,
  open,
  saved,
  switchTo,
} from './reading.ts';
import { expect, test, type App } from './serve.ts';
import { openUntilReplaced, troubleCache, WORKER, WORKER_BEFORE } from './silent-cache.ts';

test.use({
  seed: {
    sessions: [['2025-01-10', 4, 200], ['2026-03-10', 5, 100]],
    transfers: [['2026-01-01', 1000]],
  },
});

/** The part of the first screen that holds the Unsaved Entries. */
const kept = (page: Page): Locator => page.getByRole('region', { name: 'Kept on this phone' });
/** One Unsaved Entry, by its words. */
const entry = (page: Page, words: string): Locator => kept(page).getByRole('alert').filter({ hasText: words });
const writes = (app: App) => app.requests.filter(isWrite).length;

const WON = 'Dec 26, 2026, 2 hours, $80';

async function start(page: Page): Promise<void> {
  await page.clock.setFixedTime(LATE_EVENING);
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('$300');
}

/** Another page of the same phone. */
async function anotherPage(page: Page): Promise<Page> {
  const other = await page.context().newPage();
  await other.clock.setFixedTime(LATE_EVENING);
  await other.goto('/');
  return other;
}

/** Adds the lost Session, which fails for certain. */
async function failLost(page: Page, app: App): Promise<void> {
  await fillLost(page);
  app.sheet.failNext('did-not-happen', 'write');
  await button(page, 'Save').click();
  await expect(entry(page, LOST)).toContainText('Not saved:');
}

/** Faster than the page can disable the button. */
const tapTwice = (tapped: Locator): Promise<void> =>
  tapped.evaluate((el: HTMLButtonElement) => {
    el.click();
    el.click();
  });

/** Waits until the service worker is in charge and keeps the page with its files. */
const installed = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    while (!navigator.serviceWorker.controller || !(await caches.match('/'))) await new Promise((r) => setTimeout(r, 10));
  });

test.describe('An Unsaved Entry', () => {
  test.beforeEach(({ page }) => start(page));

  test('is stored before it is sent, so closing the app while it saves loses nothing', async ({ page, context, app }) => {
    await fillLost(page);
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await page.close();

    const again = await context.newPage();
    await again.goto('/');
    await expect(entry(again, LOST)).toContainText('It may have been saved:');
    await expect(main(again)).not.toContainText('Not saved');
    await expect(button(entry(again, LOST), 'Retry')).toBeEnabled();
    held.release();
  });

  test('comes from an add that fails, on the first screen, with why, and in no figure or list', async ({ page, app }) => {
    await failLost(page, app);
    await expect(entry(page, LOST)).toContainText('The sheet could not be reached.');
    await expect(page.getByRole('form')).toHaveCount(0);
    expect(await sidewaysOverflow(page)).toBe(0);

    await page.reload();
    await expect(entry(page, LOST)).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(figure(page, 'Hours')).toHaveText('9');
    await page.getByText('Show as a table').click();
    expect(await cells(page.getByRole('table', { name: 'Profit by date' }))).toHaveLength(2);
    await open(page, 'Sessions');
    expect(await cells(page.getByRole('table', { name: 'Sessions' }))).toEqual([['Mar 10, 2026', '5', '$100'], ['Jan 10, 2025', '4', '$200']]);
    await open(page, 'Months');
    expect(await cells(page.getByRole('table'))).toHaveLength(2);
    expect(app.sheet.rows('sessions')).toHaveLength(2);
  });

  test('from a Transfer is kept too', async ({ page, app }) => {
    await page.getByRole('link', { name: 'Add Transfer' }).click();
    await page.getByRole('radio', { name: 'Money out' }).check();
    await field(page, 'Amount').fill('75.50');
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await expect(entry(page, 'Dec 26, 2026, −$75.50')).toContainText('Not saved:');
    await page.reload();
    await expect(figure(page, 'Bankroll')).toHaveText('$1,300');
    await button(entry(page, 'Dec 26, 2026, −$75.50'), 'Retry').click();
    await expect(figure(page, 'Bankroll')).toHaveText('$1,224.50');
  });

  test('is not sent without a tap: not on opening the app, nor when the signal returns', async ({ page, context, app }) => {
    await fillLost(page);
    await context.setOffline(true);
    await button(page, 'Save').click();
    // The phone knew it was offline, so nothing left it: that is certain.
    await expect(entry(page, LOST)).toContainText('Not saved:');
    await expect(entry(page, LOST)).toContainText('Your phone is offline');
    expect(writes(app)).toBe(0);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.reload();
    await expect(entry(page, LOST)).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    const other = await anotherPage(page);
    await expect(entry(other, LOST)).toBeVisible();
    await page.bringToFront();
    await page.waitForTimeout(500); // anything sent on its own would be out by now
    expect(writes(app)).toBe(0);
  });

  test('whose first try did land shows the match on a retry, and can be discarded', async ({ page, app }) => {
    await fillLost(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toContainText('It may have been saved:');

    await button(entry(page, LOST), 'Retry').click();
    await expect(entry(page, LOST)).toContainText('Your sheet already has this Session. Is this another one?');
    // Still so when the app is opened again: "Not saved" would be wrong.
    await page.reload();
    await expect(entry(page, LOST)).toContainText('Your sheet already has this Session. Is this another one?');
    await expect(main(page)).not.toContainText('Not saved');
    await button(entry(page, LOST), 'Discard').click();
    await button(entry(page, LOST), 'Yes, discard it').click();
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.rows('sessions').filter(([date]) => date === '2026-12-26')).toHaveLength(1);
  });

  test('that matches a row can be saved as another one', async ({ page, app }) => {
    await failLost(page, app);
    app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150]]);
    await button(entry(page, LOST), 'Retry').click();
    await button(entry(page, LOST), 'Save anyway').dblclick();
    await expect(saved(page)).toContainText(LOST);
    await expect(kept(page)).toBeHidden();
    await expect(figure(page, 'Profit')).toHaveText('$0');
    expect(app.sheet.writes).toBe(1);
  });

  test('goes, and joins the figures, when a retry saves it; a failed one keeps it; two taps send one', async ({ page, app }) => {
    await failLost(page, app);
    app.sheet.failNext('did-not-happen', 'write');
    await tapTwice(button(entry(page, LOST), 'Retry'));
    await expect.poll(() => writes(app)).toBe(2);
    await expect(button(entry(page, LOST), 'Retry')).toBeEnabled();
    await expect(entry(page, LOST)).toContainText('Not saved:');

    const held = app.sheet.holdNext('write');
    await tapTwice(button(entry(page, LOST), 'Retry'));
    await held.reached;
    held.release();
    await expect(saved(page)).toContainText(LOST);
    await expect(kept(page)).toBeHidden();
    await expect(figure(page, 'Profit')).toHaveText('$150');
    expect(writes(app)).toBe(3);
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$150');
    await expect(kept(page)).toBeHidden();
  });

  test('cannot be retried, edited or discarded while it is on its way', async ({ page, app }) => {
    await failLost(page, app);
    const held = app.sheet.holdNext('write');
    await button(entry(page, LOST), 'Retry').click();
    await held.reached;
    await expect(entry(page, LOST)).toContainText('Still saving:');
    for (const name of ['Retry', 'Edit', 'Discard']) await expect(button(entry(page, LOST), name)).toBeDisabled();
    held.release();
    await expect(saved(page)).toBeVisible();
  });

  test('can be edited, with everything as it was typed, and then retried', async ({ page, app }) => {
    await page.getByRole('link', { name: 'Add Session' }).click();
    await field(page, 'Hours').fill('4.50');
    await button(page, 'Enter buy-in and cash-out instead').click();
    await field(page, 'Total buy-in').fill('600');
    await field(page, 'Cash-out').fill('450');
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toBeVisible();
    await page.reload();

    await button(entry(page, LOST), 'Edit').click();
    await expect(field(page, 'Hours')).toHaveValue('4.50');
    await expect(field(page, 'Total buy-in')).toHaveValue('600');
    await field(page, 'Cash-out').fill('680');
    await field(page, 'Hours').fill('2');
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText(WON);
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.rows('sessions').slice(2)).toEqual([['2026-12-26', 2, 80]]);
  });

  test('left in the middle of an edit stays as it was', async ({ page, app }) => {
    await failLost(page, app);
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('9');
    await expect(entry(page, LOST)).toBeVisible();
    await page.goBack();
    await expect(button(entry(page, LOST), 'Retry')).toBeVisible();

    // Opened again at the form's own address, the app shows the entry.
    await button(entry(page, LOST), 'Edit').click();
    await expect(field(page, 'Hours')).toHaveValue('4.5');
    await page.reload();
    await expect(button(entry(page, LOST), 'Retry')).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect(writes(app)).toBe(1);
  });

  test('edited after its first try may have landed leaves word of the first values', async ({ page, app }) => {
    await fillLost(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('5');
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await expect(entry(page, 'Dec 26, 2026, 5 hours, −$150')).toContainText('Not saved:');
    await page.reload();
    await expect(page.getByRole('alert').filter({ hasText: `It may have been saved: ${LOST}` })).toContainText('Look for it in the list');
    await expect(entry(page, 'Dec 26, 2026, 5 hours, −$150')).toContainText('Not saved:');
  });

  test('that matches a row after an edit is discarded from its form only after a confirmation', async ({ page, app }) => {
    app.sheet.putRows('sessions', [['2026-12-26', 5, -150]]);
    await failLost(page, app);
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('5');
    await button(page, 'Save').click();
    const form = page.getByRole('form');
    await button(form, 'Don’t save').click();
    await expect(form).toContainText('Discard it? It goes from this phone.');
    await button(form, 'Keep it').click();
    await expect(button(form, 'Save anyway')).toBeVisible();
    await open(page, 'Figures');
    const five = entry(page, 'Dec 26, 2026, 5 hours, −$150');
    await expect(five).toBeVisible();

    await button(five, 'Edit').click();
    await button(page, 'Save').click();
    await button(form, 'Don’t save').click();
    await button(form, 'Yes, discard it').click();
    await expect(figure(page, 'Profit')).toBeVisible();
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.writes).toBe(0);
  });

  test('is discarded only after a confirmation', async ({ page, app }) => {
    await failLost(page, app);
    await button(entry(page, LOST), 'Discard').click();
    await button(entry(page, LOST), 'Keep it').click();
    await button(entry(page, LOST), 'Discard').click();
    await expect(entry(page, LOST)).toContainText('Discard it?');
    await button(entry(page, LOST), 'Yes, discard it').click();
    await expect(kept(page)).toBeHidden();
    await page.reload();
    await expect(figure(page, 'Profit')).toBeVisible();
    await expect(kept(page)).toBeHidden();
    expect(writes(app)).toBe(1);
  });

  test('is kept beside others, equal ones too, and each is seen to by itself', async ({ page, app }) => {
    await failLost(page, app);
    await fillSession(page, '2', 'Won', '80');
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await expect(entry(page, WON)).toBeVisible();
    await fillLost(page);
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toHaveCount(2);

    await page.reload();
    await button(entry(page, WON), 'Retry').click();
    await expect(saved(page)).toContainText(WON);
    await expect(entry(page, WON)).toHaveCount(0);
    await expect(entry(page, LOST)).toHaveCount(2);
    await page.reload();
    await expect(entry(page, LOST)).toHaveCount(2);
  });

  test('is kept when the app updates, and the next opening uses the new version', async ({ page, app }) => {
    await installed(page);
    await failLost(page, app);
    await withNextBuild((index, dir) => titled(renamedScript(index, dir, 'ABCD2345'), 'Next build'), async (build) => {
      await app.stop();
      await app.start({ pageDir: build });

      await page.goto('about:blank');
      await page.goto('/');
      await expect(page).toHaveTitle('Next build');
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await expect(entry(page, LOST)).toBeVisible();

      // The new version is the one that opens without the server.
      await expect.poll(() => page.evaluate(async () => (await (await caches.match('/'))!.text()).includes('Next build'))).toBe(true);
      await app.stop();
      await page.reload();
      await expect(page).toHaveTitle('Next build');
      await expect(entry(page, LOST)).toBeVisible();
    });
  });
});

test.describe('With the app open twice', () => {
  test.beforeEach(({ page }) => start(page));

  test('an entry saved or discarded in one is gone from the other', async ({ page, app }) => {
    const other = await anotherPage(page);
    await failLost(page, app);
    await expect(entry(other, LOST)).toContainText('Not saved:');
    await button(entry(other, LOST), 'Retry').click();
    await expect(saved(other)).toBeVisible();
    await expect(kept(page)).toBeHidden();

    await fillSession(page, '2', 'Won', '80');
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
    await button(entry(page, WON), 'Discard').click();
    await button(entry(page, WON), 'Yes, discard it').click();
    await expect(kept(other)).toBeHidden();
    expect(writes(app)).toBe(3);
  });

  test('what one saves joins the figures and lists of the other', async ({ page, app }) => {
    await start(page);
    const other = await anotherPage(page);
    await expect(figure(other, 'Profit')).toHaveText('$300');
    await failLost(page, app);
    await expect(entry(other, LOST)).toBeVisible();
    await button(entry(page, LOST), 'Retry').click();
    await expect(kept(other)).toBeHidden();
    await expect(figure(other, 'Profit')).toHaveText('$150');
    await open(other, 'Sessions');
    expect(await cells(other.getByRole('table', { name: 'Sessions' }))).toHaveLength(3);

    // An edit too, and one whose load fails there says so.
    await open(page, 'Sessions');
    await page.getByRole('link', { name: /Edit the Session of Mar 10/ }).click();
    await field(page, 'Result').fill('90');
    app.answer502(({ method }) => method === 'GET');
    await button(page, 'Save').click();
    await expect(other.getByRole('alert')).toContainText('Your entry was saved, but the figures are out of date');
    expect(writes(app)).toBe(3);
  });

  test('an entry on its way from one cannot be touched in the other, and is in doubt if that one closes', async ({ page, app }) => {
    const other = await anotherPage(page);
    await fillLost(page);
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await expect(entry(other, LOST)).toContainText('Still saving:');
    for (const name of ['Retry', 'Edit', 'Discard']) await expect(button(entry(other, LOST), name)).toBeDisabled();
    await page.close();
    await expect(entry(other, LOST)).toContainText('It may have been saved:');
    await expect(button(entry(other, LOST), 'Retry')).toBeEnabled();
    held.release();
  });

  test('a tap in both at once sends the entry once', async ({ page, app }) => {
    const other = await anotherPage(page);
    await failLost(page, app);
    await expect(entry(other, LOST)).toBeVisible();
    // Neither has heard from the other when it is tapped.
    const tap = (it: Page) => button(entry(it, LOST), 'Retry').evaluate((retry: HTMLButtonElement) => retry.click());
    await Promise.all([tap(page), tap(other)]);
    await expect(kept(page)).toBeHidden();
    await expect(kept(other)).toBeHidden();
    await page.waitForTimeout(300); // a second one would be out by now
    expect(app.sheet.rows('sessions')).toHaveLength(3);
    expect(writes(app)).toBe(2);
  });

  test('a page that missed the news sends nothing for an entry that is gone', async ({ page, app }) => {
    const other = await page.context().newPage();
    await other.addInitScript(() => {
      BroadcastChannel.prototype.postMessage = () => {};
      Object.defineProperty(BroadcastChannel.prototype, 'onmessage', { set() {} });
    });
    await failLost(page, app);
    await other.goto('/');
    await expect(entry(other, LOST)).toBeVisible();
    await button(entry(page, LOST), 'Retry').click();
    await expect(kept(page)).toBeHidden();
    await expect(entry(other, LOST)).toBeVisible();
    await button(entry(other, LOST), 'Retry').click();
    await expect(kept(other)).toBeHidden();
    expect(writes(app)).toBe(2);
  });

  test('a form open on an entry the other has saved says so, keeps what is typed on screen, and sends nothing', async ({ page, app }) => {
    const other = await anotherPage(page);
    await failLost(page, app);
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('7');
    await button(entry(other, LOST), 'Retry').click();
    await expect(page.getByRole('form').getByRole('alert')).toContainText('saved, discarded or changed in another window');
    await expect(field(page, 'Hours')).toHaveValue('7');
    await page.getByRole('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    await button(page, 'Back').click();
    await expect(figure(page, 'Profit')).toBeVisible();
    expect(writes(app)).toBe(2);
  });
});

test.describe('When the phone’s storage gives trouble', () => {
  test('that refuses an entry, the page says it is not kept, and its form stays open', async ({ page, app }) => {
    await page.addInitScript(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('no room', 'QuotaExceededError');
      };
    });
    await start(page);
    await fillLost(page);
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    const form = page.getByRole('form');
    await expect(form).toContainText('This phone could not keep the entry');
    held.release();
    await expect(form).toContainText('Not saved.');
    await expect(form).toContainText('This phone could not keep the entry');
    await expect(field(page, 'Hours')).toHaveValue('4.5');

    // Left, it is still there while the app is open, with the same warning.
    await button(page, 'Cancel').click();
    await expect(entry(page, LOST)).toContainText('could not keep it');
    await button(entry(page, LOST), 'Retry').click();
    await expect(saved(page)).toBeVisible();
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  test('that opens nothing at all, an add still works', async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException('not here', 'SecurityError');
      };
    });
    await start(page);
    await expect(page.getByRole('alert')).toContainText('This phone’s storage could not be read.');
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(saved(page)).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$150');
  });

  /** As when Chrome is told that this site may keep no data. */
  const denyStorage = () => {
    const denied = () => new DOMException('denied', 'SecurityError');
    IDBFactory.prototype.open = () => {
      throw denied();
    };
    LockManager.prototype.request = () => Promise.reject(denied());
    LockManager.prototype.query = () => Promise.reject(denied());
  };

  test('that is denied to the site, a save ends by saying nothing was sent, with everything still typed', async ({ page, app }) => {
    await page.addInitScript(denyStorage);
    await start(page);
    await fillLost(page);
    await button(page, 'Save').click();
    const form = page.getByRole('form');
    await expect(form.getByRole('alert')).toContainText('Not saved.');
    await expect(form.getByRole('alert')).toContainText('nothing was sent');
    await expect(field(page, 'Hours')).toHaveValue('4.5');
    await expect(field(page, 'Result')).toHaveValue('150');
    await expect(button(page, 'Save')).toBeEnabled();
    expect(writes(app)).toBe(0);

    await open(page, 'Sessions');
    await page.getByRole('link', { name: /Edit the Session of Mar 10/ }).click();
    await field(page, 'Hours').fill('6');
    await button(page, 'Save').click();
    await expect(form.getByRole('alert')).toContainText('nothing was sent');
    await expect(field(page, 'Hours')).toHaveValue('6');
    expect(writes(app)).toBe(0);
  });

  test('that is denied since an entry was kept, a retry ends by saying nothing was sent, and the entry stays', async ({ page, app }) => {
    await start(page);
    await failLost(page, app);
    await page.evaluate(denyStorage);
    await button(entry(page, LOST), 'Retry').click();
    await expect(page.getByRole('alert').filter({ hasText: 'Not sent:' })).toContainText('nothing was sent');
    await expect(button(entry(page, LOST), 'Retry')).toBeEnabled();
    expect(writes(app)).toBe(1);
  });

  test('that no longer takes changes, a kept entry is not sent, since a lost answer could not be noted', async ({ page, app }) => {
    await start(page);
    await failLost(page, app);
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('no room', 'QuotaExceededError');
      };
    });
    await button(entry(page, LOST), 'Retry').click();
    await expect(page.getByRole('alert').filter({ hasText: 'Not sent:' })).toContainText('nothing was sent');
    expect(writes(app)).toBe(1);
    await page.reload();
    await expect(entry(page, LOST)).toContainText('Not saved:');
  });

  test('a damaged entry is reported, with what is left of it, until the player discards it', async ({ page, app }) => {
    await start(page);
    await failLost(page, app);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const asked = indexedDB.open('poker-logger');
          asked.onsuccess = () => {
            const transaction = asked.result.transaction('tries', 'readwrite');
            transaction.objectStore('tries').put({ entry: { kind: 'session', value: { date: '2026-12-20', hours: 'x' } } }, 'broken');
            transaction.oncomplete = () => resolve(asked.result.close());
            transaction.onerror = () => reject(transaction.error);
          };
        }),
    );
    await page.reload();
    const damaged = page.getByRole('alert').filter({ hasText: 'can’t be read' });
    await expect(damaged).toContainText('2026-12-20');
    // The others are fine, and seeing to one leaves the damaged one be.
    await button(entry(page, LOST), 'Retry').click();
    await expect(saved(page)).toBeVisible();
    await expect(damaged).toBeVisible();
    await button(damaged, 'Discard').click();
    await button(damaged, 'Yes, discard it').click();
    await expect(damaged).toHaveCount(0);
    await page.reload();
    await expect(figure(page, 'Profit')).toBeVisible();
    await expect(damaged).toHaveCount(0);
  });
});

test('Coming back to the app loads its figures afresh, and sends no entry', async ({ page, app }) => {
  await start(page);
  await failLost(page, app);
  app.sheet.putRows('sessions', [['2026-12-27', 1, 50]]);
  await comeBack(page);
  await expect(figure(page, 'Profit')).toHaveText('$350');
  await expect(entry(page, LOST)).toBeVisible();
  expect(writes(app)).toBe(1);
});

test.describe('When the app switches between made-up data and the player’s own sheet', () => {
  const label = (page: Page) => page.getByText('Made-up data', { exact: true });

  for (const [from, madeUp, why] of [
    ['made-up data', true, 'made before the app showed your own sheet'],
    ['their own sheet', false, 'for your own sheet'],
  ] as const) {
    test.describe(`from ${from}`, () => {
      test.beforeEach(async ({ page, app }) => {
        await switchTo(app, { madeUp });
        await start(page);
      });

      test('a kept entry is refused, and can be discarded', async ({ page, app }) => {
        await failLost(page, app);
        await switchTo(app, { madeUp: !madeUp });
        const before = app.sheet.writes;
        for (const reopened of [false, true]) {
          if (reopened) await page.reload();
          await expect(entry(page, LOST)).toBeVisible();
          const sent = writes(app);
          await button(entry(page, LOST), 'Retry').click();
          await expect.poll(() => writes(app)).toBe(sent + 1);
          await expect(button(entry(page, LOST), 'Retry')).toBeEnabled();
          await expect(entry(page, LOST)).toContainText('Not saved:');
          await expect(entry(page, LOST)).toContainText(why);
          await expect(label(page)).toHaveCount(madeUp ? 0 : 1);
        }
        // Edited, it is still for the sheet it was made for. What is typed over made-up data
        // isn't kept as being for their own sheet: the form says so, and the entry stays as it was.
        await button(entry(page, LOST), 'Edit').click();
        await field(page, 'Hours').fill('2');
        await button(page, 'Save').click();
        const edited = entry(page, 'Dec 26, 2026, 2 hours, −$150');
        await expect(madeUp ? edited : page.getByRole('form')).toContainText(why);
        expect(app.sheet.writes).toBe(before);
        if (!madeUp) await button(page, 'Cancel').click();
        const left = madeUp ? edited : entry(page, LOST);
        await button(left, 'Discard').click();
        await button(left, 'Yes, discard it').click();
        await expect(kept(page)).toBeHidden();
      });

      test('a form left open is refused, whether or not the page has loaded the other since', async ({ page, app }) => {
        const before = app.sheet.writes;
        for (const loaded of [false, true]) {
          await fillLost(page);
          await switchTo(app, { madeUp: !madeUp });
          if (loaded) {
            await comeBack(page);
            await expect(label(page)).toHaveCount(madeUp ? 0 : 1);
          }
          await button(page, 'Save').click();
          await expect(entry(page, LOST)).toContainText(why);
          await expect(label(page)).toHaveCount(madeUp ? 0 : 1);
          await button(entry(page, LOST), 'Discard').click();
          await button(entry(page, LOST), 'Yes, discard it').click();
          await expect(kept(page)).toBeHidden();
          await switchTo(app, { madeUp });
          await page.reload();
          await expect(label(page)).toHaveCount(madeUp ? 1 : 0);
        }

        await open(page, 'Sessions');
        await page.getByRole('link', { name: /Edit the Session of Mar 10/ }).click();
        await field(page, 'Hours').fill('6');
        await switchTo(app, { madeUp: !madeUp });
        await button(page, 'Save').click();
        await expect(page.getByRole('form').getByRole('alert')).toContainText(why);
        await expect(field(page, 'Hours')).toHaveValue('6');
        expect(app.sheet.writes).toBe(before);
      });

      test('figures of the one are never shown as the other’s, though loading fails', async ({ page, app }) => {
        await switchTo(app, { madeUp: !madeUp });
        app.sheet.failNext('did-not-happen', 'read');
        await button(page, 'Refresh').click();
        await expect(page.getByRole('alert')).toContainText('All time could not be loaded.');
        await expect(label(page)).toHaveCount(madeUp ? 0 : 1);
        await expect(page.locator('dl')).toHaveCount(0);
      });
    });
  }

  test('the same values saved in the one say nothing of an entry in doubt at the other', async ({ page, app }) => {
    await start(page);
    await fillLost(page);
    app.sheet.failNext('unknown-and-not-written');
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toContainText('It may have been saved:');
    await switchTo(app, { madeUp: false });
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText(LOST);
    await expect(entry(page, LOST)).toContainText('It may have been saved:');
  });

  test('a kept entry that does not say which it is for counts as made-up', async ({ page, app }) => {
    await start(page);
    await failLost(page, app);
    await changeStored(page, 'tries', { madeUp: undefined });
    await switchTo(app, { madeUp: false });
    await page.reload();
    await button(entry(page, LOST), 'Retry').click();
    await expect(entry(page, LOST)).toContainText('made before the app showed your own sheet');
    expect(app.sheet.rows('sessions')).toHaveLength(2);
  });

  test('an entry saved before anything has loaded is for the player’s own sheet when this phone last showed that', async ({ page, app }) => {
    await switchTo(app, { madeUp: false });
    await start(page);
    app.leaveUnanswered(isLoad);
    await page.reload();
    await expect(page.getByText('Loading…')).toBeVisible();
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  test('an entry saved while the page shows no data yet is asked about, though this phone last showed made-up data', async ({ page, app }) => {
    await start(page);
    await switchTo(app, { madeUp: false });
    app.leaveUnanswered(isLoad);
    await page.reload();
    await expect(page.getByText('Loading…')).toBeVisible();
    await expect(label(page)).toHaveCount(0);
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toContainText('does not say which sheet it is for');
    expect(app.sheet.writes).toBe(0);

    app.answerNormally();
    await comeBack(page);
    await expect(entry(page, LOST)).toContainText('The app now shows your own sheet. Is this Session for it?');
    expect(app.sheet.writes).toBe(0);
    await button(entry(page, LOST), 'Yes, save it').click();
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions').slice(2)).toEqual([['2026-12-26', 4.5, -150]]);
  });

  /** How an entry comes to be typed while made-up data shows. Each leaves its form filled in, or the entry kept. */
  const TYPED_OVER_MADE_UP: Record<string, (page: Page, app: App) => Promise<void>> = {
    'just loaded': (page) => fillLost(page),
    'kept on the phone': async (page, app) => {
      app.answer502(isLoad);
      await page.reload();
      await expect(label(page)).toBeVisible();
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await fillLost(page);
    },
    'kept on the phone, and shown only once the form was open': async (page, app) => {
      app.leaveUnanswered(isLoad);
      await page.reload();
      await expect(page.getByText('Loading…')).toBeVisible();
      await fillLost(page);
      await expect(label(page)).toHaveCount(0);
      app.answer502(isLoad);
      await comeBack(page);
      await expect(label(page)).toBeVisible();
      await field(page, 'Hours').fill('4.5');
    },
    'in the version before, which kept the entry': (page, app) => failLost(page, app),
    'in a version before that, which did not note the sheet': async (page, app) => {
      await failLost(page, app);
      await changeStored(page, 'tries', { madeUp: undefined });
    },
  };
  for (const [how, type] of Object.entries(TYPED_OVER_MADE_UP)) {
    test(`an entry typed over made-up data never reaches the player’s own sheet: ${how}`, async ({ page, app }) => {
      await start(page);
      await type(page, app);
      await switchTo(app, { madeUp: false });
      const before = app.sheet.writes;
      const refused = async (it: Page, words: string, sent: number) => {
        await expect.poll(() => writes(app)).toBe(sent + 1);
        await expect(entry(it, words)).toContainText('made before the app showed your own sheet');
        await expect(button(entry(it, words), 'Retry')).toBeEnabled();
        await expect(main(it)).not.toContainText('Is this Session for it?');
        expect(app.sheet.writes).toBe(before);
      };

      if ((await page.getByRole('form').count()) > 0) {
        const sent = writes(app);
        await button(page, 'Save').click(); // the page hasn't heard of the switch
        await refused(page, LOST, sent);
      }
      app.answerNormally();
      await page.reload();
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await expect(label(page)).toHaveCount(0);

      const other = await anotherPage(page);
      await expect(figure(other, 'Profit')).toHaveText('$300');
      let words = LOST;
      for (const [i, it] of [page, other].entries()) {
        await it.bringToFront();
        let sent = writes(app);
        await button(entry(it, words), 'Retry').click();
        await refused(it, words, sent);

        sent = writes(app);
        await button(entry(it, words), 'Edit').click();
        await field(it, 'Hours').fill(String(i + 2));
        await button(it, 'Save').click();
        words = `Dec 26, 2026, ${i + 2} hours, −$150`;
        await refused(it, words, sent);
      }
      expect(app.sheet.rows('sessions')).toHaveLength(2);
    });
  }
});

test.describe('An entry saved before this phone has loaded anything', () => {
  /** Opens the app for the first time, its figures unanswered, and types the lost Session, or what `fill` does. */
  async function typeUnseen(page: Page, app: App, madeUp: boolean, fill = fillLost): Promise<void> {
    await switchTo(app, { madeUp });
    await page.clock.setFixedTime(LATE_EVENING);
    app.leaveUnanswered(isLoad);
    await page.goto('/');
    await expect(page.getByText('Loading…')).toBeVisible();
    await fill(page);
  }
  /** The same, and saves it. */
  async function saveUnseen(page: Page, app: App, madeUp: boolean, fill = fillLost): Promise<void> {
    await typeUnseen(page, app, madeUp, fill);
    await button(page, 'Save').click();
    await expect.poll(() => writes(app)).toBe(1);
  }

  test('is not refused for good: once the page shows the player’s own sheet, they can say it is for it', async ({ page, app }) => {
    await saveUnseen(page, app, false);
    await expect(entry(page, LOST)).toContainText('Not saved:');
    await expect(entry(page, LOST)).toContainText('does not say which sheet it is for');
    // Not asked while the page doesn't know which sheet it shows either.
    await page.reload();
    await expect(button(entry(page, LOST), 'Retry')).toBeVisible();

    app.answerNormally();
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(entry(page, LOST)).toContainText('The app now shows your own sheet. Is this Session for it?');
    expect(app.sheet.writes).toBe(0);
    await button(entry(page, LOST), 'Yes, save it').click();
    await expect(saved(page)).toContainText(LOST);
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.rows('sessions').slice(2)).toEqual([['2026-12-26', 4.5, -150]]);
  });

  /** The question in the form on screen. */
  const question = (page: Page) => page.getByRole('form').getByRole('alert');
  const TWO_HOURS = 'Dec 26, 2026, 2 hours, −$150';

  test('is asked about in its form too: edited, it goes to the player’s own sheet only once they say so', async ({ page, app }) => {
    await saveUnseen(page, app, false);
    app.answerNormally();
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');

    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('3');
    await button(page, 'Save').dblclick(); // a second tap doesn't answer what the first one brings up
    await expect(question(page)).toContainText('Dec 26, 2026, 3 hours, −$150. The app now shows your own sheet. Is this Session for it?');
    await button(page, 'Cancel').click();
    await expect(entry(page, LOST)).toContainText('Is this Session for it?');

    await button(entry(page, LOST), 'Edit').click();
    await button(page, 'Save').click();
    await expect(question(page)).toContainText(LOST);
    await field(page, 'Hours').fill('2'); // the answer would have been for the values before
    await expect(question(page)).toHaveCount(0);
    await button(page, 'Save').click();
    await expect(question(page)).toContainText(TWO_HOURS);
    expect(writes(app)).toBe(1);
    expect(app.sheet.writes).toBe(0);

    await button(page, 'Yes, save it').click();
    await expect(saved(page)).toContainText(TWO_HOURS);
    await expect(kept(page)).toBeHidden();
    expect(app.sheet.rows('sessions').slice(2)).toEqual([['2026-12-26', 2, -150]]);
  });

  test('is not written unasked from its form while the page loads, though this phone has shown the player’s own sheet since', async ({ page, app }) => {
    await saveUnseen(page, app, false);
    app.answerNormally();
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    app.leaveUnanswered(isLoad);
    await page.reload();
    await expect(page.getByText('Loading…')).toBeVisible();
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('2');
    await button(page, 'Save').click();
    await expect(entry(page, TWO_HOURS)).toContainText('does not say which sheet it is for');
    expect(writes(app)).toBe(2);
    expect(app.sheet.writes).toBe(0);
  });

  test('is asked about in the form that is still open because the phone could not keep it', async ({ page, app }) => {
    await page.addInitScript(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('no room', 'QuotaExceededError');
      };
    });
    await saveUnseen(page, app, false);
    await expect(page.getByRole('form')).toContainText('does not say which sheet it is for');
    app.answerNormally();
    const loaded = page.waitForResponse((res) => res.url().includes('/api/results'));
    await comeBack(page);
    await (await loaded).finished();
    await button(page, 'Save').click();
    await expect(page.getByRole('form')).toContainText('The app now shows your own sheet. Is this Session for it?');
    expect(app.sheet.writes).toBe(0);
    await button(page, 'Yes, save it').click();
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  /** The kept entry while the page shows made-up data, though the server is on the player's own sheet by now. */
  async function overStaleMadeUp(page: Page, app: App, kind: keyof typeof KINDS = 'Session'): Promise<void> {
    await saveUnseen(page, app, false, KINDS[kind].fill);
    await switchTo(app, { madeUp: true });
    app.answerNormally();
    await page.reload();
    await expect(entry(page, KINDS[kind].words)).toContainText(`The app now shows made-up data. Is this ${kind} for it?`);
    await switchTo(app, { madeUp: false });
  }

  test('typed over made-up data in its form is asked about once the app shows the player’s own sheet, and stays as it was meanwhile', async ({ page, app }) => {
    await overStaleMadeUp(page, app);
    await button(entry(page, LOST), 'Edit').click();
    await field(page, 'Hours').fill('2');
    await button(page, 'Save').click();
    await expect(question(page)).toContainText('The app now shows made-up data. Is this Session for it?');
    await comeBack(page);
    await expect(question(page)).toContainText(`${TWO_HOURS}. The app now shows your own sheet. Is this Session for it?`);
    await button(page, 'Cancel').click();
    await expect(entry(page, LOST)).toContainText('The app now shows your own sheet. Is this Session for it?');
    expect(writes(app)).toBe(1);
  });

  /** How a press on `what` begins, and how it ends. */
  const PRESSES = {
    finger: async (page: Page, what: Locator) => {
      const { x, y } = (await what.boundingBox())!;
      await page.mouse.move(x + 10, y + 10);
      await page.mouse.down();
      return () => page.mouse.up();
    },
    'Space bar': async (page: Page, what: Locator) => {
      await what.focus();
      await page.keyboard.down(' ');
      return () => page.keyboard.up(' ');
    },
  };
  for (const [how, press] of Object.entries(PRESSES)) {
    for (const where of ['notice', 'form'] as const) {
      test(`gets no yes from a press that began over the other sheet’s question: ${how}, in the ${where}`, async ({ page, app }) => {
        await overStaleMadeUp(page, app);
        if (where === 'form') {
          await button(entry(page, LOST), 'Edit').click();
          await button(page, 'Save').click();
        }
        const asking = where === 'form' ? question(page) : entry(page, LOST);
        await expect(asking).toContainText('made-up data. Is this Session for it?');
        const release = await press(page, button(page, 'Yes, save it'));
        await comeBack(page);
        await expect(asking).toContainText('your own sheet. Is this Session for it?');
        await release();
        await page.waitForTimeout(300); // anything sent would be out by now
        expect(writes(app)).toBe(1);
        await expect(asking).toContainText('your own sheet. Is this Session for it?');

        await button(page, 'Yes, save it').click();
        await expect(saved(page)).toContainText(LOST);
        expect(app.sheet.rows('sessions')).toHaveLength(3);
      });
    }
  }

  test('gets no "Save anyway" from a press that began before the app showed the other sheet', async ({ page, app }) => {
    app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150]]);
    await saveUnseen(page, app, false);
    app.answerNormally();
    await page.reload();
    await button(entry(page, LOST), 'Yes, save it').click();
    await expect(entry(page, LOST)).toContainText('Your sheet already has this Session.');
    const release = await PRESSES.finger(page, button(entry(page, LOST), 'Save anyway'));
    await switchTo(app, { madeUp: true });
    await comeBack(page);
    await expect(page.getByText('Made-up data', { exact: true })).toBeVisible();
    await expect(entry(page, LOST)).toContainText('Your own sheet already had this Session when it was sent.');
    const sent = writes(app);
    await release();
    await page.waitForTimeout(300); // anything sent would be out by now
    expect(writes(app)).toBe(sent);
    expect(app.sheet.writes).toBe(0);
  });

  for (const kind of ['Session', 'Transfer'] as const) {
    for (const loads of ['before', 'after'] as const) {
      test(`said to be for the own sheet elsewhere, takes nothing unasked that is typed over made-up data: a ${kind}, saved ${loads} that page loads`, async ({ page, app }) => {
        const { words, amount, row, tab } = KINDS[kind];
        await overStaleMadeUp(page, app, kind);
        const other = await anotherPage(page);
        app.sheet.failNext('did-not-happen', 'write');
        await button(entry(other, words), 'Yes, save it').click();
        await expect(entry(page, words)).toContainText('The sheet could not be reached.');
        await expect(page.getByText('Made-up data', { exact: true })).toBeVisible();

        await button(entry(page, words), 'Edit').click();
        await field(page, amount).fill('777');
        const sent = writes(app);
        if (loads === 'after') {
          await comeBack(page);
          await expect(page.getByText('Made-up data', { exact: true })).toBeHidden();
        }
        await button(page, 'Save').click();
        await expect(question(page)).toContainText(
          loads === 'after'
            ? `The app now shows your own sheet. Is this ${kind} for it?`
            : `This ${kind} is for your own sheet, and the app now shows made-up data, so it can’t be sent from here now.`,
        );
        if (loads === 'before') await expect(button(page, 'Yes, save it')).toHaveCount(0);
        expect(writes(app)).toBe(sent);
        await button(page, 'Cancel').click();

        // The kept one is as it was, and a correction typed over the own sheet needs no question.
        await comeBack(page);
        await expect(page.getByText('Made-up data', { exact: true })).toBeHidden();
        await button(entry(page, words), 'Edit').click();
        await field(page, amount).fill('160');
        await button(page, 'Save').click();
        await expect(saved(page)).toBeVisible();
        expect(app.sheet.rows(tab).at(-1)).toEqual([...row.slice(0, -1), -160]);
        expect(app.sheet.writes).toBe(1);
      });
    }
  }

  test('keeps what another page was told of it, when this one could not store how its own try ended', async ({ page, app }) => {
    await saveUnseen(page, app, false);
    await switchTo(app, { madeUp: true });
    app.answer502(isLoad);
    await page.reload();
    await expect(main(page)).toContainText('never loaded on this phone');
    // The phone takes the start of the next try, and nothing after it.
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      let taken = 0;
      IDBObjectStore.prototype.put = function (...given) {
        if (++taken > 1) throw new DOMException('no room', 'QuotaExceededError');
        return put.apply(this, given);
      };
      Object.assign(window, { roomAgain: () => (IDBObjectStore.prototype.put = put) });
    });
    app.sheet.failNext('did-not-happen', 'write');
    await button(entry(page, LOST), 'Retry').click();
    await expect(entry(page, LOST)).toContainText('The sheet could not be reached.');
    app.answerNormally();
    await comeBack(page);
    await expect(entry(page, LOST)).toContainText('The app now shows made-up data. Is this Session for it?');

    await switchTo(app, { madeUp: false });
    const other = await anotherPage(page);
    app.sheet.failNext('did-not-happen', 'write');
    await button(entry(other, LOST), 'Yes, save it').click();
    await expect(entry(other, LOST)).toContainText('The sheet could not be reached.');
    await expect(entry(page, LOST)).not.toContainText('Is this Session for it?');
    await page.evaluate(() => void (window as unknown as { roomAgain(): void }).roomAgain());
    await button(entry(page, LOST), 'Retry').click();
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  const APP_SHOWS = { 'made-up data': true, 'the player’s own sheet': false, 'nothing yet': null } as const;
  const KINDS = {
    Session: { fill: fillLost, words: LOST, amount: 'Result', row: ['2026-12-26', 4.5, -150], tab: 'sessions' },
    Transfer: {
      fill: async (page: Page) => {
        await page.getByRole('link', { name: 'Add Transfer' }).click();
        await page.getByRole('radio', { name: 'Money out' }).check();
        await field(page, 'Amount').fill('150');
      },
      words: 'Dec 26, 2026, −$150', amount: 'Amount', row: ['2026-12-26', -150], tab: 'transfers',
    },
  } as const;
  for (const [kind, { fill, words, amount, row, tab }] of Object.entries(KINDS)) {
    for (const [here, there] of [
      ['made-up data', 'the player’s own sheet'],
      ['the player’s own sheet', 'made-up data'],
      ['nothing yet', 'the player’s own sheet'],
    ] as const) {
      for (const how of ['Retry', 'Save', 'Edit then Save'] as const) {
        test(`is never sent for the sheet another page was told: a ${kind}, ${how} over ${here}, told ${there}`, async ({ page, app }) => {
          // This page hears nothing from the other, as when the phone has frozen it.
          await page.addInitScript(() => Object.defineProperty(BroadcastChannel.prototype, 'onmessage', { set() {} }));
          await saveUnseen(page, app, false, fill);
          await expect(entry(page, words)).toContainText('does not say which sheet it is for');
          const shown = APP_SHOWS[here];
          if (shown === null) {
            app.answer502(isLoad);
          } else {
            await switchTo(app, { madeUp: shown });
            app.answerNormally();
          }
          await page.reload();
          if (shown === null) await expect(main(page)).toContainText('never loaded on this phone');
          else await expect(entry(page, words)).toContainText(`Is this ${kind} for it?`);
          if (how !== 'Retry') await button(entry(page, words), 'Edit').click();

          await switchTo(app, { madeUp: APP_SHOWS[there] });
          app.answerNormally();
          const other = await anotherPage(page);
          await expect(entry(other, words)).toContainText(`Is this ${kind} for it?`);
          app.sheet.failNext('did-not-happen', 'write');
          await button(entry(other, words), 'Yes, save it').click();
          await expect(entry(other, words)).toContainText('The sheet could not be reached.');

          const [sent, written] = [writes(app), app.sheet.writes];
          if (how === 'Retry') {
            await button(entry(page, words), shown === null ? 'Retry' : 'Yes, save it').click();
            await expect(entry(page, words)).toContainText('The sheet could not be reached.'); // as the other page left it
          } else {
            if (how === 'Edit then Save') await field(page, amount).fill('777');
            await button(page, 'Save').click();
            if (shown !== null) await button(page, 'Yes, save it').click();
            await expect(question(page)).toContainText('changed in another window');
            await button(page, 'Back').click();
          }
          expect(writes(app)).toBe(sent);
          expect(app.sheet.writes).toBe(written);

          // What is kept is as it was, for the sheet the player named.
          await button(entry(other, words), 'Retry').click();
          await expect(saved(other)).toContainText(words);
          expect(app.sheet.rows(tab).at(-1)).toEqual(row);
          expect(app.sheet.writes).toBe(written + 1);
        });
      }
    }
  }

  test('that matched a made-up row is not said to be in the player’s own sheet, which is searched once they say it is for it', async ({ page, app }) => {
    const [row] = app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150]]);
    await saveUnseen(page, app, true);
    await expect(question(page)).toContainText('Your sheet already has this Session');
    app.sheet.changeRow('sessions', row!, [null, null, null]); // the own sheet doesn't have it
    await switchTo(app, { madeUp: false });
    app.answerNormally();
    await comeBack(page);
    await expect(question(page)).toContainText(`${LOST}. The app now shows your own sheet. Is this Session for it?`);
    await expect(main(page)).not.toContainText('already has');
    await button(page, 'Cancel').click();
    await expect(entry(page, LOST)).toContainText('The app now shows your own sheet. Is this Session for it?');
    await expect(main(page)).not.toContainText('already has');

    // Nor while the page doesn't know which sheet it shows: it says what was searched.
    app.leaveUnanswered(isLoad);
    await page.reload();
    await expect(button(entry(page, LOST), 'Retry')).toBeVisible();
    await expect(entry(page, LOST)).toContainText(
      'The app’s made-up data already had this Session when it was sent. Once the app has loaded, it asks which sheet this one is for.',
    );
    await expect(main(page)).not.toContainText('already has');

    // Said to be for the own sheet, it is looked for there: this time that has it.
    app.answerNormally();
    app.sheet.changeRow('sessions', row!, ['2026-12-26', 4.5, -150]);
    await page.reload();
    await button(entry(page, LOST), 'Yes, save it').click();
    await expect(entry(page, LOST)).toContainText('Your sheet already has this Session. Is this another one?');
    expect(app.sheet.writes).toBe(0);
  });

  test('that the phone could not keep stays in its form, and is asked about there, once the app shows the other sheet', async ({ page, app }) => {
    await page.addInitScript(() => {
      LockManager.prototype.request = () => Promise.reject(new DOMException('denied', 'SecurityError'));
    });
    await typeUnseen(page, app, true);
    await button(page, 'Save').click();
    await expect(question(page)).toContainText('nothing was sent');
    app.answerNormally();
    await comeBack(page);
    await expect(page.getByText('Made-up data', { exact: true })).toBeVisible();
    await field(page, 'Hours').fill('2');
    await switchTo(app, { madeUp: false });
    await comeBack(page);
    await expect(page.getByText('Made-up data', { exact: true })).toBeHidden();
    await expect(field(page, 'Hours')).toHaveValue('2');
    await button(page, 'Save').click();
    await expect(question(page)).toContainText(`${TWO_HOURS}. The app now shows your own sheet. Is this Session for it?`);
    expect(writes(app)).toBe(0);
  });

  test('that may have been saved is never said not to have been sent, once the app shows the other sheet', async ({ page, app }) => {
    await page.addInitScript(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('no room', 'QuotaExceededError');
      };
    });
    app.sheet.failNext('unknown-and-written');
    await saveUnseen(page, app, true);
    await expect(question(page).first()).toContainText('It may have been saved.');
    app.answerNormally();
    await comeBack(page);
    await expect(page.getByText('Made-up data', { exact: true })).toBeVisible();
    await switchTo(app, { madeUp: false });
    await comeBack(page);
    await expect(page.getByText('Made-up data', { exact: true })).toBeHidden();
    await expect(question(page).first()).toContainText('It may have been saved.');
    await button(page, 'Save').click();
    await expect(question(page).first()).toContainText('Is this Session for it?');
    await expect(entry(page, LOST)).toContainText('It may have been saved:');
    await expect(main(page)).not.toContainText(/nothing was sent/i);
    expect(writes(app)).toBe(1);
  });

  test('is saved at once when the data is made up', async ({ page, app }) => {
    await saveUnseen(page, app, true);
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });
});

test('A save with no answer after 35 seconds may have been saved', async ({ page, app }) => {
  await page.clock.install({ time: LATE_EVENING });
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('$300');
  await fillLost(page);
  app.leaveUnanswered(isWrite);
  // The clock stands still from before the tap, so that the 35 seconds are counted to the tenth.
  await page.clock.pauseAt(new Date(LATE_EVENING.getTime() + 60_000));
  await button(page, 'Save').click();
  await expect.poll(() => writes(app)).toBe(1);
  // Up to 34 s the checks read the screen. The one at 34.9 s asks the request itself: once the
  // clock stands still again, the page may not have redrawn yet.
  let gaveUp = false;
  page.on('requestfailed', () => (gaveUp = true));
  await page.clock.runFor(30_000);
  await expect(button(page, 'Saving…')).toBeVisible();
  await page.clock.runFor(4_000);
  await expect(button(page, 'Saving…')).toBeVisible();
  await page.clock.runFor(900);
  await page.waitForTimeout(200);
  expect(gaveUp).toBe(false);
  await page.clock.runFor(200);
  await expect.poll(() => gaveUp).toBe(true);
  await page.clock.resume(); // the page needs its timers to show what came of it
  await expect(entry(page, LOST)).toContainText('It may have been saved:');
  await expect(entry(page, LOST)).toContainText('Your PC did not answer in time.');
});

test('A second try while the first may still land is refused, still in doubt, and finds it afterwards', async ({ page, app }) => {
  await start(page);
  await fillLost(page);
  const open = app.sheet.leaveNextOpen();
  await button(page, 'Save').click();
  await expect(entry(page, LOST)).toContainText('It may have been saved:');

  await button(entry(page, LOST), 'Retry').click();
  await expect(entry(page, LOST)).toContainText('An earlier save may still reach your sheet, so nothing was sent now. Try again in 3 minutes.', { timeout: 20_000 });
  await expect(entry(page, LOST)).toContainText('It may have been saved:');
  await expect(main(page)).not.toContainText('Not saved');

  open.land();
  await button(entry(page, LOST), 'Retry').click();
  await expect(entry(page, LOST)).toContainText('Your sheet already has this Session.');
  expect(app.sheet.writes).toBe(1);
});

test.describe('While the PC cannot be reached', () => {
  const alert = (page: Page) => page.getByRole('alert');

  test('the app opens with the last figures loaded for each Period, says how old they are, and catches up', async ({ page, app }) => {
    await start(page);
    await installed(page);
    await choose(page, 'This year');
    await expect(figure(page, 'Profit')).toHaveText('$100');
    await app.stop();
    await page.clock.setFixedTime(new Date('2026-12-28T17:00:00Z'));

    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(alert(page)).toContainText('Your PC could not be reached.');
    await expect(alert(page)).toContainText('These were loaded on Dec 26, 2026, 10:30 PM and may be out of date.');
    await expect(page.getByText('Made-up data')).toBeVisible();
    await choose(page, 'This year');
    await expect(figure(page, 'Profit')).toHaveText('$100');
    await expect(alert(page)).toContainText('loaded on Dec 26, 2026, 10:30 PM');
    await choose(page, 'Last 90 days');
    await expect(alert(page)).toContainText('Last 90 days was never loaded on this phone');
    await expect(page.locator('dl')).toHaveCount(0);
    await expect(page.getByRole('img')).toHaveCount(0);
    await open(page, 'Sessions');
    expect(await cells(page.getByRole('table', { name: 'Sessions' }))).toHaveLength(2);
    await expect(alert(page)).toContainText('loaded on Dec 26, 2026, 10:30 PM');

    app.sheet.putRows('sessions', [['2026-12-27', 1, 50]]);
    await app.start();
    await open(page, 'Figures');
    await choose(page, 'All time');
    await expect(figure(page, 'Profit')).toHaveText('$350');
    await expect(alert(page)).toHaveCount(0);
    await app.stop();
    await button(page, 'Refresh').click();
    await expect(alert(page)).toContainText('loaded on Dec 28, 2026, 10:00 AM');
    await app.start();
    await button(page, 'Try again').click();
    await expect(alert(page)).toHaveCount(0);
  });

  test('made-up figures are not shown any more once real ones were loaded', async ({ page, app }) => {
    await start(page);
    await installed(page);
    await choose(page, 'This year');
    await expect(figure(page, 'Profit')).toHaveText('$100');

    await switchTo(app, { madeUp: false });
    await page.goto('about:blank');
    await page.goto('/');
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(page.getByText('Made-up data')).toBeHidden();

    await app.stop();
    await button(page, 'Refresh').click();
    await expect(alert(page)).toContainText('Your PC could not be reached.');
    await choose(page, 'This year');
    await expect(alert(page)).toContainText('This year was never loaded on this phone');
    await expect(page.locator('dl')).toHaveCount(0);
  });

  test('a 502 opens the app from the phone, with its figures', async ({ page, app }) => {
    await start(page);
    await installed(page);
    app.answer502();
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(alert(page)).toContainText('may be out of date');
  });

  for (const status of [503, 504] as const) {
    test(`a ${status} counts as the PC being away too`, async ({ page, app }) => {
      await start(page);
      await installed(page);
      app.answerAway(status);
      await page.reload();
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await expect(alert(page)).toContainText('may be out of date');
    });
  }

  test('the files of the version before stay for one more, for a page that is just opening from them', async ({ page, app }) => {
    await start(page);
    await installed(page);
    const scripts = () =>
      page.evaluate(async () => {
        const kept = await (await caches.open('poker-logger-app')).keys();
        return kept.map(({ url }) => new URL(url).pathname).filter((path) => path.startsWith('/main-'));
      });
    const [first] = await scripts();
    const update = (name: string, then: () => Promise<void>) =>
      withNextBuild((index, dir) => titled(renamedScript(index, dir, name), name), async (build) => {
        await app.stop();
        await app.start({ pageDir: build });
        for (const _ of ['updated', 'opened once more']) {
          await page.goto('/');
          await expect(page).toHaveTitle(name);
          await then();
        }
      });
    await update('AAAA2222', () => expect.poll(async () => (await scripts()).sort()).toEqual(['/main-AAAA2222.js', first].sort()));
    await update('BBBB3333', () => expect.poll(async () => (await scripts()).sort()).toEqual(['/main-AAAA2222.js', '/main-BBBB3333.js']));
  });

  test('the page opens after 5 seconds with no answer, and the figures after 20', async ({ page, app }) => {
    await start(page);
    await installed(page);
    await page.close();
    app.leaveUnanswered();
    const again = await page.context().newPage();
    const began = Date.now();
    await again.goto('/');
    const took = Date.now() - began;
    expect(took).toBeGreaterThan(4500);
    expect(took).toBeLessThan(8000);
    await expect(again.getByText('Loading…')).toBeVisible();
    await expect(figure(again, 'Profit')).toHaveCount(0);
    await expect(figure(again, 'Profit')).toHaveText('$300', { timeout: 21_000 });
    await expect(alert(again)).toContainText('Your PC did not answer in time.');
    expect(Date.now() - began - took).toBeGreaterThan(18_000);
  });

  test('a new version whose files do not arrive does not replace the one that works', async ({ page, app }) => {
    await start(page);
    await installed(page);
    // It names a script that isn't there.
    await withNextBuild((index) => index.replace(/main-\w+\.js/, 'main-ABCD2345.js'), async (build) => {
      await app.stop();
      await app.start({ pageDir: build });
      await page.reload();
      await expect(figure(page, 'Profit')).toHaveText('$300');
    });
  });

  test('when the kept files cannot be looked up, or not replaced, the app opens from the server', async ({ page, context, app }) => {
    await start(page);
    await installed(page);
    const worker = context.serviceWorkers()[0]!;
    const deny = (what: 'match' | 'open') =>
      worker.evaluate((what) => {
        Reflect.set(CacheStorage.prototype, what, () => Promise.reject(new DOMException('denied', 'SecurityError')));
      }, what);

    await deny('open');
    const served = app.requests.filter(({ path }) => path === '/').length;
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await deny('match');
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect(app.requests.filter(({ path }) => path === '/').length).toBe(served + 2);
  });

  test('the service worker keeps the page and its files, and never an answer of the API', async ({ page, app }) => {
    await start(page);
    await installed(page);
    await page.reload();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    const addresses = await page.evaluate(async () => {
      const names = await caches.keys();
      const requests = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
      return requests.flat().map(({ url }) => new URL(url).pathname);
    });
    expect(addresses).toContain('/');
    expect(addresses.filter((path) => path.startsWith('/api'))).toEqual([]);

    await app.stop();
    expect(await page.evaluate(() => fetch('/api/results').then(() => 'answered', () => 'failed'))).toBe('failed');
  });

  test('a refusal is not that: no figures are shown, nor kept', async ({ page, app }) => {
    await start(page);
    await installed(page);
    app.refuseAccess();
    await button(page, 'Refresh').click();
    await expect(alert(page)).toContainText('Access was refused');
    await expect(page.locator('dl')).toHaveCount(0);
    await open(page, 'Sessions');
    await expect(page.getByRole('table')).toHaveCount(0);
    await expect(alert(page)).toContainText('Access was refused');
    expect((await page.goto('/'))!.status()).toBe(403);

    await app.stop();
    await page.goto('about:blank');
    await page.goto('/');
    await expect(alert(page)).toContainText('All time was never loaded on this phone');
    await expect(page.locator('dl')).toHaveCount(0);
  });

  test('a save that is refused takes the figures away too, and keeps the entry', async ({ page, app }) => {
    await start(page);
    await fillLost(page);
    app.refuseAccess();
    await button(page, 'Save').click();
    await expect(entry(page, LOST)).toContainText('Not saved:');
    await expect(alert(page).filter({ hasText: 'Access was refused' })).toBeVisible();
    await expect(page.locator('dl')).toHaveCount(0);
  });
});

// Every case, for the published page: e2e/silent-cache.spec.ts.
test.describe('With a browser cache that does not answer as it should', () => {
  /** Serves the app with this service worker meanwhile. */
  const withWorker = (app: App, worker: string, then: () => Promise<void>) =>
    withNextBuild(
      (index, dir) => {
        writeFileSync(join(dir, 'sw.js'), worker);
        return index;
      },
      async (build) => {
        await app.stop();
        await app.start({ pageDir: build });
        await then();
      },
    );
  const openAgain = async (page: Page) => {
    await page.goto('about:blank');
    await page.goto('/', { waitUntil: 'commit', timeout: 10_000 });
    await expect(figure(page, 'Profit')).toHaveText('$300');
  };

  for (const cache of ['late', 'never', 'no body'] as const) {
    test(`(${cache}), the app opens from the server, the next time too`, ({ page, app }) =>
      withWorker(app, WORKER, async () => {
        await start(page);
        await installed(page);
        await troubleCache(page, cache);
        for (const _ of ['once', 'again']) {
          const began = Date.now();
          await openAgain(page);
          expect(Date.now() - began).toBeLessThan(4000);
        }
      }));
  }

  test('(late), the kept page and its files open while the PC is silent', ({ page, app }) =>
    withWorker(app, WORKER, async () => {
      await start(page);
      await installed(page);
      await troubleCache(page, 'late');
      app.leaveUnanswered(({ url }) => !new URL(url).pathname.startsWith('/api'));
      await openAgain(page);
    }));

  test('(never), a new worker takes over from the one that phones had before', async ({ page, app }) => {
    test.setTimeout(45_000);
    await withWorker(app, WORKER_BEFORE, async () => {
      await start(page);
      await installed(page);
      await troubleCache(page, 'never');
    });
    await withWorker(app, WORKER, async () => {
      await openUntilReplaced(page, '/');
      await openAgain(page);
    });
  });
});
