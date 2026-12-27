// Adding and correcting Sessions and Transfers: the forms, what the page shows after a
// save, and what it says when one doesn't go through.
import type { Locator, Page } from '@playwright/test';
import { sidewaysOverflow } from './layout.ts';
import { cells, figure, open } from './reading.ts';
import { expect, test, type App } from './serve.ts';

/** Late in the evening of 26 December 2026 in Denver, when it is already the 27th in UTC. */
const LATE_EVENING = new Date('2026-12-27T05:30:00Z');

test.use({
  seed: {
    sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]],
    transfers: [['2026-01-01', 1000]],
  },
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(LATE_EVENING);
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('$300');
});

const button = (within: Page | Locator, name: string): Locator => within.getByRole('button', { name, exact: true });
const field = (page: Page, name: string): Locator => page.getByRole('textbox', { name });
const date = (page: Page): Locator => page.getByLabel('Date', { exact: true });
const alert = (page: Page): Locator => page.getByRole('alert');
/** The page's word, outside any form, that an entry may be in the sheet. */
const doubt = (page: Page, entry: string): Locator => alert(page).filter({ hasText: `It may have been saved: ${entry}` });
/** One Unsaved Entry of those kept on the phone, by its words. */
const kept = (page: Page, entry: string): Locator =>
  page.getByRole('region', { name: 'Kept on this phone' }).getByRole('alert').filter({ hasText: entry });
const LOST = 'Dec 26, 2026, 4.5 hours, −$150';
const saved = (page: Page): Locator => page.getByRole('status').filter({ hasText: 'Saved:' });
const sessions = (page: Page): Locator => page.getByRole('table', { name: 'Sessions' });
const transfers = (page: Page): Locator => page.getByRole('table', { name: 'Transfers' });
const writes = (app: App) => app.requests.filter(({ method }) => method !== 'GET').map(({ method, path }) => `${method} ${path}`);

const add = (page: Page, what: 'Session' | 'Transfer') => page.getByRole('link', { name: `Add ${what}` }).click();

/** Fills in a lost Session: 4.5 hours, −$150, on the date the form starts with. */
async function typeLostSession(page: Page): Promise<void> {
  await add(page, 'Session');
  await field(page, 'Hours').fill('4.5');
  await page.getByRole('radio', { name: 'Lost' }).check();
  await field(page, 'Result').fill('150');
}

test('A lost Session is added without a minus key, and every view includes it', async ({ page, app }) => {
  await add(page, 'Session');
  await expect(date(page)).toHaveValue('2026-12-26'); // today in Denver, not in UTC
  expect(await sidewaysOverflow(page)).toBe(0);
  await field(page, 'Hours').fill('4.5');
  await page.getByRole('radio', { name: 'Lost' }).check();
  await field(page, 'Result').fill('150');
  await button(page, 'Save').click();

  await expect(saved(page)).toContainText('Dec 26, 2026, 4.5 hours, −$150');
  await expect(figure(page, 'Profit')).toHaveText('$150');
  await expect(figure(page, 'Hours')).toHaveText('13.5');
  await expect(figure(page, 'Bankroll')).toHaveText('$1,150');
  await page.getByText('Show as a table').click();
  expect((await cells(page.getByRole('table', { name: 'Profit by date' }))).at(-1)).toEqual(['Dec 26, 2026', '$150']);
  await open(page, 'Sessions');
  expect((await cells(sessions(page)))[0]).toEqual(['Dec 26, 2026', '4.5', '−$150']);
  expect(app.sheet.rows('sessions')[2]).toEqual(['2026-12-26', 4.5, -150]);
});

test('A Result is worked out from the buy-in and cash-out before saving', async ({ page, app }) => {
  await add(page, 'Session');
  await field(page, 'Hours').fill('4.5');
  await button(page, 'Enter buy-in and cash-out instead').click();
  await field(page, 'Total buy-in').fill('600');
  await field(page, 'Cash-out').fill('450');
  await expect(page.getByRole('form').getByRole('status')).toHaveText('−$150');
  await button(page, 'Save').click();

  await expect(saved(page)).toBeVisible();
  expect(app.sheet.rows('sessions')[2]).toEqual(['2026-12-26', 4.5, -150]);
});

test('Money in and money out are added without a sign, and move the Bankroll', async ({ page, app }) => {
  await add(page, 'Transfer');
  await page.getByRole('radio', { name: 'Money in' }).check();
  await field(page, 'Amount').fill('500');
  await button(page, 'Save').click();
  await expect(figure(page, 'Bankroll')).toHaveText('$1,800');

  await add(page, 'Transfer');
  await page.getByRole('radio', { name: 'Money out' }).check();
  await field(page, 'Amount').fill('120.50');
  await button(page, 'Save').click();
  await expect(figure(page, 'Bankroll')).toHaveText('$1,679.50');
  await expect(figure(page, 'Profit')).toHaveText('$300');
  expect(app.sheet.rows('transfers').slice(1)).toEqual([['2026-12-26', 500], ['2026-12-26', -120.5]]);

  await open(page, 'Transfers');
  expect((await cells(transfers(page))).slice(0, 2)).toEqual([['Dec 26, 2026', '−$120.50'], ['Dec 26, 2026', '$500']]);
});

test('The page refuses what cannot be saved, naming each field, and sends nothing', async ({ page, app }) => {
  await add(page, 'Session');
  await button(page, 'Save').click();
  await expect(page.getByText('Enter the hours.')).toBeVisible();
  await expect(page.getByText('Enter the Result.')).toBeVisible();
  await expect(field(page, 'Hours')).toBeFocused();

  await field(page, 'Hours').fill('0');
  await field(page, 'Result').fill('10.005');
  await page.getByRole('radio', { name: 'Won' }).check();
  await date(page).fill('2026-12-27'); // today in UTC, tomorrow on the phone
  await button(page, 'Save').click();
  await expect(page.getByText('The date is in the future.')).toBeVisible();
  await expect(page.getByText('The hours must be more than zero.')).toBeVisible();
  await expect(page.getByText('The Result can’t have fractions of a cent.')).toBeVisible();

  await date(page).fill('');
  await field(page, 'Hours').fill('4,5');
  await field(page, 'Result').fill('-10');
  await button(page, 'Save').click();
  await expect(page.getByText('Enter a real date.')).toBeVisible();
  await expect(page.getByText('The hours must be a number.')).toBeVisible();
  await expect(page.getByText('Enter the Result without a minus sign.')).toBeVisible();

  await button(page, 'Cancel').click();
  await add(page, 'Transfer');
  await field(page, 'Amount').fill('20');
  await button(page, 'Save').click();
  await expect(page.getByText('Choose money in or money out for the amount.')).toBeVisible();
  await field(page, 'Amount').fill('0');
  await button(page, 'Save').click();
  await expect(page.getByText('The amount can’t be zero.')).toBeVisible();
  expect(writes(app)).toEqual([]);
});

test('A date that does not exist cannot be saved', async ({ page, app }) => {
  await typeLostSession(page);
  await date(page).focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('0231', { delay: 100 });
  await button(page, 'Save').click();
  await expect(page.getByText('Enter a real date.')).toBeVisible();
  expect(writes(app)).toEqual([]);
});

test('A Session with a Result of $0 can be saved, without saying won or lost', async ({ page, app }) => {
  await add(page, 'Session');
  await field(page, 'Hours').fill('2');
  await field(page, 'Result').fill('0');
  await button(page, 'Save').click();
  await expect(saved(page)).toBeVisible();
  expect(app.sheet.rows('sessions')[2]).toEqual(['2026-12-26', 2, 0]);
});

test('A load that began before the save and answers after it does not hide the entry', async ({ page, app }) => {
  const held = app.sheet.holdNext('read');
  await button(page, 'Refresh').click();
  await held.reached;

  await typeLostSession(page);
  await button(page, 'Save').click();
  await expect(figure(page, 'Profit')).toHaveText('$150');

  held.release();
  await page.evaluate(() => fetch('/api/results?to=2020-01-01').then((res) => res.text())); // the late answer is out by now
  await expect(figure(page, 'Profit')).toHaveText('$150');
});

test('While a save is on the way its form is locked, and a double tap sends it once', async ({ page, app }) => {
  await typeLostSession(page);
  const held = app.sheet.holdNext('write');
  await button(page, 'Save').dblclick();
  await held.reached;

  await expect(button(page, 'Saving…')).toBeDisabled();
  for (const input of [date(page), field(page, 'Hours'), field(page, 'Result'), page.getByRole('radio', { name: 'Won' })]) {
    await expect(input).toBeDisabled();
  }
  held.release();
  await expect(saved(page)).toBeVisible();
  expect(writes(app)).toEqual(['POST /api/sessions']);
});

test('Two taps within one frame send one request', async ({ page, app }) => {
  await typeLostSession(page);
  await button(page, 'Save').evaluate((save: HTMLButtonElement) => {
    save.click();
    save.click();
  });
  await expect(saved(page)).toBeVisible();
  expect(writes(app)).toEqual(['POST /api/sessions']);
});

test.describe('Leaving the form while its save is on the way', () => {
  test('does not cancel it, and the page says when it is saved', async ({ page, app }) => {
    await typeLostSession(page);
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await open(page, 'Sessions');
    expect(await cells(sessions(page))).toHaveLength(2);

    held.release();
    await expect(saved(page)).toContainText('Dec 26, 2026, 4.5 hours, −$150');
    await expect(sessions(page).getByText('Dec 26, 2026')).toBeVisible();
    await button(page, 'Dismiss').click();
    await expect(saved(page)).toBeHidden();
  });

  test('still says when an add was not saved, and leads back to what was typed', async ({ page, app }) => {
    await typeLostSession(page);
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await page.goBack();
    held.release();

    await expect(alert(page)).toContainText('Not saved: Dec 26, 2026, 4.5 hours, −$150');
    await button(page, 'Edit').click();
    await expect(field(page, 'Hours')).toHaveValue('4.5');
    await expect(field(page, 'Result')).toHaveValue('150');
    await button(page, 'Save').click();
    await expect(saved(page)).toBeVisible();
    await expect(alert(page)).toBeHidden();
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  test('still says when an edit was not saved, but does not keep it', async ({ page, app }) => {
    await open(page, 'Sessions');
    await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
    await field(page, 'Hours').fill('6');
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await button(page, 'Close').click();
    held.release();

    await expect(alert(page)).toContainText('Not saved: Mar 10, 2026, 6 hours, $100');
    await expect(page.getByRole('link', { name: 'Open the form' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
    await expect(field(page, 'Hours')).toHaveValue('5');
  });
});

test('Back leaves a form, and a new one starts empty', async ({ page }) => {
  await typeLostSession(page);
  await page.goBack();
  await expect(figure(page, 'Profit')).toHaveText('$300');
  await add(page, 'Session');
  await expect(field(page, 'Hours')).toHaveValue('');
});

test('A Session the sheet already holds is asked about, and saved only when the player says so', async ({ page, app }) => {
  app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150]]);
  await typeLostSession(page);
  await button(page, 'Save').click();
  await expect(alert(page)).toContainText('Your sheet already has this Session');
  await expect(alert(page).getByRole('listitem')).toHaveText(['Dec 26, 2026, 4.5 hours, −$150']);
  await button(page, 'Don’t save').click();
  await expect(figure(page, 'Profit')).toHaveText('$150');
  expect(app.sheet.writes).toBe(0);

  await typeLostSession(page);
  await button(page, 'Save').click();
  await button(page, 'Save anyway').click();
  await expect(figure(page, 'Profit')).toHaveText('$0');
  expect(app.sheet.writes).toBe(1);
});

test('After the player changes an entry they were asked about, saving checks it again', async ({ page, app }) => {
  app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150], ['2026-12-26', 5, -150]]);
  await typeLostSession(page);
  await button(page, 'Save').click();
  await expect(button(page, 'Save anyway')).toBeVisible();
  await field(page, 'Hours').fill('5');
  await expect(button(page, 'Save anyway')).toBeHidden();
  await button(page, 'Save').click();
  await expect(alert(page).getByRole('listitem')).toHaveText(['Dec 26, 2026, 5 hours, −$150']);
  expect(app.sheet.writes).toBe(0);
});

test('A Session is edited from its list', async ({ page, app }) => {
  await open(page, 'Sessions');
  await page.getByRole('link', { name: 'Jan 10, 2026' }).click();
  await expect(date(page)).toHaveValue('2026-01-10');
  await expect(field(page, 'Hours')).toHaveValue('4');
  await expect(page.getByRole('radio', { name: 'Won' })).toBeChecked();
  await expect(field(page, 'Result')).toHaveValue('200');

  await date(page).fill('2026-04-01');
  await field(page, 'Hours').fill('3.5');
  await page.getByRole('radio', { name: 'Lost' }).check();
  await field(page, 'Result').fill('20.50');
  await button(page, 'Save').click();

  await expect(saved(page)).toBeVisible();
  await expect(sessions(page).getByText('Apr 1, 2026')).toBeVisible();
  expect(await cells(sessions(page))).toEqual([['Apr 1, 2026', '3.5', '−$20.50'], ['Mar 10, 2026', '5', '$100']]);
  expect(app.sheet.rows('sessions')[0]).toEqual(['2026-04-01', 3.5, -20.5]);
});

test('A Transfer is edited from its list, and an unchanged edit writes nothing', async ({ page, app }) => {
  await open(page, 'Transfers');
  await page.getByRole('link', { name: 'Jan 1, 2026' }).click();
  await button(page, 'Save').click();
  await expect(saved(page)).toBeVisible();
  expect(app.sheet.writes).toBe(0);

  await page.getByRole('link', { name: 'Jan 1, 2026' }).click();
  await page.getByRole('radio', { name: 'Money out' }).check();
  await field(page, 'Amount').fill('75');
  await date(page).fill('2026-01-02');
  await button(page, 'Save').click();
  await expect(transfers(page).getByText('Jan 2, 2026')).toBeVisible();
  expect(await cells(transfers(page))).toEqual([['Jan 2, 2026', '−$75']]);
});

test('An edit to a row that changed in the sheet writes nothing, shows both, and leads back to the fresh list', async ({ page, app }) => {
  await open(page, 'Sessions');
  await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
  await field(page, 'Hours').fill('6');
  app.sheet.changeRow('sessions', 3, ['2026-03-12', 5, 125]); // as when a row above was deleted
  await button(page, 'Save').click();

  await expect(alert(page)).toContainText('Nothing was written now');
  await expect(alert(page).locator('dd')).toHaveText(['Mar 12, 2026, 5 hours, $125', 'Mar 10, 2026, 6 hours, $100']);
  await expect(field(page, 'Hours')).toHaveValue('6');

  // The form is done for, even if the row comes to hold its old values again.
  app.sheet.changeRow('sessions', 3, ['2026-03-10', 5, 100]);
  await expect(field(page, 'Hours')).toBeDisabled();
  await expect(page.getByRole('form').getByRole('button').and(page.locator(':enabled'))).toHaveText(['Back to the list']);
  await page.getByRole('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  expect(writes(app)).toHaveLength(1);
  app.sheet.changeRow('sessions', 3, ['2026-03-12', 5, 125]);

  await button(page, 'Back to the list').click();
  await page.getByRole('link', { name: 'Mar 12, 2026' }).click();
  await expect(field(page, 'Result')).toHaveValue('125');
  await field(page, 'Hours').fill('7');
  await button(page, 'Save').click();
  await expect(saved(page)).toBeVisible();
  expect(app.sheet.rows('sessions')[1]).toEqual(['2026-03-12', 7, 125]);
});

test('A failed add closes the form, says nothing was saved, and keeps everything typed', async ({ page, app }) => {
  await typeLostSession(page);
  app.sheet.failNext('did-not-happen', 'write');
  await button(page, 'Save').click();

  await expect(kept(page, LOST)).toContainText('Not saved:');
  await button(page, 'Edit').click();
  await expect(date(page)).toHaveValue('2026-12-26');
  await expect(field(page, 'Hours')).toHaveValue('4.5');
  await expect(page.getByRole('radio', { name: 'Lost' })).toBeChecked();
  await expect(field(page, 'Result')).toHaveValue('150');

  await button(page, 'Save').click();
  await expect(saved(page)).toBeVisible();
  expect(app.sheet.rows('sessions')).toHaveLength(3);
});

test('An add with an unknown outcome is kept, and trying again finds the row that landed', async ({ page, app }) => {
  await typeLostSession(page);
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  await expect(kept(page, LOST)).toContainText('It may have been saved:');
  await button(page, 'Edit').click();
  await expect(field(page, 'Hours')).toHaveValue('4.5');

  await button(page, 'Save').click();
  await expect(alert(page)).toContainText('Your sheet already has this Session');
  expect(app.sheet.rows('sessions')).toHaveLength(3);
});

test('A failed edit leaves the form open, and trying again saves it', async ({ page, app }) => {
  await open(page, 'Sessions');
  await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
  await field(page, 'Hours').fill('6');
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  await expect(alert(page)).toContainText('It may have been saved.');
  await expect(field(page, 'Hours')).toHaveValue('6');

  await button(page, 'Save').click();
  await expect(saved(page)).toBeVisible();
  expect(app.sheet.rows('sessions')[1]).toEqual(['2026-03-10', 6, 100]);
  expect(app.sheet.writes).toBe(1);
});

test('With no answer from the PC a save may have landed', async ({ page, app }) => {
  await typeLostSession(page);
  app.answer502('/api');
  await button(page, 'Save').click();
  await expect(kept(page, LOST)).toContainText('It may have been saved:');
});

test('A first try that is refused access was not saved', async ({ page, app }) => {
  await typeLostSession(page);
  app.refuseAccess();
  await button(page, 'Save').click();
  await expect(kept(page, LOST)).toContainText('Not saved:');
});

test.describe('Once a save may have landed, the page keeps saying so until the sheet has been checked', () => {
  test('of an add, whatever later tries answer', async ({ page, app }) => {
    const entry = kept(page, LOST);
    await typeLostSession(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(entry).toContainText('It may have been saved:');

    app.sheet.failNext('did-not-happen', 'write');
    await button(entry, 'Retry').click();
    await expect(entry).toContainText('The sheet could not be reached.');
    await expect(entry).toContainText('It may have been saved:');
    app.refuseAccess();
    await button(entry, 'Retry').click();
    await expect(entry).toContainText('The server answered 403.');
    await expect(entry).toContainText('It may have been saved:');
    await expect(page.getByText('Not saved')).toHaveCount(0);
    await button(entry, 'Edit').click();
    await field(page, 'Hours').fill('');
    await button(page, 'Save').click();
    await expect(page.getByText('Enter the hours.')).toBeVisible();
    await expect(entry).toContainText('may have been saved: Dec 26, 2026, 4.5 hours, −$150');
    await field(page, 'Hours').fill('4.5');

    app.answerNormally();
    await button(page, 'Save').click();
    await expect(page.getByRole('form').getByRole('alert')).toContainText('Your sheet already has this Session');
    await expect(page.getByText('may have been saved')).toHaveCount(0);
    expect(app.sheet.rows('sessions')).toHaveLength(3);
  });

  test('of an edit, in its form and in the notice when that is left', async ({ page, app }) => {
    await open(page, 'Sessions');
    await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
    await field(page, 'Hours').fill('6');
    app.sheet.failNext('unknown-and-not-written');
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('It may have been saved.');

    app.refuseAccess();
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('The server answered 403.');
    await expect(alert(page)).toContainText('It may have been saved.');
    await expect(alert(page)).not.toContainText('Not saved');

    app.answerNormally();
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await button(page, 'Close').click();
    held.release();
    await expect(alert(page).filter({ hasText: 'Mar 10, 2026, 6 hours' })).toContainText('It may have been saved:');
  });

  test('of an add left while a later try fails', async ({ page, app }) => {
    await typeLostSession(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('It may have been saved:');

    // The matching row is out of the way, so that the second try gets as far as being held.
    app.sheet.changeRow('sessions', 4, [null, null, null]);
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Edit').click();
    await button(page, 'Save').click();
    await held.reached;
    await button(page, 'Close').click();
    const answer = page.waitForResponse((response) => response.request().method() === 'POST');
    held.release();
    expect((await answer).status()).toBe(500);
    await expect(doubt(page, 'Dec 26, 2026, 4.5 hours, −$150')).toBeVisible();
    await expect(page.getByText('Not saved')).toHaveCount(0);
  });

  test('of the values first sent, when others are saved after it', async ({ page, app }) => {
    await typeLostSession(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('It may have been saved:');
    await button(page, 'Edit').click();
    await field(page, 'Hours').fill('5');
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText('Dec 26, 2026, 5 hours, −$150');
    await expect(doubt(page, 'Dec 26, 2026, 4.5 hours, −$150')).toBeVisible();
  });

  test.describe('of an edit whose row has since moved up', () => {
    /** Leaves the edit form open, its first try landed but unknown, and its row then moved up by one. */
    const editThatMoved = async (page: Page, app: App) => {
      await open(page, 'Sessions');
      await page.getByRole('link', { name: 'Mar 10, 2026' }).click();
      await field(page, 'Hours').fill('6');
      app.sheet.failNext('unknown-and-written');
      await button(page, 'Save').click();
      await expect(alert(page)).toContainText('It may have been saved.');
      app.sheet.changeRow('sessions', 2, ['2026-03-10', 6, 100]); // the row above is deleted
      app.sheet.changeRow('sessions', 3, [null, null, null]);
    };

    test('in its form, and in the notice once that is left', async ({ page, app }) => {
      await editThatMoved(page, app);
      await button(page, 'Save').click();
      await expect(page.getByText('this row of your sheet has changed')).toBeVisible();
      await expect(doubt(page, 'Mar 10, 2026, 6 hours, $100')).toContainText('Look for it in the list');
      await expect(page.getByText('Not saved')).toHaveCount(0);

      await button(page, 'Back to the list').click();
      await expect(sessions(page)).toBeVisible();
      await expect(doubt(page, 'Mar 10, 2026, 6 hours, $100')).toContainText('Look for it in the list');
    });

    test('in the notice, when the form is left before the answer', async ({ page, app }) => {
      await editThatMoved(page, app);
      // Another write goes first, so that the edit has to wait for its turn.
      const held = app.sheet.holdNext('write');
      await page.evaluate(() => {
        const body = JSON.stringify({ date: '2026-02-02', amountCents: 100 });
        void fetch('/api/transfers', { method: 'POST', body });
      });
      await held.reached;
      await button(page, 'Save').click();
      await button(page, 'Close').click();
      held.release();
      await expect(alert(page).filter({ hasText: 'The row has changed in your sheet' })).toContainText('Not written now:');
      await expect(doubt(page, 'Mar 10, 2026, 6 hours, $100')).toContainText('Look for it in the list');
      await expect(page.getByText('Not saved')).toHaveCount(0);
    });
  });

  test('of an edit, when other values are then saved from the same form', async ({ page, app }) => {
    app.sheet.putRows('sessions', [['2026-03-10', 5, 100]]); // a second, identical Session, in row 4
    await open(page, 'Sessions');
    await page.locator('a[href$="#edit-session-3"]').click();
    await field(page, 'Hours').fill('6');
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('It may have been saved.');
    // The first row is deleted: the edit is in row 2, and the other Session in row 3, where the form looks.
    app.sheet.changeRow('sessions', 2, ['2026-03-10', 6, 100]);
    app.sheet.changeRow('sessions', 3, ['2026-03-10', 5, 100]);
    app.sheet.changeRow('sessions', 4, [null, null, null]);

    await field(page, 'Hours').fill('7');
    await button(page, 'Save').click();
    await expect(saved(page)).toContainText('Mar 10, 2026, 7 hours, $100');
    await expect(doubt(page, 'Mar 10, 2026, 6 hours, $100')).toBeVisible();
  });

  test('in a notice, which stays until it is dismissed', async ({ page, app }) => {
    await typeLostSession(page);
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('It may have been saved:');
    await button(page, 'Edit').click();
    await field(page, 'Hours').fill('5');
    await button(page, 'Save').click();
    const first = doubt(page, 'Dec 26, 2026, 4.5 hours, −$150');
    await expect(first).toBeVisible();

    await add(page, 'Transfer');
    await expect(page.getByRole('heading', { name: 'Add Transfer' })).toBeVisible();
    await expect(first).toBeVisible();
    await button(page, 'Cancel').click();
    await open(page, 'Sessions');
    await expect(first).toBeVisible();
    await first.getByRole('button', { name: 'Dismiss' }).click();
    await expect(first).toBeHidden();
  });

  test('after its form is cancelled, or left before the answer', async ({ page, app }) => {
    const inDoubt = doubt(page, 'Dec 26, 2026, 4.5 hours, −$150');
    await typeLostSession(page);
    app.sheet.failNext('unknown-and-not-written');
    await button(page, 'Save').click();
    await expect(inDoubt).toBeVisible();
    await button(page, 'Edit').click();
    await button(page, 'Cancel').click();
    await expect(inDoubt).toBeVisible();
    await button(page, 'Discard').click();
    await button(page, 'Yes, discard it').click();
    await expect(inDoubt).toBeHidden();

    await typeLostSession(page);
    app.sheet.failNext('unknown-and-not-written');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await page.goBack();
    held.release();
    await expect(inDoubt).toBeVisible();
  });

  test('and a match then says how many rows there are, so that one more is noticed', async ({ page, app }) => {
    app.sheet.putRows('sessions', [['2026-12-26', 4.5, -150]]);
    await typeLostSession(page);
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('already has this Session, so');
    app.sheet.failNext('unknown-and-written');
    await button(page, 'Save anyway').click();
    await expect(alert(page)).toContainText('It may have been saved:');
    await button(page, 'Retry').click();
    await expect(alert(page)).toContainText('already has this Session 2 times.');
    await button(page, 'Edit').click();
    await button(page, 'Save').click();
    await expect(alert(page)).toContainText('already has this Session 2 times, so');
    await expect(alert(page).getByRole('listitem')).toHaveCount(2);
  });
});

test('After a reload at any address, what is on screen works', async ({ page }) => {
  const reloadAt = async (address: string) => {
    await page.goto(`/${address}`);
    await page.reload();
  };
  for (const address of ['', '#figures', '#trends', '#months', '#sessions', '#transfers', '#nonsense', '#edit-session-99']) {
    await reloadAt(address);
    await add(page, 'Session');
    await expect(page.getByRole('heading', { name: 'Add Session' }), address).toBeVisible();
  }
  for (const what of ['Session', 'Transfer'] as const) {
    await reloadAt(`#add-${what.toLowerCase()}`);
    await expect(page.getByRole('heading', { name: `Add ${what}` })).toBeVisible();
    await button(page, 'Cancel').click();
    await add(page, what);
    await expect(page.getByRole('heading', { name: `Add ${what}` })).toBeVisible();
  }
  for (const [address, row, heading] of [
    ['#edit-session-3', 'Mar 10, 2026', 'Edit Session'],
    ['#edit-transfer-2', 'Jan 1, 2026', 'Edit Transfer'],
  ] as const) {
    await reloadAt(address);
    await page.getByRole('link', { name: row }).click();
    await expect(page.getByRole('heading', { name: heading }), address).toBeVisible();
  }
});

test('When the save works but the figures cannot be loaded, the page says both', async ({ page, app }) => {
  await typeLostSession(page);
  app.sheet.failNext('did-not-happen', 'read');
  await button(page, 'Save').click();

  await expect(saved(page)).toBeVisible();
  await expect(alert(page)).toContainText('Your entry was saved, but the figures are out of date');
  await expect(figure(page, 'Profit')).toHaveText('$300');

  await button(page, 'Try again').click();
  await expect(figure(page, 'Profit')).toHaveText('$150');
  await expect(alert(page)).toBeHidden();
});
