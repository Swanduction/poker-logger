// The Google sheet on the real Google: `pnpm test:google` runs this against the player's
// test copy, and puts the copy back after every test. Everything written is invented, with
// dates in 1999. The copy's own values are real: tests here compare them inside, and
// report cell addresses and column names only.
import { chromium } from '@playwright/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ResultsAnswer } from '../../src/server/answers.ts';
import { newMarker, TABS } from '../../src/sheet/index.ts';
import { cell } from '../google-cell.ts';
import { LOGIN, serve } from '../harness.ts';
import { runMain } from '../main-process.ts';
import { describeSheetContract } from '../sheet-contract.ts';
import { SHOWN } from './reporter.ts';
import { createServiceAccount } from '../../src/server/service-account.ts';
import { createGoogleSheet } from '../../src/sheet/google.ts';
import { changes, EXTRA_TAB, openTestCopy, readTestSettings, SafeError, TEST_ENV_FILE, type Snapshot, type TestCopy } from './test-copy.ts';

const settings = readTestSettings(TEST_ENV_FILE);
let copy: TestCopy;
let before: Snapshot;
/** The last row of each tab, before any test. */
let last: { sessions: number; transfers: number };

beforeAll(async () => {
  copy = await openTestCopy({ settings, log: (line) => console.log(SHOWN + line) });
  before = await copy.snapshot();
  const { sessions, transfers } = await copy.sheet.read();
  last = { sessions: sessions.at(-1)!.row, transfers: transfers.at(-1)!.row };
});
afterAll(() => copy?.close());
beforeEach(() => copy.ready());
afterEach(() => copy.cleanUp());

const COLUMNS = [...'ABCDEFGHI'];
const cellsOf = (tab: keyof typeof TABS, row: number, columns: string[]) => columns.map((c) => `${TABS[tab]}!${c}${row}`);
const changed = async () => changes(before, await copy.snapshot());
/** What was typed where, leaving out formats and the layout of the tab. */
const contents = (all: string[]) => all.filter((c) => c.includes('!') && !c.endsWith('(format)'));
/** Moves a formula down a row, as Google Sheets does: `$` keeps a reference where it is. */
const downOne = (formula: string) => formula.replace(/(?<![$\w])(\$?[A-Z])(\d+)\b/g, (_, column, row) => `${column}${Number(row) + 1}`);

const session = { date: '1999-01-05', hours: 4.5, resultCents: -12345 };
const transfer = { date: '1999-01-05', amountCents: -30050 };

// Its clean-up is the afterEach above, as for every test here.
describeSheetContract('The contract', async () => ({ ...copy, cleanUp: async () => {} }));

describe('An added Session', () => {
  it('extends the table by its row, with the formulas of the row above, calculated', async () => {
    const outcome = await copy.sheet.addSession(session);

    const row = last.sessions + 1;
    expect(outcome).toEqual({ kind: 'added', added: { row, ...session } });
    const table = (await copy.snapshot()).tabs.find((t) => t.title === TABS.sessions)!.tables[0]!;
    const tableBefore = before.tabs.find((t) => t.title === TABS.sessions)!.tables[0]!;
    expect(table.range).toEqual({ ...tableBefore.range, endRowIndex: row });

    const [above, added] = await copy.rows('sessions', row - 1, row);
    const formulas = [3, 4, 5, 6, 7, 8];
    const text = (cell: Record<string, unknown> | undefined) => String(cell?.formulaValue);
    const wrong = (bad: (i: number) => boolean) => formulas.filter(bad).map((i) => COLUMNS[i]);
    expect(wrong((i) => !text(above!.entered[i]).startsWith('='))).toEqual([]);
    expect(wrong((i) => text(added!.entered[i]) !== downOne(text(above!.entered[i])))).toEqual([]);

    const value = (cells: typeof above, i: number) => Number(cells!.effective[i]?.numberValue);
    const right: Record<string, boolean> = {
      'D, win rate': Math.abs(value(added, 3) - -123.45 / 4.5) < 1e-6,
      'E, EWMA': Number.isFinite(value(added, 4)),
      'F, running Profit': Math.abs(value(added, 5) - (value(above, 5) - 123.45)) < 1e-6,
      'G, cumulative hours': Math.abs(value(added, 6) - (value(above, 6) + 4.5)) < 1e-6,
      'H, last 1,000 hours': Number.isFinite(value(added, 7)),
      'I, winning percentage': value(added, 8) > 0 && value(added, 8) < 1,
    };
    expect(Object.keys(right).filter((column) => !right[column])).toEqual([]);
  });

  it('fills a row left free inside the table, moving nothing', async () => {
    const [kept, free] = await copy.putRows('sessions', [['1999-01-04', 1, 1], [null, null, null]]);
    const put = await copy.snapshot();

    expect(await copy.sheet.addSession(session)).toEqual({ kind: 'added', added: { row: free, ...session } });

    const all = changes(put, await copy.snapshot());
    expect(contents(all)).toEqual(cellsOf('sessions', free!, ['A', 'B', 'C']));
    expect(all.filter((c) => !c.includes('!'))).toEqual([]);
    const [above, added] = await copy.rows('sessions', kept!, free!);
    expect([3, 4, 5, 6, 7, 8].filter((i) => added!.effective[i]?.numberValue === undefined).map((i) => COLUMNS[i])).toEqual([]);
    expect(added!.entered[5]?.formulaValue).toBe(downOne(String(above!.entered[5]?.formulaValue)));
  });

  it('looks like the row above: a date, and money', async () => {
    await copy.sheet.addSession(session);

    const [above, added] = await copy.rows('sessions', last.sessions, last.sessions + 1);
    expect(COLUMNS.filter((_, i) => JSON.stringify(above!.numberFormats[i]) !== JSON.stringify(added!.numberFormats[i]))).toEqual([]);
    expect(added!.shown.slice(0, 3)).toEqual(['1/5/1999', '4.5', '-$123.45']);
  });
});

describe('Nothing else changes', () => {
  /** What an append may change besides cells: it puts a row in the tab, under charts that reach below it. */
  const stretched = ['grid', 'tables', 'charts'].map((part) => `${TABS.sessions}: ${part}`);
  const layout = (all: string[]) => all.filter((c) => !c.includes('!'));

  it('when a Session is added', async () => {
    await copy.sheet.addSession(session);

    const all = await changed();
    expect(contents(all)).toEqual(cellsOf('sessions', last.sessions + 1, COLUMNS));
    expect(layout(all).filter((part) => !stretched.includes(part))).toEqual([]);
    const columns = (s: Snapshot) => s.tabs.map((t) => (t.grid as { columnCount?: number }).columnCount);
    expect(columns(await copy.snapshot())).toEqual(columns(before));
  });

  it('when a Transfer is added: not the "Online" block beside it', async () => {
    expect(await copy.sheet.addTransfer(transfer)).toMatchObject({ kind: 'added', added: { row: last.transfers + 1 } });

    // The formats are the row above's.
    expect((await changed()).filter((c) => !c.endsWith('(format)'))).toEqual(cellsOf('transfers', last.transfers + 1, ['A', 'B']));
    const [above, added] = await copy.rows('transfers', last.transfers, last.transfers + 1);
    expect(added!.numberFormats.slice(0, 2)).toEqual(above!.numberFormats.slice(0, 2));
    expect(added!.shown.slice(0, 2)).toEqual(['1/5/1999', '-$300.50']);
  });

  it('when a Session is edited: not its formulas', async () => {
    const [row] = await copy.putRows('sessions', [['1999-01-05', 4.5, -123.45]]);
    const put = await copy.snapshot();

    expect(await copy.sheet.editSession(row!, session, { date: '1999-01-06', hours: 5, resultCents: 100 })).toMatchObject({ kind: 'edited' });

    expect(changes(put, await copy.snapshot())).toEqual(cellsOf('sessions', row!, ['A', 'B', 'C']));
  });

  it('when only the date of a Transfer is edited: not the formula in its amount', async () => {
    const [row] = await copy.putRows('transfers', [['1999-01-05', '=100-50']]);
    const put = await copy.snapshot();
    const was = { date: '1999-01-05', amountCents: 5000 };

    expect(await copy.sheet.editTransfer(row!, was, { ...was, date: '1999-01-06' })).toMatchObject({ kind: 'edited' });

    expect(changes(put, await copy.snapshot())).toEqual(cellsOf('transfers', row!, ['A']));
  });

  it('when a Transfer is edited', async () => {
    const [row] = await copy.putRows('transfers', [['1999-01-05', -300.5]]);
    const put = await copy.snapshot();

    expect(await copy.sheet.editTransfer(row!, transfer, { date: '1999-01-06', amountCents: 100 })).toMatchObject({ kind: 'edited' });

    expect(changes(put, await copy.snapshot())).toEqual(cellsOf('transfers', row!, ['A', 'B']));
  });

  it('when an edit is refused, or an add finds a matching row', async () => {
    const [row] = await copy.putRows('sessions', [['1999-01-05', 4.5, -123.45]]);
    const put = await copy.snapshot();

    expect(await copy.sheet.editSession(row!, { ...session, hours: 9 }, session)).toMatchObject({ kind: 'changed' });
    expect(await copy.sheet.addSession(session)).toMatchObject({ kind: 'matching' });

    expect(changes(put, await copy.snapshot())).toEqual([]);
  });
});

describe('A save that the browser sends twice, its first answer lost', () => {
  /** The app's sheet on the copy, with every write sent twice; only the repeat's answer is heard. */
  function sentTwice() {
    const statuses: number[] = [];
    const sheet = createGoogleSheet({
      sheetId: settings.sheetId,
      tokens: createServiceAccount({ keyFile: settings.keyFile, fetch: copy.guarded }),
      fetch: async (input, init) => {
        const first = await copy.guarded(input, init);
        if (init?.method !== 'POST') return first;
        const repeat = await copy.guarded(input, init);
        statuses.push(first.status, repeat.status);
        return repeat;
      },
    });
    return { sheet, statuses };
  }

  it('is told as added, with its row, and is there once: a Session', async () => {
    const { sheet, statuses } = sentTwice();

    const outcome = await sheet.addSession(session, { marker: newMarker() });

    expect(statuses).toEqual([200, 400]);
    expect(outcome).toEqual({ kind: 'added', added: { row: last.sessions + 1, ...session } });
    expect(contents(await changed())).toEqual(cellsOf('sessions', last.sessions + 1, COLUMNS));
  });

  it('is told as added, with its row, and is there once: a Transfer', async () => {
    const { sheet, statuses } = sentTwice();

    const outcome = await sheet.addTransfer(transfer, { marker: newMarker() });

    expect(statuses).toEqual([200, 400]);
    expect(outcome).toEqual({ kind: 'added', added: { row: last.transfers + 1, ...transfer } });
    expect(contents(await changed())).toEqual(cellsOf('transfers', last.transfers + 1, ['A', 'B']));
  });

  it('is told as edited: a Session and a Transfer', async () => {
    const [row] = await copy.putRows('sessions', [['1999-01-05', 4.5, -123.45]]);
    const [other] = await copy.putRows('transfers', [['1999-01-05', -300.5]]);
    const { sheet, statuses } = sentTwice();
    const [to, toOther] = [{ ...session, hours: 5 }, { ...transfer, amountCents: 100 }];

    expect(await sheet.editSession(row!, session, to, { marker: newMarker() })).toEqual({ kind: 'edited', edited: { row, ...to } });
    expect(await sheet.editTransfer(other!, transfer, toOther, { marker: newMarker() })).toEqual({ kind: 'edited', edited: { row: other, ...toOther } });

    expect(statuses).toEqual([200, 400, 200, 400]);
  });
});

it('A save that Google refuses for something else in it leaves no Marker', async () => {
  const marker = newMarker();
  const sheet = createGoogleSheet({
    sheetId: settings.sheetId,
    tokens: createServiceAccount({ keyFile: settings.keyFile, fetch: copy.guarded }),
    fetch: (input, init) => {
      if (init?.method !== 'POST') return copy.guarded(input, init);
      const { requests, ...rest } = JSON.parse(String(init.body));
      return copy.guarded(input, { ...init, body: JSON.stringify({ ...rest, requests: [...requests, { deleteSheet: { sheetId: 123_454_321 } }] }) });
    },
  });

  await expect(sheet.addTransfer(transfer, { marker })).rejects.toMatchObject({ failure: 'did-not-happen' });

  expect(await sheet.landed([marker])).toEqual([]);
  expect(await changed()).toEqual([]);
});

it('A sheet with no Marker still answers which sheet it is, and leaves the rest out', async () => {
  const parts: string[][] = [];
  const sheet = createGoogleSheet({
    sheetId: settings.sheetId,
    tokens: createServiceAccount({ keyFile: settings.keyFile, fetch: copy.guarded }),
    fetch: async (input, init) => {
      const res = await copy.guarded(input, init);
      parts.push(Object.keys((await res.clone().json()) as object));
      return res;
    },
  });
  expect(before.markers).toHaveLength(0);

  expect(await sheet.landed([newMarker()])).toEqual([]);

  expect(parts).toEqual([['spreadsheetId']]);
});

// The app's own code on an invented tab: on the way to Google and back, its fetch swaps
// the names the app knows for this tab's.
const TITLE = `${EXTRA_TAB} 1`;
const TABLE = 'PokerLoggerTestTable';

function sheetOn(tab: keyof typeof TABS) {
  const statuses: number[] = [];
  const sheet = createGoogleSheet({
    sheetId: settings.sheetId,
    tokens: createServiceAccount({ keyFile: settings.keyFile, fetch: copy.guarded }),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname !== 'sheets.googleapis.com') return copy.guarded(url, init);
      const ranges = url.searchParams.getAll('ranges');
      url.searchParams.delete('ranges');
      for (const range of ranges) url.searchParams.append('ranges', range.replace(TABS[tab], TITLE));
      const body = typeof init?.body === 'string' ? init.body.replaceAll(TABS[tab], TITLE) : init?.body;
      const res = await copy.guarded(url, { ...init, body });
      if (init?.method === 'POST') statuses.push(res.status);
      const text = (await res.text()).replaceAll(TITLE, TABS[tab]).replaceAll(TABLE, 'Sessions');
      return new Response(text, { status: res.status });
    },
  });
  return { sheet, statuses };
}

/** Adds a tab that is exactly as long as its rows. */
async function addFullTab(rows: (string | number)[][], columnCount: number, table: boolean) {
  const sheetId = 987_654_321;
  const values = rows.map((cells) => ({
    values: cells.map((c) => cell(c) ?? {}),
  }));
  const range = { sheetId, startRowIndex: 0, endRowIndex: rows.length, startColumnIndex: 0, endColumnIndex: 9 };
  await copy.write([
    { addSheet: { properties: { sheetId, title: TITLE, gridProperties: { rowCount: rows.length, columnCount } } } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: values, fields: 'userEnteredValue' } },
    ...(table ? [{ addTable: { table: { name: TABLE, range } } }] : []),
  ]);
}

const tabNow = async () => (await copy.snapshot()).tabs.find((t) => t.title === TITLE)!;

describe('A tab with no free row left', () => {
  it('gets one for a Session', async () => {
    const formulas = (row: number) => [`=C${row}/B${row}`, `=D${row}`, `=C${row}`, `=SUM($B$2:B${row})`, `=D${row}`, `=D${row}`];
    await addFullTab(
      [['Date', 'Duration (hrs)', 'Amount', ...'defghi'].map((c) => (c.length > 1 ? c : `Head ${c}`)), [36163, 4, 200, ...formulas(2)], [36164, 5, 100, ...formulas(3)]],
      11,
      true,
    );
    const { sheet, statuses } = sheetOn('sessions');

    const outcome = await sheet.addSession(session).catch((err: Error) => err.message);

    const { grid, cells, tables } = await tabNow();
    expect({ outcome, statuses, rows: grid.rowCount, end: tables[0]!.range.endRowIndex, F4: cells.F4?.userEnteredValue }).toEqual({
      outcome: { kind: 'added', added: { row: 4, ...session } },
      statuses: [200],
      rows: 4,
      end: 4,
      F4: { formulaValue: '=C4' },
    });
  });

  it('gets one for a Transfer', async () => {
    await addFullTab([['Date', 'Amount'], [36163, 200]], 6, false);
    const { sheet, statuses } = sheetOn('transfers');

    const outcome = await sheet.addTransfer(transfer).catch((err: Error) => err.message);

    const { grid, cells } = await tabNow();
    expect({ outcome, statuses, rows: grid.rowCount, B3: cells.B3?.userEnteredValue }).toEqual({
      outcome: { kind: 'added', added: { row: 3, ...transfer } },
      statuses: [200],
      rows: 3,
      B3: { numberValue: -300.5 },
    });
  });
});

describe('A tab of Transfers', () => {
  it('with only its header gets a first one that looks like a date and money', async () => {
    await addFullTab([['Date', 'Amount']], 6, false);

    expect(await sheetOn('transfers').sheet.addTransfer(transfer).catch((err: Error) => err.message)).toEqual({ kind: 'added', added: { row: 2, ...transfer } });

    const { cells } = await tabNow();
    expect([cells.A2, cells.B2].map((c) => (c?.userEnteredFormat as { numberFormat?: { type?: string } } | undefined)?.numberFormat?.type)).toEqual(['DATE', 'CURRENCY']);
  });

  it('that is not there is named, by what Google says of it', async () => {
    const { sheet, statuses } = sheetOn('transfers');
    const message = await sheet.addTransfer(transfer).then(() => 'added', (err: Error) => err.message);
    expect({ message, statuses }).toEqual({ message: 'The sheet has no tab named "Withdrawals/Deposits". Give the tab that name again.', statuses: [] });
  });
});

describe("The app's figures", () => {
  it("are the sheet's own, to the cent or the precision shown", async () => {
    const server = await serve(copy.sheet);
    const { sessions, unreadableRows, stats } = await server.getJson<ResultsAnswer>('/api/results');
    const [summary, rows] = [await copy.summary(), await copy.rows('sessions', 2, last.sessions)];

    const wrong: string[] = [];
    /** `most` is how far apart they may be: half of the last digit the app shows. */
    const compare = (what: string, app: number | null, cell: Record<string, unknown> | undefined, unit: number, most: number) => {
      const own = cell?.numberValue;
      if (app === null || typeof own !== 'number' || !(Math.abs(app - own * unit) <= most + 1e-6)) wrong.push(what);
    };
    const HALF_CENT = 0.5;
    compare('Profit', stats.profitCents, summary['Net Profit'], 100, HALF_CENT);
    compare('Bankroll', stats.bankrollCents, summary['Current Balance'], 100, HALF_CENT);
    compare('hours', stats.hours, summary['Total Hours'], 1, 0);
    compare('Hourly Rate', stats.hourlyRateCents, summary['Hourly Rate'], 100, HALF_CENT);
    compare('BB/hour', stats.bbPerHour, summary['BB/Hour'], 1, 0);
    // Counted down to its row, so the last row's covers every Session, whatever their order.
    compare('winning percentage', stats.winningPercentage, rows.at(-1)?.effective[8], 100, 0.05);

    // The sheet runs down its rows and the app through the dates: the same while no later row is earlier.
    const byRow = sessions.toSorted((a, b) => a.row - b.row);
    const outOfOrder = byRow.findIndex(({ date }, i) => byRow.slice(i + 1).some((later) => later.date < date));
    const leading = outOfOrder < 0 ? byRow : byRow.slice(0, outOfOrder);
    const points = new Map(stats.points.map((p) => [p.row, p]));
    for (const { row } of leading) {
      const { effective } = rows[row - 2]!;
      compare(`EWMA in row ${row}`, points.get(row)!.ewmaCents, effective[4], 100, HALF_CENT);
      compare(`running Profit in row ${row}`, points.get(row)!.runningProfitCents, effective[5], 100, HALF_CENT);
    }
    // The sheet's covers the last 1,000 hours by row, so it is the app's only with every row in date order.
    const rate = stats.lastThousandHoursRateCents;
    const covered = outOfOrder >= 0 ? 'not compared: the rows are not in date order' : rate === null ? 'not compared: no more than 1,000 hours are played' : 'compared too';
    if (covered === 'compared too') compare('Last-1,000-Hours Rate', rate, rows.at(-1)?.effective[7], 100, HALF_CENT);
    console.log(`${SHOWN}the Last-1,000-Hours Rate was ${covered}`);
    const stopped = outOfOrder < 0 ? 'the last row' : `row ${leading.at(-1)?.row ?? 1}, since row ${byRow[outOfOrder]!.row} is dated after a row below it`;
    console.log(`${SHOWN}compared 6 totals, and EWMA and running Profit in ${leading.length} of ${byRow.length} rows, up to ${stopped}; ${unreadableRows.length} rows are unreadable`);
    if (leading.length === 0) throw new SafeError('no row could be compared');
    if (wrong.length > 0) throw new SafeError(`the app and the sheet differ in: ${wrong.join(', ')}`);
  });
});

describe('The app on the copy', () => {
  it('lists its Sessions, and does not say "Made-up data"', async () => {
    const url = await runMain({
      POKER_LOGGER_PORT: '0',
      POKER_LOGGER_LOGIN: LOGIN,
      POKER_LOGGER_SHEET: 'google',
      POKER_LOGGER_SHEET_ID: settings.sheetId,
      POKER_LOGGER_GOOGLE_KEY_FILE: settings.keyFile,
    }).url;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN } });
      await page.goto(`${url}/#sessions`);
      const rows = page.locator('session-list tbody tr');
      await rows.first().waitFor();
      const shown = await rows.count();
      console.log(`${SHOWN}the page lists ${shown} Sessions`);
      expect(shown).toBe((await copy.sheet.read()).sessions.length);
      expect(await page.getByText('Made-up data').count()).toBe(0);
    } finally {
      await browser.close();
    }
  });
});
