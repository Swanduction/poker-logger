// The published page's way to the player's sheet: signing in to Google, picking the sheet,
// renewing, and everything that can go wrong on the way.
import type { Page } from '@playwright/test';
import { startServer } from '../src/server/server.ts';
import { createFakeSheet } from '../src/sheet/fake.ts';
import { cell } from '../tests/google-cell.ts';
import { ACCOUNT, createStandIn, SHEET_ID, type StandIn } from '../tests/google-stand-in.ts';
import { expect, later, NOON, pickButton, picker, pickFile, renewButton, reopen, signInButton, start, tap, test } from './live.ts';
import { button, choose, comeBack, figure, main, open } from './reading.ts';

const refreshButton = (page: Page) => button(page, 'Refresh');
const ranOut = (page: Page) => page.getByText('Your Google sign-in has run out.');
const signInScript = /Google’s sign-in/;

// Whatever a test does, the page never shows a secret, or what Google says in its own words.
test.afterEach(async ({ page, google }) => {
  if (page.url() === 'about:blank') return;
  const text = await page.locator('body').innerText();
  for (const secret of [...google.tokens, SHEET_ID, ACCOUNT, 'may not open', 'access_denied', 'Unable to parse']) {
    expect(text).not.toContain(secret);
  }
});

test.describe('The first time', () => {
  test('the page shows its name and Sign in with Google, and nothing else', async ({ page, google }) => {
    await page.goto('./');
    await expect(signInButton(page)).toBeVisible();
    expect(await page.locator('body').innerText()).toMatch(/^Poker Logger\s+Sign in with Google$/);
    await expect(page.getByRole('button')).toHaveCount(1);
    await expect(page.getByRole('link')).toHaveCount(0);
    expect(google.reads).toEqual([]);
  });

  test('signing in leads on to picking the sheet, and then to the figures', async ({ page, google }) => {
    await page.clock.setFixedTime(NOON);
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(figure(page, 'Bankroll')).toHaveText('$1,300');
    await expect(page.getByRole('link', { name: /^(Add|Edit)/ })).toHaveCount(0);
    expect(google.windows).toHaveLength(1);
    expect(google.reads).toEqual([SHEET_ID]);
  });

  test('the page asks for the files the player picks, and for nothing else', async ({ page, google }) => {
    await start(page);
    await reopen(page, 60);
    await tap(page, renewButton);
    await expect(ranOut(page)).toBeHidden();
    expect(google.windows.map(({ scope, include_granted_scopes }) => [scope, include_granted_scopes])).toEqual([
      ['https://www.googleapis.com/auth/drive.file', 'false'],
      ['https://www.googleapis.com/auth/drive.file', 'false'],
    ]);
    expect(google.pickers).toMatchObject([{ appId: '4242', selectableMimeTypes: 'application/vnd.google-apps.spreadsheet' }]);
  });
});

test.describe('For the same rows', () => {
  const rows = {
    sessions: [
      ['2026-02-14', 8, -410],
      ['2025-01-03', 4, 200],
      ['2025-01-03', 3, -150.5],
      ['2026-11-10', 6.5, 1325.25],
      ['2026-12-01', 1200, 5000],
      ['2026-03-01', null, 60],
    ],
    transfers: [['2025-01-01', 1000], ['2026-07-01', -300.1]],
  } satisfies { sessions: (string | number | null)[][]; transfers: (string | number)[][] };
  test.use({ rows });

  test('the figures, graphs, months and lists are those of the page with a server', async ({ page, context }) => {
    const server = await startServer({ sheet: createFakeSheet(rows), access: { devLogin: true } });
    try {
      const old = await context.newPage();
      await old.clock.setFixedTime(NOON);
      await old.goto(server.url);
      await page.clock.setFixedTime(NOON);
      await page.goto('./');
      await tap(page, signInButton);
      await pickFile(page);
      await expect(figure(page, 'Profit')).toHaveText('$5,964.75');

      const shown = async (of: Page) => {
        const all: string[] = [];
        for (const period of ['All time', 'This year', 'Last 90 days']) {
          for (const view of ['Figures', 'Trends', 'Months', 'Sessions', 'Transfers']) {
            await open(of, view);
            if (['Figures', 'Trends', 'Months'].includes(view)) {
              await choose(of, period);
              await expect(of.getByRole('heading', { name: period })).toBeVisible();
            }
            all.push(
              await of.locator('results-view').evaluate((element) => {
                for (const each of element.querySelectorAll('details')) each.open = true;
                const lines = [...element.querySelectorAll('svg path')].map((path) => path.getAttribute('d'));
                return [(element as HTMLElement).innerText, ...lines].join('\n');
              }),
            );
          }
        }
        return all;
      };
      const [now, before] = [await shown(page), await shown(old)];
      expect(before.join('\n')).toContain('Rows that could not be read');
      expect(now).toEqual(before);
    } finally {
      await server.close();
    }
  });
});

test.describe('Opened again', () => {
  test('while the sign-in is good, the page loads by itself, with no window and no pick', async ({ page, google }) => {
    await start(page);
    google.sheet.tabs[0]!.cells[1]![2] = cell(250);
    await reopen(page, 54); // it lasts 59 minutes and 59 seconds, less five minutes
    await expect(figure(page, 'Profit')).toHaveText('$350');
    await expect(renewButton(page)).toBeHidden();
    expect([google.windows.length, google.pickers.length, google.reads.length]).toEqual([1, 1, 2]);
  });

  test('five minutes before it runs out, it counts as run out: figures with their date, and one tap renews', async ({ page, google }) => {
    await start(page);
    google.sheet.tabs[0]!.cells[1]![2] = cell(250);
    await reopen(page, 55);
    await expect(renewButton(page)).toBeVisible();
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(main(page)).toContainText('What is shown was loaded on Dec 26, 2026, 12:00 PM and may be out of date.');
    for (const other of [refreshButton(page), button(page, 'Try again'), pickButton(page), signInButton(page)]) await expect(other).toHaveCount(0);
    expect(google.reads).toHaveLength(1);

    await tap(page, renewButton);
    await expect(figure(page, 'Profit')).toHaveText('$350');
    await expect(ranOut(page)).toBeHidden();
    expect(google.windows.map(({ prompt }) => prompt)).toEqual(['select_account', '']);
    expect([google.pickers.length, google.reads.length]).toEqual([1, 2]);
  });

  test('the last figures are there while the sheet is slow, with their date', async ({ page, google }) => {
    await start(page);
    const held = google.holdReads();
    await reopen(page, 10);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(main(page)).toContainText('Checking your sheet for changes. What is shown was loaded on Dec 26, 2026, 12:00 PM.');
    await expect.poll(() => held.length).toBe(1);
    held[0]!.release();
    await expect(page.getByText('Checking your sheet')).toBeHidden();
  });

  test('a Period never loaded on the phone says so once the sign-in has run out', async ({ page, google }) => {
    await start(page);
    await reopen(page, 60);
    await choose(page, 'This year');
    await expect(main(page)).toContainText('This year was never loaded on this phone, so there is nothing to show for it.');
    expect(google.reads).toHaveLength(1);
  });
});

test('A sign-in that runs out while the page is open says so by itself', async ({ page, google }) => {
  await page.clock.install({ time: NOON });
  await page.goto('./');
  await tap(page, signInButton);
  await pickFile(page);
  await expect(refreshButton(page)).toBeVisible();
  await page.clock.fastForward('56:00');
  await expect(ranOut(page)).toBeVisible();
  await expect(refreshButton(page)).toBeHidden();
  expect(google.windows).toHaveLength(1);
});

test.describe('A sign-in window', () => {
  const ACCOUNT_ADVICE = 'Sign in with the Google account that made the app’s Google project.';
  const shownNow = (page: Page) => page.locator('results-view').innerText();

  for (const [how, spoil, says, advice, nextPrompt] of [
    ['is closed', 'close', 'Google’s window was closed or left before you were signed in.', true, 'select_account'],
    ['is blocked', 'block', 'Your browser blocked Google’s window. Allow pop-ups for this page, then tap again.', false, ''],
    ['fails', 'refuse', 'Google did not sign you in.', true, 'select_account'],
  ] as const) {
    test(`that ${how} leaves the page as it was and says so, and the next tap works`, async ({ page, google }) => {
      await start(page);
      await reopen(page, 60);
      await expect(renewButton(page)).toBeVisible();
      await expect(page.getByText('Aug 10, 2025')).toBeVisible(); // the graph has its last date once it is measured
      const before = await shownNow(page);
      if (spoil === 'close') google.answerWindows('wait');
      if (spoil === 'refuse') google.answerWindows('refusal');
      if (spoil === 'block') await page.evaluate(() => Object.assign(window, { opens: window.open, open: () => null }));

      const popup = spoil === 'close' ? page.waitForEvent('popup') : null;
      await tap(page, renewButton);
      if (popup) {
        await (await popup).close();
      }

      const alert = page.getByRole('alert');
      await expect(alert).toContainText(says);
      if (advice) await expect(alert).toContainText(ACCOUNT_ADVICE);
      else await expect(alert).not.toContainText(ACCOUNT_ADVICE);
      expect(await shownNow(page)).toBe(before);
      expect(google.reads).toHaveLength(1);

      google.answerWindows('token');
      if (spoil === 'block') await page.evaluate(() => Object.assign(window, { open: (window as unknown as { opens: object }).opens }));
      await renewButton(page).click();
      await expect(ranOut(page)).toBeHidden();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect.poll(() => google.reads.length).toBe(2);
      // After one that ended badly the player can choose another account.
      expect(google.windows.at(-1)!.prompt).toBe(nextPrompt);
    });
  }

  test('that is closed the first time leaves the sign-in screen', async ({ page, google }) => {
    google.answerWindows('wait');
    await page.goto('./');
    const popup = page.waitForEvent('popup');
    await tap(page, signInButton);
    await (await popup).close();
    await expect(page.getByRole('alert')).toContainText(ACCOUNT_ADVICE);
    google.answerWindows('token');
    await signInButton(page).click();
    await expect(picker(page).getByRole('button', { name: 'Poker' })).toBeVisible();
  });
});

test.describe('A sign-in window left open behind the app', () => {
  const WAITING = 'Google’s window is still open. Finish signing in there, or tap again to start over.';

  test('is said to be waited for, and a tap goes on with it, for one load', async ({ page, context, google }) => {
    await start(page);
    await reopen(page, 60);
    google.answerWindows('wait');
    const popup = page.waitForEvent('popup');
    await tap(page, renewButton);
    const googles = await popup;
    await googles.getByRole('button', { name: 'Continue' }).waitFor();
    await comeBack(page);
    await expect(page.getByRole('alert')).toContainText(WAITING);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect([google.windows.length, google.reads.length]).toEqual([2, 1]); // the first time's included

    await renewButton(page).click();
    await expect.poll(() => google.windows.length).toBe(3);
    expect(google.windows[2]!.prompt).toBe('select_account'); // it may have been stuck on another account
    expect(context.pages()).toHaveLength(2); // the same window
    await expect(page.getByRole('alert')).toContainText(WAITING);
    await googles.getByRole('button', { name: 'Continue' }).click();
    await expect(ranOut(page)).toBeHidden();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    expect(google.reads).toHaveLength(2);
  });

  test('and closed after a second tap says so once, and the next tap works', async ({ page, google }) => {
    await page.goto('./');
    google.answerWindows('wait');
    const popup = page.waitForEvent('popup');
    await tap(page, signInButton);
    const googles = await popup;
    await signInButton(page).click();
    await expect.poll(() => google.windows.length).toBe(2);
    await googles.close();
    await expect(page.getByRole('alert')).toContainText('was closed or left before you were signed in');
    google.answerWindows('token');
    await signInButton(page).click();
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
  });

  test('whose first token comes after a second tap gives one load, whatever the second does', async ({ page, google }) => {
    await start(page);
    await reopen(page, 60);
    google.answerWindows('wait');
    // A browser that opens a window for each tap.
    await page.evaluate(() => {
      const real = window.open;
      let n = 0;
      window.open = (address, _name, how) => real(address, `window-${++n}`, how);
    });
    const popups: Page[] = [];
    page.on('popup', (popup) => popups.push(popup));
    await tap(page, renewButton);
    await expect.poll(() => popups.length).toBe(1);
    await renewButton(page).click();
    await expect.poll(() => popups.length).toBe(2);
    await popups[0]!.getByRole('button', { name: 'Continue' }).click();
    await expect(ranOut(page)).toBeHidden();
    await expect.poll(() => google.reads.length).toBe(2);
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    await popups[1]!.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => popups[1]!.isClosed()).toBe(true);
    await page.waitForTimeout(500); // long enough for a load that must not come
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(google.reads).toHaveLength(2);
  });

  test('is waited for no more once another page has renewed', async ({ page, context, google }) => {
    await start(page);
    const other = await context.newPage();
    for (const each of [page, other]) await reopen(each, 60);
    google.answerWindows('wait');
    const popup = page.waitForEvent('popup');
    await tap(page, renewButton);
    const googles = await popup;
    google.answerWindows('token');
    await tap(other, renewButton);
    await expect(ranOut(page)).toBeHidden();
    await expect.poll(() => google.reads.length).toBe(3); // one for each page
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    await comeBack(page); // and coming back loads again, as ever
    await expect.poll(() => google.reads.length).toBe(4);
    await googles.close();
    await page.waitForTimeout(700); // Google's script looks twice a second
    await page.clock.setFixedTime(later(120));
    await comeBack(page);
    await expect(ranOut(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0); // nothing of the window that didn't matter
  });
});

test('A token that comes after Google’s script took the window for closed is still used, for one load', async ({ page, google }) => {
  await start(page);
  await reopen(page, 60);
  google.answerWindows('wait');
  await page.evaluate(() => {
    const real = window.open;
    window.open = (...args) => (real(...args), { closed: true } as Window);
  });
  const popup = page.waitForEvent('popup');
  await tap(page, renewButton);
  await expect(page.getByRole('alert')).toContainText('was closed or left before you were signed in');
  await (await popup).getByRole('button', { name: 'Continue' }).click();
  await expect(ranOut(page)).toBeHidden();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
  expect(google.reads).toHaveLength(2);
});

test.describe('Picking the sheet', () => {
  test('closing the picker leaves a button to pick', async ({ page, google }) => {
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page, 'Cancel');
    await expect(pickButton(page)).toBeVisible();
    await expect(page.locator('results-view')).toHaveCount(0);
    await pickButton(page).click();
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    expect(google.windows).toHaveLength(1);
  });

  const WRONG: Record<string, { spoil: (sheet: StandIn) => void; says: string }> = {
    'a tab': { spoil: (s) => (s.tabs[2]!.title = 'Other'), says: 'The sheet has no tab named "Withdrawals/Deposits"' },
    'a header': { spoil: (s) => (s.tabs[0]!.cells[0]![1] = cell('Notes')), says: 'Row 1 of "Sessions + Summary" must have' },
    'the smoothing rate': { spoil: (s) => (s.tabs[0]!.cells[16]![9] = undefined), says: 'has no cell labelled "EWMA Smoothing Rate"' },
  };
  for (const [what, { spoil, says }] of Object.entries(WRONG)) {
    test(`a file without ${what} is told by what it lacks, and another can be picked`, async ({ page, google }) => {
      const other = createStandIn();
      spoil(other);
      google.files.set('Other', { id: 'other-file', standIn: other });
      await page.goto('./');
      await tap(page, signInButton);
      await pickFile(page, 'Other');
      await expect(page.getByRole('alert')).toContainText(says);
      await expect(page.locator('dl')).toHaveCount(0);

      await pickButton(page).click();
      await pickFile(page);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  const closePicker = (page: Page) => button(page, 'Close the picker');
  const frames = (page: Page) => page.locator('iframe[title="Google picker"]');
  const PICKER = /\/picker\?/;

  for (const [how, spoil] of [
    ['whose page does not load', (page: Page) => page.route(PICKER, (route) => route.abort())],
    ['that shows an error of Google’s', (page: Page) => page.route(PICKER, (route) => route.fulfill({ status: 403, body: 'That’s an error.' }))],
  ] as const) {
    test(`a picker ${how} can be closed from the page, which says what to do, and the next tap works`, async ({ page }) => {
      await spoil(page);
      await page.goto('./');
      await tap(page, signInButton);
      await expect(frames(page)).toHaveCount(1);
      await closePicker(page).click(); // over Google's layer, or the click would fail
      await expect(frames(page)).toHaveCount(0);
      await expect(closePicker(page)).toHaveCount(0);
      await expect(page.getByRole('alert')).toContainText('Google’s file picker was closed before you picked a sheet. Tap to open it again.');
      await expect(page.getByRole('alert')).toContainText('check your connection');
      await page.unroute(PICKER);
      await pickButton(page).click();
      await pickFile(page);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  test('a picker that takes ten minutes is not closed, and works', async ({ page }) => {
    const held = Promise.withResolvers<void>();
    await page.route(PICKER, async (route) => {
      await held.promise;
      await route.continue();
    });
    await page.clock.install({ time: NOON });
    await page.goto('./');
    await tap(page, signInButton);
    await expect(frames(page)).toHaveCount(1);
    await page.clock.fastForward('10:00');
    await comeBack(page);
    await expect(frames(page)).toHaveCount(1);
    await expect(pickButton(page)).toBeDisabled(); // so no second picker
    held.resolve();
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect(closePicker(page)).toHaveCount(0);
  });

  for (const action of ['picked', 'cancel', 'error']) {
    test(`an answer (${action}) from a picker that was closed changes nothing in the next`, async ({ page, google }) => {
      google.files.set('Other', { id: 'other-file', standIn: createStandIn([['2025-01-10', 1, 7]]) });
      await page.goto('./');
      await page.waitForFunction(() => 'picker' in ((window as { google?: object }).google ?? {}));
      await page.evaluate(() => {
        const { prototype } = (window as any).google.picker.PickerBuilder;
        const real = prototype.setCallback;
        prototype.setCallback = function (callback: unknown) {
          ((window as any).callbacks ??= []).push(callback);
          return real.call(this, callback);
        };
      });
      const lateAnswer = () => page.evaluate((action) => (window as any).callbacks[0]({ action, docs: [{ id: 'other-file' }] }), action);
      await tap(page, signInButton);
      await closePicker(page).click();
      await lateAnswer();
      await expect(page.getByRole('alert')).toContainText('was closed before you picked a sheet');
      await expect(page.locator('results-view')).toHaveCount(0);
      await pickButton(page).click();
      await lateAnswer();
      await expect(frames(page)).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await pickFile(page);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      await lateAnswer();
      expect(google.reads).toEqual([SHEET_ID]);
    });
  }

  test('without the picker in Google’s script, the page says that it did not work, and the next tap tries again', async ({ page }) => {
    await page.goto('./');
    await tap(page, signInButton);
    await pickFile(page, 'Cancel');
    await page.evaluate(() => {
      const { google } = window as any;
      Object.assign(window, { taken: google.picker });
      delete google.picker;
    });
    await pickButton(page).click();
    await expect(page.getByRole('alert')).toContainText('Google’s file picker did not work. Tap again.');
    await page.evaluate(() => ((window as any).google.picker = (window as any).taken));
    await pickButton(page).click();
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
  });

  test('with the phone held sideways, the way out of the picker covers none of it that can’t be scrolled to', async ({ page }) => {
    await page.setViewportSize({ width: 915, height: 412 });
    await page.goto('./');
    await tap(page, signInButton);
    await expect(frames(page)).toHaveCount(1);
    // Google's own dialog is on the page itself, 482 px high, from its top when the screen is lower than that.
    await frames(page).evaluate((frame) => Object.assign((frame as HTMLElement).style, { position: 'absolute', top: '0' }));
    const top = async () => (await closePicker(page).boundingBox())!.y;
    expect((await frames(page).boundingBox())!.y).toBe(0);
    expect(await top()).toBeGreaterThan(300);
    await page.evaluate(() => scrollTo(0, 10_000));
    const frame = (await frames(page).boundingBox())!;
    expect(frame.y + frame.height).toBeLessThanOrEqual(await top());
  });

  test('another sheet never shows under it the figures of the one before', async ({ page, google }) => {
    await start(page);
    google.files.set('Other', { id: 'other-file', standIn: createStandIn([['2025-01-10', 1, 7]]) });
    google.takeBack(SHEET_ID);
    await refreshButton(page).click();
    await pickButton(page).click();
    const held = google.holdReads();
    await pickFile(page, 'Other');
    await expect.poll(() => held.length).toBe(1);
    await expect(page.locator('dl')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    held[0]!.release();
    await expect(figure(page, 'Profit')).toHaveText('$7');
  });

  for (const status of [403, 404]) {
    test(`a ${status} from Google says that the app can't open the sheet any more, keeps the figures and offers to pick`, async ({ page, google }) => {
      await start(page);
      if (status === 404) google.takeBack(SHEET_ID);
      else google.sheet.failNext('read', 403);
      await page.clock.setFixedTime(later(2));
      await refreshButton(page).click();
      const alert = page.getByRole('alert');
      await expect(alert).toContainText("The app can't open the sheet any more");
      await expect(alert).toContainText('These were loaded on Dec 26, 2026, 12:00 PM');
      await expect(figure(page, 'Profit')).toHaveText('$300');

      if (status === 404) {
        await reopen(page, 3); // still there after a restart
        await expect(alert).toContainText('These were loaded on Dec 26, 2026, 12:00 PM');
        await expect(figure(page, 'Profit')).toHaveText('$300');
      }

      await tap(page, pickButton);
      await pickFile(page);
      await expect(alert).toHaveCount(0);
      await expect(figure(page, 'Profit')).toHaveText('$300');
      expect(google.windows).toHaveLength(1);
    });
  }
});

test('A refused token asks for a tap, and is not tried again', async ({ page, google }) => {
  await start(page);
  google.withdrawTokens();
  await refreshButton(page).click();
  await expect(renewButton(page)).toBeVisible();
  await expect(figure(page, 'Profit')).toHaveText('$300');
  await expect(main(page)).toContainText('What is shown was loaded on Dec 26, 2026, 12:00 PM');
  await comeBack(page);
  await reopen(page, 1);
  await expect(renewButton(page)).toBeVisible();
  expect([google.windows.length, google.reads.length]).toEqual([1, 2]);

  await tap(page, renewButton);
  await expect(renewButton(page)).toBeHidden();
  await expect.poll(() => google.reads.length).toBe(3);
  expect(google.pickers).toHaveLength(1);
});

for (const how of [400, 401, 403, 404, 429, 500] as const) {
  test(`What Google says with a ${how} is never shown, in its words or with what it quotes`, async ({ page, google }) => {
    await start(page);
    for (let i = 0; i < 2; i++) google.sheet.failNext('read', how); // a 401 or 500 is tried twice
    await refreshButton(page).click();
    await expect(how === 401 ? renewButton(page) : page.getByRole('alert')).toBeVisible();
    // The check after each test does the rest.
  });
}

test.describe('While a load is under way', () => {
  test('a second Refresh starts nothing', async ({ page, google }) => {
    await start(page);
    const held = google.holdReads();
    await refreshButton(page).click();
    await expect.poll(() => held.length).toBe(1);
    await refreshButton(page).dispatchEvent('click'); // it only says that it is disabled
    held[0]!.release();
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    expect(held).toHaveLength(1);
  });

  test('another Period chosen wins, though the answer before it comes later', async ({ page, google }) => {
    await start(page);
    const held = google.holdReads();
    await refreshButton(page).click();
    await expect.poll(() => held.length).toBe(1);
    await choose(page, 'This year');
    await expect.poll(() => held.length).toBe(2);
    held[1]!.release();
    await expect(page.getByRole('heading', { name: 'This year' })).toBeVisible();
    held[0]!.release();
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    await expect(figure(page, 'Profit')).toHaveText('$100');
  });

  test('a sign-in that ends later loads once', async ({ page, google }) => {
    await start(page);
    const held = google.holdReads();
    await refreshButton(page).click();
    await expect.poll(() => held.length).toBe(1);
    await page.clock.setFixedTime(later(60));
    await comeBack(page);
    google.answerWindows('wait');
    const popup = page.waitForEvent('popup');
    await renewButton(page).click();
    await comeBack(page);
    await (await popup).getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => held.length).toBe(2);
    await comeBack(page); // as when Google's window goes from over it
    google.sheet.tabs[0]!.cells[1]![2] = cell(250);
    for (const each of held) each.release();
    await expect(figure(page, 'Profit')).toHaveText('$350');
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    expect(held).toHaveLength(2);
  });

  test('coming back to the front loads only when the sign-in is good, and opens no window', async ({ page, google }) => {
    await start(page);
    await comeBack(page);
    await expect.poll(() => google.reads.length).toBe(2);
    await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
    await page.clock.setFixedTime(later(60));
    await comeBack(page);
    await expect(renewButton(page)).toBeVisible();
    expect([google.windows.length, google.reads.length]).toEqual([1, 2]);
  });
});

test('With the app open twice, renewing in one page serves the other', async ({ page, context, google }) => {
  await start(page);
  const other = await context.newPage();
  for (const each of [page, other]) await reopen(each, 60);
  await expect(renewButton(other)).toBeVisible();
  await tap(page, renewButton);
  await expect(renewButton(page)).toBeHidden();
  await expect(renewButton(other)).toBeHidden();
  await expect(refreshButton(other)).not.toHaveAttribute('aria-disabled');
  google.sheet.tabs[0]!.cells[1]![2] = cell(250);
  await refreshButton(other).click();
  await expect(figure(other, 'Profit')).toHaveText('$350');
  expect(google.windows).toHaveLength(2);
});

test('When the phone won’t store the sign-in, the page works until it is closed and says that it will ask again', async ({ page, google }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'sign-in') throw new DOMException('No room', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await start(page);
  await expect(main(page)).toContainText('The app works until you close it, and asks again the next time.');
  await comeBack(page);
  await expect.poll(() => google.reads.length).toBe(2);
  await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
  await refreshButton(page).click();
  await expect.poll(() => google.reads.length).toBe(3);
  await reopen(page, 1);
  await expect(signInButton(page)).toBeVisible();
});

/** From here on the phone refuses to change what it keeps of the sign-in and the sheet. */
const refuseChanges = (page: Page) =>
  page.evaluate(() => {
    for (const change of ['put', 'delete'] as const) {
      const real = IDBObjectStore.prototype[change] as (...args: unknown[]) => IDBRequest;
      Object.assign(IDBObjectStore.prototype, {
        [change](this: IDBObjectStore, ...args: unknown[]) {
          if (this.name === 'sign-in') throw new DOMException('No room', 'QuotaExceededError');
          return real.apply(this, args);
        },
      });
    }
  });

test('A refused token that the phone won’t give up is still not tried again', async ({ page, google }) => {
  await start(page);
  await refuseChanges(page);
  google.withdrawTokens();
  await refreshButton(page).click();
  await expect(renewButton(page)).toBeVisible();
  await comeBack(page);
  await tap(page, renewButton); // had it been tried again, there would be nothing to tap
  await expect(renewButton(page)).toBeHidden();
  await expect(refreshButton(page)).not.toHaveAttribute('aria-disabled');
  expect(google.reads).toHaveLength(3);
});

test('A newly picked sheet that the phone won’t store stays the one in use, and the page says so', async ({ page, google }) => {
  await start(page);
  await refuseChanges(page);
  google.files.set('Other', { id: 'other-file', standIn: createStandIn([['2025-01-10', 1, 7]]) });
  google.takeBack(SHEET_ID);
  await refreshButton(page).click();
  await pickButton(page).click();
  await pickFile(page, 'Other');
  await expect(figure(page, 'Profit')).toHaveText('$7');
  await expect(main(page)).toContainText('The app works until you close it, and asks again the next time.');
  await comeBack(page);
  await expect.poll(() => google.reads.length).toBe(4);
  await expect(figure(page, 'Profit')).toHaveText('$7');
  expect(google.reads.at(-1)).toBe('other-file');
});

test.describe('While Google’s scripts', () => {
  test('are still loading, a tap to sign in or to pick says that it is getting ready and opens nothing', async ({ page, google }) => {
    google.scripts('sign-in', 'hold');
    google.scripts('picker', 'hold');
    await page.goto('./', { waitUntil: 'commit' });
    await signInButton(page).click();
    await expect(page.getByRole('alert')).toContainText('Google’s sign-in is still getting ready. Tap again in a moment.');
    expect(google.windows).toEqual([]);
    google.scripts('sign-in', 'normally');
    await expect(page.getByRole('alert')).toContainText('Google’s sign-in is ready. Tap again.');
    await signInButton(page).click();

    await expect(pickButton(page)).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Google’s file picker is still getting ready.');
    await pickButton(page).click();
    expect(google.pickers).toEqual([]);
    google.scripts('picker', 'normally');
    await expect(page.getByRole('alert')).toContainText('Google’s file picker is ready. Tap again.');
    await pickButton(page).click();
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
  });

  test('don’t load, the page says so and the next tap asks for them again', async ({ page, google }) => {
    google.scripts('sign-in', 'fail');
    await page.goto('./');
    await expect(page.getByRole('alert')).toContainText('Google’s sign-in could not be loaded. Check your connection, then tap again.');
    google.scripts('sign-in', 'hold');
    await signInButton(page).click();
    await expect(page.getByRole('alert')).toContainText('still getting ready');
    google.scripts('sign-in', 'normally');
    await expect(page.getByRole('alert')).toContainText('is ready. Tap again.');
    expect(google.windows).toEqual([]);
    await tap(page, signInButton);
    await pickFile(page);
    await expect(figure(page, 'Profit')).toHaveText('$300');
  });

  test('are missing, coming back to the app asks for them, so that one tap is enough', async ({ page, google }) => {
    await start(page);
    google.scripts('sign-in', 'fail');
    await reopen(page, 60);
    await expect(page.getByRole('alert')).toContainText(signInScript);
    google.scripts('sign-in', 'normally');
    await comeBack(page);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await tap(page, renewButton);
    await expect(ranOut(page)).toBeHidden();
  });

  test('never come, the page shows its figures all the same', async ({ page, google }) => {
    await start(page);
    google.scripts('sign-in', 'hold');
    google.scripts('picker', 'hold');
    await reopen(page, 1);
    await expect(figure(page, 'Profit')).toHaveText('$300');
    await expect.poll(() => google.reads.length).toBe(2);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
