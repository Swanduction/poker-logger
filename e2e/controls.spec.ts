// Where the page's controls are and how they look: the periods in one row, Refresh in the
// header, and Add Session and Add Transfer in reach of the thumb without hiding anything.
// The layout and its numbers are those of issue #12.
import type { Locator, Page } from '@playwright/test';
import { sidewaysOverflow } from './layout.ts';
import { button, cells, choose, figure, fillLost, fillSession, LATE_EVENING, main, open, saved, switchTo } from './reading.ts';
import { expect, test } from './serve.ts';
import { MADE_UP } from '../src/sheet/made-up.ts';

const VIEWS = ['Figures', 'Trends', 'Months', 'Sessions', 'Transfers'];
const PHONES = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 412, height: 915 },
];
const SMALLEST = PHONES[0]!;
const DESKTOP = { width: 1280, height: 800 };

test.use({ seed: MADE_UP });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(LATE_EVENING);
});

const header = (page: Page): Locator => page.getByRole('banner');
const refresh = (page: Page): Locator => button(header(page), 'Refresh');
const periods = (page: Page): Locator => page.getByRole('group', { name: 'Period' }).getByRole('button');
const viewLinks = (page: Page): Locator => page.getByRole('navigation').getByRole('link');
const bar = (page: Page): Locator => page.locator('.add-links');
const add = (page: Page, what: 'Session' | 'Transfer'): Locator => page.getByRole('link', { name: `Add ${what}`, exact: true });
const customForm = (page: Page): Locator => page.getByRole('form', { name: 'Custom period' });

async function start(page: Page, size?: { width: number; height: number }): Promise<void> {
  if (size) await page.setViewportSize(size);
  await page.goto('/');
  await expect(main(page).getByRole('heading', { level: 2 })).toBeVisible();
}

async function openView(page: Page, view: string): Promise<void> {
  await open(page, view);
  await expect(viewLinks(page).filter({ hasText: view })).toHaveAttribute('aria-current', 'page');
  await expect(main(page).getByRole('heading', { level: 2 })).toBeVisible();
}

const boxOf = async (of: Locator) => {
  const { x, y, width, height } = (await of.boundingBox())!;
  return { left: x, right: x + width, top: y, bottom: y + height, width, height };
};
const boxesOf = async (all: Locator) => Promise.all((await all.all()).map(boxOf));

/** Checks that each is on the screen from side to side, holds its own text, and overlaps no other. */
async function expectWhole(page: Page, all: Locator, { oneLine }: { oneLine: boolean }): Promise<void> {
  const boxes = await boxesOf(all);
  expect(boxes.length).toBeGreaterThan(0);
  for (const [i, each] of (await all.all()).entries()) {
    const box = boxes[i]!;
    const text = await each.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      return { said: el.textContent, left, right, top, bottom, lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
    });
    expect(box.left, text.said).toBeGreaterThanOrEqual(0);
    expect(box.right, text.said).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(text.left, text.said).toBeGreaterThanOrEqual(box.left);
    expect(text.right, text.said).toBeLessThanOrEqual(box.right);
    expect(text.top, text.said).toBeGreaterThanOrEqual(box.top);
    expect(text.bottom, text.said).toBeLessThanOrEqual(box.bottom);
    if (oneLine) expect(text.lines, text.said).toBe(1);
    for (const other of boxes.slice(i + 1)) {
      const touching = 0.1; // rounding
      const apart =
        other.left >= box.right - touching || other.right <= box.left + touching || other.top >= box.bottom - touching || other.bottom <= box.top + touching;
      expect(apart, `${text.said} is clear of the others`).toBe(true);
    }
  }
}

/** The contrast of an element's own colour with what is behind it. */
const contrast = (of: Locator): Promise<number> =>
  of.evaluate((el) => {
    const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
    const luminance = (color: string) => {
      const [r, g, b] = channels(color).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    let behind: Element = el;
    while (channels(getComputedStyle(behind).backgroundColor)[3] === 0) behind = behind.parentElement!;
    const [low, high] = [getComputedStyle(el).color, getComputedStyle(behind).backgroundColor].map(luminance).sort((a, b) => a - b);
    return (high! + 0.05) / (low! + 0.05);
  });

const scrollToEnd = (page: Page): Promise<void> => page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));

for (const size of [...PHONES, DESKTOP]) {
  test(`At ${size.width} px the five periods are whole, in one row, and nothing scrolls sideways`, async ({ page }) => {
    await start(page, size);
    for (const view of VIEWS) {
      await openView(page, view);
      await expectWhole(page, viewLinks(page), { oneLine: true });
      expect(await sidewaysOverflow(page), view).toBe(0);
      if (view === 'Sessions' || view === 'Transfers') continue; // they follow no Period
      await expect(periods(page)).toHaveText(['All', 'Year', '12 mo', '90 days', 'Custom']);
      await expectWhole(page, periods(page), { oneLine: true });
      const boxes = await boxesOf(periods(page));
      boxes.slice(1).forEach((box, i) => {
        expect(box.top, view).toBe(boxes[0]!.top);
        expect(box.left, view).toBeGreaterThan(boxes[i]!.left);
      });
    }
  });
}

test('Each named period is one tap, is said in full to a screen reader, and is marked once chosen', async ({ page }) => {
  await start(page);
  for (const [text, name, profit] of [
    ['Year', 'This year', '$2,315'],
    ['12 mo', 'Last 12 months', '$2,040'],
    ['90 days', 'Last 90 days', '$1,040'],
    ['All', 'All time', '$3,005'],
  ] as const) {
    await periods(page).getByText(text, { exact: true }).click();
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(name);
    await expect(figure(page, 'Profit')).toHaveText(profit);
    await expect(page.getByRole('button', { pressed: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name, exact: true, pressed: true })).toHaveText(text);
    const fill = (of: Locator) => of.evaluate((el) => getComputedStyle(el).backgroundColor);
    const others = await Promise.all((await page.locator('[aria-pressed="false"]').all()).map(fill));
    expect(others).toHaveLength(4);
    expect(others).not.toContain(await fill(page.getByRole('button', { pressed: true })));
  }
});

test('The custom dates open under the row, and go when Custom is tapped again, a range is applied or another period chosen', async ({ page }) => {
  await start(page);
  const form = customForm(page);
  await expect(form).toHaveCount(0);

  await choose(page, 'Custom');
  await expect(form).toBeVisible();
  expect((await boxOf(form)).top).toBeGreaterThanOrEqual((await boxOf(periods(page).first())).bottom);
  await expect(refresh(page)).toBeVisible();
  await expect(bar(page)).toBeVisible();
  await choose(page, 'Custom');
  await expect(form).toHaveCount(0);

  await choose(page, 'Custom');
  await choose(page, 'This year');
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('This year');

  await choose(page, 'Custom');
  await page.getByLabel('From', { exact: true }).fill('2025-01-01');
  await page.getByLabel('To', { exact: true }).fill('2025-12-31');
  await button(page, 'Apply').click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Jan 1, 2025 – Dec 31, 2025');
  await expect(page.getByRole('button', { pressed: true })).toHaveText('Custom');
});

test.describe('Refresh', () => {
  test.use({ seed: { sessions: [['2026-02-14', 8, -410]], transfers: [['2026-01-01', 1000]] } });

  for (const [view, before, after] of [
    ['Figures', '−$410', '$400'],
    ['Trends', '0 of 1', '1 of 1'],
    ['Months', '−$410', '$400'],
    ['Sessions', '−$410', '$400'],
    ['Transfers', '$1,000', '$2,000'],
  ] as const) {
    test(`is in the header on ${view}, and a tap shows what changed in the sheet`, async ({ page, app }) => {
      await start(page);
      await openView(page, view);
      await expect(main(page)).toContainText(before);
      const { width, height } = await boxOf(refresh(page));
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);

      app.sheet.changeRow('sessions', 2, ['2026-02-14', 8, 400]);
      app.sheet.changeRow('transfers', 2, ['2026-01-01', 2000]);
      await refresh(page).click();
      await expect(main(page)).toContainText(after);
      await expect(main(page)).not.toContainText(before);
    });
  }

  test('cannot be pressed again while a load is running, and looks it', async ({ page, app }) => {
    await start(page);
    const opacity = () => refresh(page).evaluate((el) => Number(getComputedStyle(el).opacity));
    await expect(refresh(page)).toBeEnabled();
    expect(await opacity()).toBe(1);

    const held = app.sheet.holdNext('read');
    await refresh(page).click();
    await held.reached;
    await expect(refresh(page)).toBeDisabled();
    expect(await opacity()).toBeLessThanOrEqual(0.5);
    held.release();
    await expect(refresh(page)).toBeEnabled();
  });

  test('pressed by keyboard keeps the focus, and a second press during the load starts nothing', async ({ page, app }) => {
    await start(page);
    const loads = () => app.requests.filter(({ path }) => path === '/api/results').length;
    await expect(refresh(page)).toBeEnabled();
    const held = app.sheet.holdNext('read');
    await refresh(page).press('Enter');
    await held.reached;
    expect(loads()).toBe(2);
    await expect(refresh(page)).toBeDisabled(); // as a screen reader hears it
    await expect(refresh(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await refresh(page).dispatchEvent('click');
    held.release();
    await expect(refresh(page)).toBeEnabled();
    await expect(refresh(page)).toBeFocused();
    expect(loads()).toBe(2);
  });

  for (const [view, row] of [
    ['Sessions', ['Feb 14, 2026', '8', '−$410']],
    ['Transfers', ['Jan 1, 2026', '$1,000']],
  ] as const) {
    test(`that fails from the ${view} list says so and keeps the list`, async ({ page, app }) => {
      await start(page);
      await openView(page, view);
      app.sheet.failNext('did-not-happen');
      await refresh(page).click();
      await expect(page.getByRole('alert')).toContainText('Your results could not be refreshed. The sheet could not be reached.');
      expect(await cells(page.getByRole('table', { name: view }))).toEqual([row]);
    });
  }
});

for (const size of PHONES) {
  for (const madeUp of [true, false]) {
    test(`At ${size.width} px the header is one line ${madeUp ? 'with' : 'without'} the made-up mark`, async ({ page, app }) => {
      await switchTo(app, { madeUp });
      await start(page, size);
      const title = page.getByRole('heading', { level: 1 });
      const mark = header(page).getByText('Made-up data');
      await expect(mark).toHaveCount(madeUp ? 1 : 0);
      const items = madeUp ? [title, mark, refresh(page)] : [title, refresh(page)];
      await expectWhole(page, header(page).locator(madeUp ? 'h1, .made-up' : 'h1'), { oneLine: true });

      const boxes = await Promise.all(items.map(boxOf));
      const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
      boxes.slice(1).forEach((box, i) => {
        expect(box.left).toBeGreaterThanOrEqual(boxes[i]!.right);
        expect(Math.abs(middle(box) - middle(boxes[0]!))).toBeLessThanOrEqual(1);
      });
      expect(size.width - boxes.at(-1)!.right).toBeGreaterThanOrEqual(0);
      expect(size.width - boxes.at(-1)!.right).toBeLessThanOrEqual(16);
    });
  }
}

const inMonth = (i: number): string => `2025-${String(1 + (i % 12)).padStart(2, '0')}-15`;
/** Enough Sessions and Transfers that their lists scroll on every phone. */
const LONG = {
  sessions: Array.from({ length: 40 }, (_, i) => [inMonth(i), 4, 10 * i] as const),
  transfers: Array.from({ length: 40 }, (_, i) => [inMonth(i), 100 + i] as const),
};

/** Where the lowest text of the open view ends, the Add links' own left out. */
const lastLineOf = (page: Page): Promise<number> =>
  main(page).evaluate((el) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let lowest = 0;
    while (texts.nextNode()) {
      const around = texts.currentNode.parentElement!;
      const folded = around.closest('details:not([open])') !== null && around.closest('summary') === null;
      if (folded || around.closest('.add-links') !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      lowest = Math.max(lowest, range.getBoundingClientRect().bottom);
    }
    return lowest;
  });

/** Goes through the page with the Tab key, checking that nothing it reaches is behind the Add links. Gives how many it reached. */
async function tabThrough(page: Page, view: string): Promise<number> {
  const top = (await boxOf(bar(page))).top;
  let reached = 0;
  // Round the whole page: from the link just tapped until focus leaves it.
  for (;;) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const el = document.activeElement!;
      if (el === document.body) return null;
      return { inBar: el.closest('.add-links') !== null, said: el.textContent.trim(), bottom: el.getBoundingClientRect().bottom };
    });
    if (focused === null || reached > 100) break;
    reached++;
    if (!focused.inBar) expect(focused.bottom, `${view}: ${focused.said}`).toBeLessThanOrEqual(top);
  }
  return reached;
}

test.describe('With long lists', () => {
  test.use({ seed: LONG });

  for (const size of PHONES) {
    test(`At ${size.width} px the Add links stay at the bottom of the screen, and the end of each view clears them`, async ({ page }) => {
      await start(page, size);
      for (const view of VIEWS) {
        await openView(page, view);
        const atBottom = async () => {
          expect((await boxOf(bar(page))).bottom, view).toBe(size.height);
          for (const link of await boxesOf(bar(page).getByRole('link'))) {
            expect(link.height).toBeGreaterThanOrEqual(44);
            expect(link.bottom).toBeLessThanOrEqual(size.height);
          }
        };
        await atBottom();
        await scrollToEnd(page);
        if (view === 'Sessions' || view === 'Transfers') expect(await page.evaluate(() => scrollY)).toBeGreaterThan(500);
        await atBottom();

        const lastLine = await lastLineOf(page);
        expect(lastLine, view).toBeGreaterThan(0);
        expect(lastLine, view).toBeLessThanOrEqual((await boxOf(bar(page))).top);
      }
    });
  }

  test('No element reached with the Tab key is left behind the Add links', async ({ page }) => {
    await start(page, SMALLEST);
    for (const view of VIEWS) {
      await openView(page, view);
      if (view === 'Figures') await choose(page, 'Custom');
      const reached = await tabThrough(page, view);
      expect(reached, view).toBeGreaterThan(view === 'Sessions' || view === 'Transfers' ? 40 : 3);
      expect(reached, view).toBeLessThan(100);
    }
  });
});

/** Checks that each can be scrolled to a place between the views' links and the Add links. */
async function expectScrollsClear(page: Page, all: Locator): Promise<void> {
  expect(await all.count()).toBeGreaterThan(0);
  for (const each of await all.all()) {
    await each.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = await boxOf(each);
    expect(box.top).toBeGreaterThanOrEqual((await boxOf(page.getByRole('navigation'))).bottom);
    expect(box.bottom).toBeLessThanOrEqual((await boxOf(bar(page))).top);
  }
}

test.describe('Nothing stays behind the Add links on the smallest phone', () => {
  // A short page: nothing below it helps it to scroll.
  test.use({ seed: {} });
  test.beforeEach(({ page }) => start(page, SMALLEST));

  test('of an open Custom form', async ({ page }) => {
    await choose(page, 'Custom');
    await expect(customForm(page)).toBeVisible();
    await expectScrollsClear(page, customForm(page).locator('input, button'));
  });

  test('of a save notice', async ({ page }) => {
    await fillLost(page);
    await button(page, 'Save').click();
    await expect(saved(page)).toBeVisible();
    await open(page, 'Transfers');
    await expectScrollsClear(page, saved(page));
    await expectScrollsClear(page, button(page, 'Dismiss'));
  });

  test('of the buttons of Unsaved Entries', async ({ page, app }) => {
    for (const result of ['150', '160', '170']) {
      await fillSession(page, '4.5', 'Lost', result);
      app.sheet.failNext('did-not-happen', 'write');
      await button(page, 'Save').click();
      await expect(main(page)).toContainText(`−$${result}`);
    }
    await open(page, 'Transfers');
    const buttons = page.locator('.notice').getByRole('button', { name: /^(Retry|Edit|Discard)$/ });
    await expect(buttons).toHaveCount(9);
    await expectScrollsClear(page, buttons);
  });
});

test('While a form to add or edit is open neither the Add links nor Refresh are shown, and they are back when it closes', async ({ page }) => {
  await start(page, SMALLEST);
  for (const openForm of [
    () => add(page, 'Session').click(),
    () => add(page, 'Transfer').click(),
    async () => {
      await openView(page, 'Sessions');
      await page.getByRole('link', { name: 'Edit the Session of Dec 12, 2026' }).click();
    },
  ]) {
    const headerHeight = (await boxOf(header(page))).height;
    await openForm();
    await expect(button(page, 'Save')).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    await expect(refresh(page)).toHaveCount(0);
    expect((await boxOf(header(page))).height).toBe(headerHeight); // the page doesn't jump
    await button(page, 'Cancel').click();
    await expect(bar(page)).toBeVisible();
    await expect(refresh(page)).toBeVisible();
  }
});

test('The page keeps clear of the phone’s gesture bar and of a camera cut-out at the sides', async ({ page }) => {
  await start(page);
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover');
  const chromium = await page.context().newCDPSession(page);
  const inset = (insets: { bottom?: number; left?: number; right?: number }) =>
    chromium.send('Emulation.setSafeAreaInsetsOverride', { insets });

  const usual = await boxOf(add(page, 'Session'));
  await inset({ bottom: 24 });
  await expect.poll(async () => (await boxOf(add(page, 'Session'))).bottom).toBe(usual.bottom - 24);
  expect((await boxOf(bar(page))).bottom).toBe(915);
  await scrollToEnd(page);
  const end = await boxOf(page.getByText('Show as a table'));
  expect(end.bottom).toBeLessThanOrEqual((await boxOf(bar(page))).top);

  for (const size of [{ width: 915, height: 412 }, { width: 800, height: 360 }]) {
    await page.setViewportSize(size);
    await inset({ left: 50, right: 50 });
    const parts = [page.getByRole('heading', { level: 1 }), refresh(page), viewLinks(page), periods(page), bar(page).getByRole('link'), page.locator('dl')];
    for (const part of parts) {
      await expect.poll(async () => Math.min(...(await boxesOf(part)).map(({ left }) => left))).toBeGreaterThanOrEqual(50);
      await expect.poll(async () => Math.max(...(await boxesOf(part)).map(({ right }) => right))).toBeLessThanOrEqual(size.width - 50);
    }
    expect(await sidewaysOverflow(page)).toBe(0);
  }
});

for (const [what, size] of [['a desktop', DESKTOP], ['a phone on its side', { width: 915, height: 412 }]] as const) {
  test(`On ${what} the Add links are at the top right of the content`, async ({ page }) => {
    await start(page, size);
    for (const view of VIEWS) {
      await openView(page, view);
      const content = await main(page).evaluate((el) => {
        const { paddingTop, paddingRight } = getComputedStyle(el);
        const { top, right } = el.getBoundingClientRect();
        return { top: top + parseFloat(paddingTop), right: right - parseFloat(paddingRight) };
      });
      const [session, transfer] = [await boxOf(add(page, 'Session')), await boxOf(add(page, 'Transfer'))];
      expect(session.top, view).toBe(content.top);
      expect(transfer.top, view).toBe(content.top);
      expect(Math.abs(transfer.right - content.right), view).toBeLessThanOrEqual(1);
      expect(session.right).toBeLessThan(transfer.left);
      expect(session.left).toBeGreaterThan(size.width / 2);
      const heading = await boxOf(main(page).getByRole('heading', { level: 2 }));
      expect(heading.top, view).toBeGreaterThanOrEqual(transfer.bottom);
    }
    await scrollToEnd(page);
    await openView(page, 'Sessions');
    const before = (await boxOf(add(page, 'Session'))).top;
    await scrollToEnd(page);
    expect((await boxOf(add(page, 'Session'))).top).toBeLessThan(before); // it scrolls with the page
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`In ${colorScheme} mode the periods, the Add links and the Refresh icon stand out from what is behind them`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await start(page);
    expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark');
    await expect(page.getByRole('button', { pressed: true })).toHaveCount(1);
    for (const text of [...(await periods(page).all()), add(page, 'Session'), add(page, 'Transfer')]) {
      expect(await contrast(text), (await text.textContent())!).toBeGreaterThanOrEqual(4.5);
    }
    await expect(refresh(page)).toBeEnabled();
    expect(await contrast(refresh(page).locator('svg'))).toBeGreaterThanOrEqual(3);
    expect(await refresh(page).locator('svg').evaluate((el) => getComputedStyle(el).stroke === getComputedStyle(el).color)).toBe(true);
  });
}

test('The first screen shows the figures and the whole Profit graph above the Add links', async ({ page }) => {
  await start(page);
  const top = (await boxOf(bar(page))).top;
  for (const label of ['Profit', 'Hourly Rate', 'BB/hour at $3 BB', 'Hours', 'Bankroll']) {
    expect((await boxOf(figure(page, label))).bottom, label).toBeLessThanOrEqual(top);
  }
  const graph = await boxOf(page.getByRole('img', { name: 'Profit by date' }));
  expect(graph.height).toBeGreaterThan(200);
  expect(graph.bottom).toBeLessThanOrEqual(top);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

for (const size of [PHONES[2]!, DESKTOP]) {
  test(`At ${size.width} px Add Session is filled and Add Transfer outlined`, async ({ page }) => {
    await start(page, size);
    const look = (of: Locator) =>
      of.evaluate((el) => {
        const { backgroundColor, borderTopStyle, borderTopWidth, borderTopColor } = getComputedStyle(el);
        return { backgroundColor, borderTopStyle, borderTopWidth: parseFloat(borderTopWidth), borderTopColor };
      });
    expect((await look(add(page, 'Session'))).backgroundColor).toBe('rgb(20, 83, 45)');
    const outlined = await look(add(page, 'Transfer'));
    expect(outlined.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(outlined).toMatchObject({ borderTopStyle: 'solid' });
    expect(outlined.borderTopWidth).toBeGreaterThanOrEqual(1);
    expect(outlined.borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
  });
}

test('Larger text cuts nothing off', async ({ page }) => {
  await start(page, PHONES[1]);
  await page.addStyleTag({ content: ':root { font-size: 20px }' });
  await expect(header(page).getByText('Made-up data')).toBeVisible();
  for (const view of VIEWS) {
    await openView(page, view);
    await expectWhole(page, header(page).locator('h1, .made-up'), { oneLine: true });
    await expectWhole(page, header(page).locator('h1, .made-up, button'), { oneLine: false });
    await expectWhole(page, viewLinks(page), { oneLine: true });
    await expectWhole(page, bar(page).getByRole('link'), { oneLine: true });
    if ((await periods(page).count()) > 0) await expectWhole(page, periods(page), { oneLine: true });
    expect(await sidewaysOverflow(page), view).toBe(0);
  }
});

/** Larger text as the phone's own setting makes it, which leaves rem as it is, and as a larger default font does. */
const LARGER = [115, 130, 150, 200].flatMap((percent) => [
  { how: `text scaled to ${percent}%`, content: `:root { text-size-adjust: ${percent}% }` },
  { how: `a default font of ${percent}%`, content: `:root { font-size: ${percent}% }` },
]);

test.describe('With larger text', () => {
  test.use({ seed: LONG });

  for (const { width, height } of PHONES) {
    test(`At ${width} px Refresh stays on the title’s line, whole, and the Add links hide nothing for good`, async ({ page }) => {
      test.setTimeout(60_000);
      await start(page, { width, height });
      const usual = (await boxOf(viewLinks(page).first())).height;
      for (const { how, content } of LARGER) {
        await page.reload();
        await page.addStyleTag({ content });
        await expect(header(page).getByText('Made-up data')).toBeVisible();
        await expect.poll(async () => (await boxOf(viewLinks(page).first())).height, how).toBeGreaterThan(usual);

        await expectWhole(page, header(page).locator('h1, .made-up, button'), { oneLine: false });
        const [title, icon] = [await boxOf(page.getByRole('heading', { level: 1 })), await boxOf(refresh(page))];
        expect(Math.abs((title.top + title.bottom - icon.top - icon.bottom) / 2), how).toBeLessThanOrEqual(1);
        expect(width - icon.right, how).toBeLessThanOrEqual(16);
        expect(Math.min(icon.width, icon.height), how).toBeGreaterThanOrEqual(44);

        await expectWhole(page, bar(page).getByRole('link'), { oneLine: false });
        for (const view of VIEWS) {
          await openView(page, view);
          // Again until it holds: opening a view may still be scrolling to its top.
          const hidden = async () => {
            await scrollToEnd(page);
            return (await lastLineOf(page)) - (await boxOf(bar(page))).top;
          };
          await expect.poll(hidden, `${view}, ${how}`).toBeLessThanOrEqual(0);
        }
        await openView(page, 'Transfers');
        expect(await tabThrough(page, `Transfers, ${how}`)).toBeGreaterThan(40);
      }
    });
  }
});

test('The word that figures are being checked is on screen above the Add links on every view', async ({ page, app }) => {
  await page.clock.install({ time: LATE_EVENING });
  await start(page);
  const held = app.holdAnswers('/api/results');
  await refresh(page).click();
  await expect.poll(() => held.length).toBe(1);
  await page.clock.runFor(3_500);
  for (const view of VIEWS) {
    await openView(page, view);
    const word = page.getByText('Checking your sheet for changes.');
    await expect(word).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBe(0);
    const box = await boxOf(word);
    expect(box.top, view).toBeGreaterThanOrEqual((await boxOf(page.getByRole('navigation'))).bottom);
    expect(box.bottom, view).toBeLessThanOrEqual((await boxOf(bar(page))).top);
  }
  held[0]!.release();
});
