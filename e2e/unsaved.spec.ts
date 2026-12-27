// Bad signal: adds kept on the phone as Unsaved Entries until the player sees to them, and
// the app opening with the last figures it loaded while the PC can't be reached. What the
// page says of tries with equal values is e2e/doubts.spec.ts.
import type { Locator, Page } from '@playwright/test';
import { sidewaysOverflow } from './layout.ts';
import { renamedScript, titled, withNextBuild } from './next-build.ts';
import { button, cells, choose, field, figure, fillLost, fillSession, isWrite, LATE_EVENING, LOST, open, saved, switchTo } from './reading.ts';
import { expect, test, type App } from './serve.ts';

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
const main = (page: Page): Locator => page.getByRole('main');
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
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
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
        // Edited, it is still for the sheet it was made for.
        await button(entry(page, LOST), 'Edit').click();
        await field(page, 'Hours').fill('2');
        await button(page, 'Save').click();
        const edited = entry(page, 'Dec 26, 2026, 2 hours, −$150');
        await expect(edited).toContainText(why);
        expect(app.sheet.writes).toBe(before);
        await button(edited, 'Discard').click();
        await button(edited, 'Yes, discard it').click();
        await expect(kept(page)).toBeHidden();
      });

      test('a form left open is refused, whether or not the page has loaded the other since', async ({ page, app }) => {
        const before = app.sheet.writes;
        for (const loaded of [false, true]) {
          await fillLost(page);
          await switchTo(app, { madeUp: !madeUp });
          if (loaded) {
            await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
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
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const asked = indexedDB.open('poker-logger');
          asked.onsuccess = () => {
            const transaction = asked.result.transaction('tries', 'readwrite');
            const store = transaction.objectStore('tries');
            store.openCursor().onsuccess = ({ target }) => {
              const cursor = (target as IDBRequest<IDBCursorWithValue | null>).result!;
              const { madeUp: _, ...older } = cursor.value as Record<string, unknown>;
              cursor.update(older);
            };
            transaction.oncomplete = () => resolve(asked.result.close());
            transaction.onerror = () => reject(transaction.error);
          };
        }),
    );
    await switchTo(app, { madeUp: false });
    await page.reload();
    await button(entry(page, LOST), 'Retry').click();
    await expect(entry(page, LOST)).toContainText('made before the app showed your own sheet');
    expect(app.sheet.rows('sessions')).toHaveLength(2);
  });

  test('an entry saved before anything has loaded is for the sheet this phone last showed', async ({ page, app }) => {
    await switchTo(app, { madeUp: false });
    await start(page);
    app.leaveUnanswered(({ method, url }) => method === 'GET' && url.includes('/api'));
    await page.reload();
    await expect(page.getByText('Loading…')).toBeVisible();
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText(LOST);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });
});

test.describe('An entry saved before this phone has loaded anything', () => {
  /** Opens the app for the first time, its figures unanswered, and saves the lost Session. */
  async function saveUnseen(page: Page, app: App, madeUp: boolean): Promise<void> {
    await switchTo(app, { madeUp });
    await page.clock.setFixedTime(LATE_EVENING);
    app.leaveUnanswered(({ method, url }) => method === 'GET' && url.includes('/api'));
    await page.goto('/');
    await expect(page.getByText('Loading…')).toBeVisible();
    await fillLost(page);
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
  // The page can't redraw meanwhile, so the request itself tells.
  let gaveUp = false;
  page.on('requestfailed', () => (gaveUp = true));
  await page.clock.runFor(34_900);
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
      app.answer502('/', status);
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
