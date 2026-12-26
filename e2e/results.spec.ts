// Seeing results: the figures and graphs of a Period, the monthly table and the lists.
// The expected figures are the worked example of issue #7.
import type { Locator, Page } from '@playwright/test';
import { sidewaysOverflow } from './layout.ts';
import { expect, test } from './serve.ts';

/** Late in the evening of 26 December 2026 in Denver, when it is already the 27th in UTC. */
const LATE_EVENING = new Date('2026-12-27T05:30:00Z');

const SESSIONS = [
  ['2026-02-14', 8, -410],
  ['2025-01-03', 4, 200],
  ['2025-01-03', 3, -150],
  ['2025-02-10', 6.5, 325],
  ['2025-03-01', 5, 0],
] as const;

test.use({
  seed: {
    sessions: SESSIONS,
    transfers: [
      ['2025-01-01', 1000],
      ['2025-06-01', -300],
    ],
    smoothingRate: 0.00277,
  },
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(LATE_EVENING);
});

/** The value beside a figure's label. */
const figure = (page: Page, label: string): Locator =>
  page.locator('dl > div').filter({ has: page.locator('dt').getByText(label, { exact: true }) }).locator('dd');
const heading = (page: Page): Locator => page.getByRole('heading', { level: 2 });
const choose = (page: Page, period: string): Promise<void> =>
  page.getByRole('group', { name: 'Period' }).getByRole('button', { name: period }).click();
const open = (page: Page, view: string): Promise<void> =>
  page.getByRole('navigation').getByRole('link', { name: view }).click();
const graph = (page: Page, name: string): Locator => page.getByRole('img', { name });

async function chooseCustom(page: Page, from: string, to: string): Promise<void> {
  await choose(page, 'Custom');
  await page.getByLabel('From', { exact: true }).fill(from);
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByRole('button', { name: 'Apply' }).click();
}

/** The text of each cell of a table, by row, without its header. */
const cells = async (table: Locator): Promise<string[][]> => {
  await expect(table).toBeVisible();
  const rows = await table.locator('tbody tr').all();
  return Promise.all(rows.map((row) => row.getByRole('cell').allInnerTexts()));
};

/** Taps a graph at a share of its width, from 0 at its left edge to 1 at its right. */
async function tapAt(chart: Locator, share: number): Promise<void> {
  const { width, height } = (await chart.boundingBox())!;
  await chart.tap({ position: { x: Math.min(share * width, width - 1), y: height / 2 } });
}

test('The first screen shows the figures and the Profit graph, and the rest is one tap away', async ({ page }) => {
  await page.goto('/');

  await expect(heading(page)).toHaveText('All time');
  await expect(figure(page, 'Profit')).toHaveText('−$35');
  await expect(figure(page, 'Hourly Rate')).toHaveText('−$1.32');
  await expect(figure(page, 'BB/hour at $3 BB')).toHaveText('−0.5');
  await expect(figure(page, 'Hours')).toHaveText('26.5');
  await expect(figure(page, 'Bankroll')).toHaveText('$665');
  await expect(graph(page, 'Profit by date')).toBeVisible();
  await expect(graph(page, 'EWMA by date')).toBeHidden();
  await expect(figure(page, 'Winning Sessions')).toBeHidden();

  await open(page, 'Trends');
  await expect(figure(page, 'Winning Sessions')).toHaveText(/^\s*40%\s+2 of 5\s*$/);
  await expect(page.getByText('last 1,000 hours')).toBeHidden(); // 26.5 hours played
  await tapAt(graph(page, 'EWMA by date'), 1);
  await expect(page.getByRole('status')).toContainText('$46.35');
  await expect(page.getByRole('status')).toContainText('Feb 14, 2026');
});

test.describe('With more than 1,000 hours played', () => {
  test.use({
    seed: {
      sessions: [
        ['2025-01-01', 200, 1000],
        ['2025-02-01', 200, -400],
        ['2025-03-01', 200, 600],
        ['2025-04-01', 200, 0],
        ['2025-05-01', 200, 800],
        ['2025-06-01', 200, 200],
      ],
    },
  });

  test('The last-1,000-hours rate is one tap away', async ({ page }) => {
    await page.goto('/');
    await expect(figure(page, 'Profit')).toHaveText('$2,200');
    await expect(page.getByText('last 1,000 hours')).toBeHidden();
    await open(page, 'Trends');
    await expect(figure(page, 'Hourly Rate, last 1,000 hours')).toContainText('$1.20');
  });
});

test.describe('The dates of each Period, by the phone’s date', () => {
  const dates = (page: Page): Locator => page.locator('.dates');

  test('late in the evening of 2026-12-26 in Denver', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
      const { pathname, search } = new URL(request.url());
      if (pathname === '/api/results') asked.push(search);
    });
    await page.goto('/');
    await expect(heading(page)).toHaveText('All time');

    await choose(page, 'This year');
    await expect(heading(page)).toHaveText('This year');
    await expect(dates(page)).toHaveText('Jan 1, 2026 – Dec 26, 2026');
    await expect(figure(page, 'Profit')).toHaveText('−$410');
    await expect(figure(page, 'Bankroll')).toHaveText('$665');

    await choose(page, 'Last 12 months');
    await expect(dates(page)).toHaveText('Dec 27, 2025 – Dec 26, 2026');

    await choose(page, 'Last 90 days');
    await expect(dates(page)).toHaveText('Sep 28, 2026 – Dec 26, 2026');

    expect(asked).toEqual([
      '',
      '?from=2026-01-01&to=2026-12-26',
      '?from=2025-12-27&to=2026-12-26',
      '?from=2026-09-28&to=2026-12-26',
    ]);
  });

  test('on 2028-02-29, a date the year before lacks', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2028-02-29T19:00:00Z'));
    await page.goto('/');
    await choose(page, 'Last 12 months');
    await expect(dates(page)).toHaveText('Mar 1, 2027 – Feb 29, 2028');
  });
});

test('A custom Period shows its own figures, and cannot be applied when it ends before it starts', async ({ page, app }) => {
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('−$35');
  const loads = () => app.requests.filter(({ path }) => path === '/api/results').length;

  await choose(page, 'Custom');
  const apply = page.getByRole('button', { name: 'Apply' });
  await expect(apply).toBeDisabled();
  await page.getByLabel('From', { exact: true }).fill('2025-12-31');
  await page.getByLabel('To', { exact: true }).fill('2025-01-01');
  await expect(page.getByText('The end is before the start.')).toBeVisible();
  await expect(apply).toBeDisabled();
  await page.getByLabel('To', { exact: true }).press('Enter');
  await expect(heading(page)).toHaveText('All time');
  expect(loads()).toBe(1);

  await page.getByLabel('From', { exact: true }).fill('2025-01-01');
  await page.getByLabel('To', { exact: true }).fill('2025-12-31');
  await apply.click();
  await expect(heading(page)).toHaveText('Jan 1, 2025 – Dec 31, 2025');
  await expect(figure(page, 'Profit')).toHaveText('$375');
  await expect(figure(page, 'Hourly Rate')).toHaveText('$20.27');
  await expect(figure(page, 'BB/hour at $3 BB')).toHaveText('6.7');
  await expect(figure(page, 'Bankroll')).toHaveText('$665');
});

test.describe('Typing custom dates', () => {
  const from = (page: Page): Locator => page.getByLabel('From', { exact: true });
  const to = (page: Page): Locator => page.getByLabel('To', { exact: true });
  const apply = (page: Page): Locator => page.getByRole('button', { name: 'Apply' });

  /** Types from the field's first part, the month, at a person's pace: the page redraws between keys. */
  const type = async (page: Page, field: Locator, digits: string) => {
    await field.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type(digits, { delay: 100 });
  };

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await choose(page, 'Custom');
    await type(page, from(page), '01012025');
    await type(page, to(page), '12312025');
    await expect(to(page)).toHaveValue('2025-12-31');
    await expect(apply(page)).toBeEnabled();
  });

  test('Typing over a date ends at the typed date, though it passes through 31 November', async ({ page }) => {
    await type(page, to(page), '1130'); // the year stays as it was
    await expect(to(page)).toHaveValue('2025-11-30');
    await type(page, to(page), '12312025');
    await type(page, to(page), '11302025');
    await expect(to(page)).toHaveValue('2025-11-30');

    await apply(page).click();
    await expect(heading(page)).toHaveText('Jan 1, 2025 – Nov 30, 2025');
    await expect(figure(page, 'Profit')).toHaveText('$375');
  });

  test('A date that does not exist, or whose year is too long, cannot be applied', async ({ page, app }) => {
    await type(page, to(page), '1131');
    await expect(apply(page)).toBeDisabled();

    await type(page, to(page), '123120260');
    await expect(to(page)).toHaveValue('20260-12-31');
    await expect(apply(page)).toBeDisabled();
    await to(page).press('Enter');
    await expect(heading(page)).toHaveText('All time');
    expect(app.requests.filter(({ path }) => path === '/api/results')).toHaveLength(1);
  });
});

test('The Profit graph runs from zero at the start of the Period to its Profit, and reads out a tapped point', async ({ page }) => {
  await page.goto('/');
  await chooseCustom(page, '2024-12-15', '2025-12-31');
  await expect(figure(page, 'Profit')).toHaveText('$375');
  const chart = graph(page, 'Profit by date');

  // Where the line begins and ends, against the axes' own labels.
  const drawn = await chart.evaluate((svg) => {
    const line = svg.querySelector<SVGPathElement>('path.line')!;
    const at = (length: number) => {
      const { x, y } = line.getPointAtLength(length);
      return { x, y };
    };
    const label = (text: Element) => {
      const { x, y, width, height } = text.getBoundingClientRect();
      const box = svg.getBoundingClientRect();
      const left = x - box.x;
      return { text: text.textContent!, left, right: left + width, middle: y - box.y + height / 2, height };
    };
    return {
      start: at(0),
      end: at(line.getTotalLength()),
      money: [...svg.querySelectorAll('.money-tick')].map(label),
      dates: [...svg.querySelectorAll('.date-tick')].map(label),
      width: svg.getBoundingClientRect().width,
    };
  });

  expect(drawn.money.map((m) => m.text)).toEqual(['$0', '$100', '$200', '$300', '$400']);
  const [zero, , , three, four] = drawn.money;
  expect(Math.abs(drawn.start.y - zero!.middle)).toBeLessThan(3);
  expect(drawn.end.y).toBeGreaterThan(four!.middle); // $375: between $300 and $400
  expect(drawn.end.y).toBeLessThan(three!.middle);

  const dates = drawn.dates;
  expect(dates[0]!.text).toBe('Dec 15, 2024');
  expect(Math.abs(drawn.start.x - dates[0]!.left)).toBeLessThan(3);
  expect(dates.at(-1)!.text).toBe('Mar 1, 2025');
  // Readable: big enough, inside the graph and clear of each other.
  for (const label of [...dates, ...drawn.money]) {
    expect(label.height).toBeGreaterThanOrEqual(12);
    expect(label.left).toBeGreaterThanOrEqual(0);
    expect(label.right).toBeLessThanOrEqual(drawn.width + 1);
  }
  dates.slice(1).forEach((label, i) => expect(label.left).toBeGreaterThan(dates[i]!.right + 8));

  await tapAt(chart, 1);
  await expect(page.getByRole('status')).toHaveText(/\$375\s+Mar 1, 2025/);
  await tapAt(chart, 0);
  await expect(page.getByRole('status')).toContainText('Jan 3, 2025');

  // The same by keyboard, and every value in the table.
  await chart.press('ArrowRight');
  await chart.press('ArrowRight');
  await chart.press('ArrowRight');
  await expect(page.getByRole('status')).toHaveText(/\$375\s+Mar 1, 2025/);
  await page.getByText('Show as a table').click();
  expect(await cells(page.getByRole('table', { name: 'Profit by date' }))).toEqual([
    ['Jan 3, 2025', '$200'],
    ['Jan 3, 2025', '$50'],
    ['Feb 10, 2025', '$375'],
    ['Mar 1, 2025', '$375'],
  ]);
});

test('The dates under the graph stay clear of each other over a few days', async ({ page, app }) => {
  app.sheet.putRows('sessions', [['2026-07-01', 5, 100], ['2026-07-03', 5, 100]]);
  await page.goto('/');
  await chooseCustom(page, '2026-07-01', '2026-07-05');
  await expect(figure(page, 'Profit')).toHaveText('$200');
  const labels = await graph(page, 'Profit by date').locator('.date-tick').all();
  expect(await labels[0]!.textContent()).toBe('Jul 1, 2026');
  expect(await labels.at(-1)!.textContent()).toBe('Jul 3, 2026');
  const boxes = await Promise.all(labels.map(async (label) => (await label.boundingBox())!));
  boxes.slice(1).forEach((box, i) => expect(box.x).toBeGreaterThan(boxes[i]!.x + boxes[i]!.width + 8));
});

test('The monthly table shows each month that has Sessions, newest first', async ({ page }) => {
  await page.goto('/');
  await open(page, 'Months');
  const table = page.getByRole('table', { name: 'Months' });
  expect(await cells(table)).toEqual([
    ['Feb 2026', '−$410', '8', '−$51.25'],
    ['Mar 2025', '$0', '5', '$0.00'],
    ['Feb 2025', '$325', '6.5', '$50.00'],
    ['Jan 2025', '$50', '7', '$7.14'],
  ]);

  await choose(page, 'This year');
  await expect(heading(page)).toHaveText('This year');
  expect(await cells(table)).toEqual([['Feb 2026', '−$410', '8', '−$51.25']]);
});

/** What a Period without Sessions shows on each view that follows it. */
async function expectNoSessions(page: Page): Promise<void> {
  await expect(page.getByText('No Sessions in this period')).toBeVisible();
  await expect(figure(page, 'Bankroll')).toBeVisible();
  await expect(page.locator('dt')).toHaveText(['Bankroll']);
  await expect(page.getByRole('img')).toHaveCount(0);
  await open(page, 'Trends');
  await expect(page.getByText('No Sessions in this period')).toBeVisible();
  await expect(page.locator('dt')).toHaveCount(0);
  await expect(page.getByRole('img')).toHaveCount(0);
  await open(page, 'Months');
  await expect(page.getByText('No Sessions in this period')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
}

test('A Period with no Sessions says so and still shows the Bankroll', async ({ page }) => {
  await page.goto('/');
  await choose(page, 'Last 90 days');
  await expect(heading(page)).toHaveText('Last 90 days');
  await expect(figure(page, 'Bankroll')).toHaveText('$665');
  await expectNoSessions(page);
});

test.describe('With no Sessions in the sheet', () => {
  test.use({ seed: { transfers: [['2025-01-01', 1000]] } });

  test('All time says so and still shows the Bankroll', async ({ page }) => {
    await page.goto('/');
    await expect(figure(page, 'Bankroll')).toHaveText('$1,000');
    await expectNoSessions(page);
  });
});

test.describe('With a row that cannot be read', () => {
  test.use({ seed: { sessions: [['2025-01-03', 4, 200], ['2025-01-05', null, 90]], transfers: [['soon', 100]] } });

  test('The first screen names it by tab and row, and says the figures leave it out', async ({ page }) => {
    await page.goto('/');
    await expect(figure(page, 'Profit')).toHaveText('$200');
    const note = page.getByRole('region', { name: 'Rows that could not be read' });
    await expect(note).toContainText('The figures leave these rows of your sheet out');
    await expect(note.getByRole('listitem')).toHaveText([
      'Sessions + Summary, row 3: hours is missing',
      'Withdrawals/Deposits, row 2: date is not a date',
    ]);
  });
});

test('Sessions and Transfers are listed newest first, whatever the Period', async ({ page }) => {
  await page.goto('/');
  await choose(page, 'Last 90 days');
  await expect(page.getByText('No Sessions in this period')).toBeVisible();

  await open(page, 'Sessions');
  expect(await cells(page.getByRole('table', { name: 'Sessions' }))).toEqual([
    ['Feb 14, 2026', '8', '−$410'],
    ['Mar 1, 2025', '5', '$0'],
    ['Feb 10, 2025', '6.5', '$325'],
    ['Jan 3, 2025', '3', '−$150'],
    ['Jan 3, 2025', '4', '$200'],
  ]);
  await open(page, 'Transfers');
  expect(await cells(page.getByRole('table', { name: 'Transfers' }))).toEqual([
    ['Jun 1, 2025', '−$300'],
    ['Jan 1, 2025', '$1,000'],
  ]);

  await page.goBack();
  await expect(page.getByRole('table', { name: 'Sessions' })).toBeVisible();
});

test('The last Period chosen wins, though an earlier answer comes after it', async ({ page, app }) => {
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('−$35');

  const held = app.sheet.holdNext('read');
  await choose(page, 'This year');
  await held.reached;
  // Nothing on screen claims to be This year's while its answer is on the way.
  await expect(page.locator('dl')).toHaveCount(0);

  await chooseCustom(page, '2025-01-01', '2025-12-31');
  await expect(heading(page)).toHaveText('Jan 1, 2025 – Dec 31, 2025');
  await expect(figure(page, 'Profit')).toHaveText('$375');

  held.release();
  await page.evaluate(() => fetch('/api/results?to=2020-01-01').then((res) => res.text())); // the late answer is out by now
  await expect(heading(page)).toHaveText('Jan 1, 2025 – Dec 31, 2025');
  await expect(figure(page, 'Profit')).toHaveText('$375');
});

test('When refreshing the Period on screen fails, the page says so and keeps its figures', async ({ page, app }) => {
  await page.goto('/');
  await choose(page, 'This year');
  await expect(figure(page, 'Profit')).toHaveText('−$410');

  app.sheet.failNext('did-not-happen');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('alert')).toContainText('Your results could not be refreshed');
  await expect(heading(page)).toHaveText('This year');
  await expect(figure(page, 'Profit')).toHaveText('−$410');

  app.sheet.changeRow('sessions', 2, ['2026-02-14', 8, -400]);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(figure(page, 'Profit')).toHaveText('−$400');
  await expect(page.getByRole('alert')).toBeHidden();
});

test('When loading another Period fails, the page says which and shows no figures for it', async ({ page, app }) => {
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('−$35');

  app.sheet.failNext('did-not-happen');
  await choose(page, 'This year');
  await expect(page.getByRole('alert')).toContainText('This year could not be loaded.');
  await expect(page.locator('dl')).toHaveCount(0);
  await expect(page.getByRole('img')).toHaveCount(0);
  await expect(heading(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(figure(page, 'Profit')).toHaveText('−$410');
});

test('Nothing scrolls sideways on a phone, and a desktop puts the figures and graph side by side', async ({ page }) => {
  await page.goto('/');
  await choose(page, 'Custom'); // the form open too
  for (const view of ['Figures', 'Trends', 'Months', 'Sessions', 'Transfers']) {
    await open(page, view);
    await expect(heading(page)).toBeVisible();
    expect(await sidewaysOverflow(page), view).toBe(0);
  }

  await open(page, 'Figures');
  const boxes = async () => {
    const figures = (await page.locator('dl').boundingBox())!;
    const chart = (await graph(page, 'Profit by date').boundingBox())!;
    return { figures, chart };
  };
  const phone = await boxes();
  expect(phone.chart.y).toBeGreaterThanOrEqual(phone.figures.y + phone.figures.height);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(async () => {
    const { figures, chart } = await boxes();
    expect(chart.x).toBeGreaterThanOrEqual(figures.x + figures.width);
    expect(chart.y).toBeLessThan(figures.y + figures.height);
    expect(chart.width).toBeGreaterThan(phone.chart.width);
  }).toPass({ timeout: 5000 });
  expect(await sidewaysOverflow(page)).toBe(0);
});

test('The check for sideways scrolling sees an element that is too wide', async ({ page }) => {
  await page.goto('/');
  await expect(figure(page, 'Profit')).toBeVisible();
  expect(await sidewaysOverflow(page)).toBe(0);
  await page.evaluate(() => {
    const wide = document.createElement('div');
    wide.style.cssText = 'width: 900px; height: 1px';
    document.querySelector('main')!.append(wide);
  });
  expect(await sidewaysOverflow(page)).toBeGreaterThan(400);
});
