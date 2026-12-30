// Figures that may be out of date always say so, and none stay after a refusal: every way
// they can come to be on screen, against everything that can happen next.
import type { Page } from '@playwright/test';
import { button, changeStored, choose, comeBack, field, isLoad, open, switchTo } from './reading.ts';
import { expect, test, type App } from './serve.ts';

test.use({
  seed: {
    sessions: [['2025-01-10', 4, 200], ['2026-03-10', 5, 100]],
    transfers: [['2025-01-01', 1000]],
  },
  // So that a test can refuse a save and fail the load after it: the server does one at a time.
  serviceWorkers: 'block',
});

/** Does `what`, and waits until the load that it starts has ended. */
async function andLoad(page: Page, what: () => Promise<unknown>): Promise<void> {
  const answered = page.waitForResponse((res) => res.url().includes('/api/results'));
  await what();
  await (await answered).finished();
  await expect(page.locator('.load-error button:disabled')).toHaveCount(0);
}
const reload = (page: Page) => andLoad(page, () => page.getByRole('button', { name: /^(Refresh|Try again)$/ }).last().click());

async function add(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Add Transfer' }).click();
  await page.getByRole('radio', { name: 'Money in' }).check();
  await field(page, 'Amount').fill('50');
  await button(page, 'Save').click();
}

/** How the figures came to be on screen, or not. All time is chosen. */
const BEFORE: Record<string, (page: Page, app: App) => Promise<void>> = {
  loaded: async () => {},
  'from the phone': async (page, app) => {
    app.answer502('/api');
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date('2026-12-28T19:00:00Z'));
    await andLoad(page, () => page.goto('/'));
  },
  'kept through a failed load': async (page, app) => {
    app.sheet.failNext('did-not-happen', 'read');
    await reload(page);
  },
  'kept while the PC is away': async (page, app) => {
    app.answer502('/api');
    await reload(page);
  },
  refused: async (page, app) => {
    app.refuseAccess();
    await reload(page);
  },
};

/** What happens next. */
const NEXT: Record<string, (page: Page, app: App) => Promise<void>> = {
  nothing: async () => {},
  'another Period and back, both on their way': async (page, app) => {
    const held = app.holdAnswers(isLoad);
    await choose(page, 'This year');
    await expect.poll(() => held.length).toBe(1);
    await choose(page, 'All time');
    await expect.poll(() => held.length).toBe(2);
  },
  'another Period and back, both failing': async (page, app) => {
    app.answer502('/api');
    await andLoad(page, () => choose(page, 'This year'));
    await andLoad(page, () => choose(page, 'All time'));
  },
  'a load on its way': async (page, app) => {
    const held = app.holdAnswers(isLoad);
    await page.getByRole('button', { name: /^(Refresh|Try again)$/ }).last().click();
    await expect.poll(() => held.length).toBe(1);
  },
  'a load that fails': async (page, app) => {
    app.sheet.failNext('did-not-happen', 'read');
    await reload(page);
  },
  'a load that works': (page) => reload(page),
  'a load that is refused': async (page, app) => {
    app.refuseAccess();
    await reload(page);
  },
  'a save, its load on its way': async (page, app) => {
    const held = app.holdAnswers(isLoad);
    await add(page);
    await expect.poll(() => held.length).toBe(1);
  },
  'a save, its load failing': async (page, app) => {
    app.answer502(isLoad);
    await andLoad(page, () => add(page));
  },
  'a save, its load working': (page) => andLoad(page, () => add(page)),
  'a save that is refused, while loads fail': async (page, app) => {
    app.answer502(isLoad);
    await page.route('**/api/transfers', (route) => route.fulfill({ status: 403, body: 'Forbidden' }));
    await add(page);
    await expect(page.getByRole('region', { name: 'Kept on this phone' })).toContainText('Not saved:');
  },
};

/** What is on screen: figures said to be current, figures said to be old, or none. */
const TABLE = `
                                           | loaded  | from the phone | kept through a failed load | kept while the PC is away | refused
nothing                                    | current | old            | old                        | old                       | none
another Period and back, both on their way | current | old            | old                        | old                       | none
another Period and back, both failing      | old     | old            | old                        | old                       | none
a load on its way                          | current | old            | old                        | old                       | none
a load that fails                          | old     | old            | old                        | old                       | none
a load that works                          | current | current        | current                    | current                   | current
a load that is refused                     | none    | none           | none                       | none                      | none
a save, its load on its way                | current | old            | old                        | old                       | none
a save, its load failing                   | old     | old            | old                        | old                       | none
a save, its load working                   | current | current        | current                    | current                   | current
a save that is refused, while loads fail   | none    | none           | none                       | none                      | none`;

const shown = (page: Page): Promise<string> =>
  page.evaluate(() => {
    if (document.querySelector('figures-view, session-list') === null) return 'none';
    const note = document.querySelector('.load-error')?.textContent ?? '';
    return note.includes('may be out of date') ? 'old' : note === '' ? 'current' : `with ${note}`;
  });

const [, header, ...rows] = TABLE.split('\n').map((line) => line.split('|').map((cell) => cell.trim()));
for (const [next, ...cells] of rows) {
  test(`After ${next}, the page says how old its figures are`, async ({ page, app }) => {
    for (const [i, expected] of cells.entries()) {
      const before = header![i + 1]!;
      app.answerNormally();
      await page.unrouteAll();
      if (app.sheet.rows('transfers').length > 1) app.sheet.changeRow('transfers', 3, [null, null]); // the last save's
      await page.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
      await page.goto('about:blank');
      await andLoad(page, () => page.goto('/'));
      await andLoad(page, () => choose(page, 'This year'));
      await andLoad(page, () => choose(page, 'All time'));
      await BEFORE[before]!(page, app);
      app.answerNormally();

      await NEXT[next!]!(page, app);

      await expect.poll(() => shown(page), `${before}: the figures`).toBe(expected);
      await open(page, 'Sessions');
      await expect.poll(() => shown(page), `${before}: the list`).toBe(expected);
    }
  });
}

test('After a save that is refused, none are left on the phone either, whatever the next load says', async ({ page, app }) => {
  await andLoad(page, () => page.goto('/'));
  await NEXT['a save that is refused, while loads fail']!(page, app);
  await expect(page.getByRole('alert').filter({ hasText: 'Access was refused' })).toBeVisible();
  await andLoad(page, () => page.reload());
  await expect(page.getByRole('alert').filter({ hasText: 'All time was never loaded on this phone' })).toBeVisible();
  expect(await shown(page)).toBe('none');
});

test('A Period that is still loading is not said to have failed because the one before did', async ({ page, app }) => {
  await andLoad(page, () => page.goto('/'));
  app.answer502('/api');
  await andLoad(page, () => choose(page, 'This year'));
  await expect(page.locator('.load-error')).toContainText('This year was never loaded');
  const held = app.holdAnswers(isLoad);
  await choose(page, 'Last 90 days');
  await expect.poll(() => held.length).toBe(1);
  await expect(page.getByText('Loading…')).toBeVisible();
  await expect(page.locator('.load-error')).toHaveCount(0);
});

test('A load that takes a while says how old the figures on screen are, until it ends', async ({ page, app }) => {
  await page.clock.install({ time: new Date('2026-12-26T19:00:00Z') });
  await andLoad(page, () => page.goto('/'));
  const held = app.holdAnswers(isLoad);
  await comeBack(page);
  await expect.poll(() => held.length).toBe(1);
  const note = page.getByText('Checking your sheet for changes. What is shown was loaded on Dec 26, 2026, 12:00 PM.');
  await page.clock.runFor(2_000);
  await expect(note).toHaveCount(0); // no word flashes up on a quick load
  await page.clock.runFor(1_500);
  await expect(note).toBeVisible();
  await open(page, 'Sessions');
  await expect(note).toBeVisible();
  held[0]!.release();
  await expect(note).toHaveCount(0);
  expect(await shown(page)).toBe('current');
});

test('A refusal in one page takes the figures off every other that is open', async ({ page, app }) => {
  await andLoad(page, () => page.goto('/'));
  const other = await page.context().newPage();
  await andLoad(other, () => other.goto('/'));
  expect(await shown(other)).toBe('current');
  app.refuseAccess();
  await reload(page);
  await expect.poll(() => shown(other)).toBe('none');
  await expect(other.getByRole('alert')).toContainText('Access was refused');
});

test('Once a failed load has said whose the figures are, older ones of the other kind stay away', async ({ page, app }) => {
  await page.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
  await andLoad(page, () => page.goto('/'));
  await switchTo(app, { madeUp: false });
  await page.clock.setFixedTime(new Date('2026-12-26T19:01:00Z'));
  app.sheet.failNext('did-not-happen', 'read');
  await reload(page);
  await expect(page.getByText('Made-up data')).toBeHidden();
  app.answer502('/api');
  await reload(page);
  await expect(page.locator('.load-error')).toContainText('All time was never loaded on this phone');
  expect(await shown(page)).toBe('none');
  await expect(page.getByText('Made-up data')).toBeHidden();
});

test('A fault in the page’s own code while loading is told, with a way to try again', async ({ page }) => {
  await page.route('**/api/results', (route) => route.fulfill({ json: null })); // which the server never answers
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('All time could not be loaded. Something went wrong in the app.');
  await page.unrouteAll();
  await andLoad(page, () => button(page, 'Try again').click());
  await expect.poll(() => shown(page)).toBe('current');
});

test('Figures kept by another version of the app are not shown, nor said to have never been loaded', async ({ page, app }) => {
  await andLoad(page, () => page.goto('/'));
  await changeStored(page, 'figures', { shape: 1, answer: { made: 'otherwise' } });
  app.answer502('/api');
  await andLoad(page, () => page.reload());
  const error = page.locator('.load-error');
  await expect(error).toContainText('All time was kept on this phone by another version of the app');
  await expect(error).not.toContainText('never loaded');
  expect(await shown(page)).toBe('none');
  await open(page, 'Sessions');
  await expect(error).not.toContainText('never loaded');
  expect(await shown(page)).toBe('none');

  // One that really was never loaded still says so.
  await open(page, 'Figures');
  await andLoad(page, () => choose(page, 'This year'));
  await expect(error).toContainText('This year was never loaded on this phone');
  app.answerNormally();
  await andLoad(page, () => choose(page, 'All time'));
  await expect.poll(() => shown(page)).toBe('current');
});

test('A custom Period no longer kept on the phone is not said to have never been loaded', async ({ page, app }) => {
  await andLoad(page, () => page.goto('/'));
  const custom = async (to: string) => {
    await choose(page, 'Custom');
    await page.getByLabel('From', { exact: true }).fill('2025-01-01');
    await page.getByLabel('To', { exact: true }).fill(to);
    await andLoad(page, () => button(page, 'Apply').click());
  };
  for (const day of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    await page.clock.setFixedTime(new Date(`2026-12-26T19:0${day}:00Z`));
    await custom(`2025-06-0${day}`);
  }
  app.answer502('/api');
  await custom('2025-06-01');
  await expect(page.locator('.load-error')).toContainText('Jan 1, 2025 – Jun 1, 2025 is not kept on this phone');
  await custom('2025-06-02');
  await expect.poll(() => shown(page)).toBe('old');
});
