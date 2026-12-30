// src/sheet/google.ts against a stand-in for Google's server: the contract every
// ResultsSheet meets, what it asks Google for, and what each failure turns into. How the
// real Google behaves is proved by `pnpm test:google`.
import { setTimeout as realTime } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGoogleSheet } from '../src/sheet/google.ts';
import type { TokenSource } from '../src/sheet/google-api.ts';
import { SheetError, type ResultsSheet } from '../src/sheet/index.ts';
import { cell } from './google-cell.ts';
import {
  ACCOUNT,
  createStandIn,
  entered,
  madeUpKeyFile,
  SHEET_ID,
  signInOn,
  type StandIn,
  type StandInCall,
  type StandInFailure,
} from './google-stand-in.ts';
import { serve } from './harness.ts';
import { openTestCopy } from './google/test-copy.ts';
import { describeSheetContract } from './sheet-contract.ts';
import { tempDir } from './temp-dir.ts';

const session = { date: '2025-01-05', hours: 4.5, resultCents: -12345 };
const transfer = { date: '2025-01-05', amountCents: -30050 };
const TYPED_FORMULAS = ['=C4/B4', '=E3*$K$17+D4', '=F3+C4', '=SUM($B$2:B4)', '=SUM($C$2:C4)/G4', '=COUNT($C$2:C4)'];

function open(standIn: StandIn = createStandIn(), keyFile = madeUpKeyFile()): ResultsSheet {
  return createGoogleSheet({ sheetId: SHEET_ID, tokens: signInOn(standIn, keyFile), fetch: standIn.fetch });
}

const sent = (standIn: StandIn, call: StandInCall) => standIn.sent.filter((s) => s.call === call);

/** The SheetError a call ends in. */
async function failure(call: Promise<unknown>): Promise<SheetError> {
  const err = await call.then(
    () => expect.fail('it should have failed'),
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SheetError);
  return err as SheetError;
}

describeSheetContract('The Google sheet, on the stand-in', async () => {
  const standIn = createStandIn([['2025-01-03', 4, 200], ['2025-01-04', 'x', 5]]);
  const settings = { sheetId: SHEET_ID, keyFile: madeUpKeyFile() };
  const copy = await openTestCopy({ settings, stateDir: tempDir(), fetch: standIn.fetch });
  return { ...copy, cleanUp: () => copy.close() };
});

describe('Reading for display', () => {
  it('asks in one request for the typed columns and the summary block, and nothing else', async () => {
    const standIn = createStandIn();

    await open(standIn).read();

    const reads = sent(standIn, 'read');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.url.searchParams.getAll('ranges')).toEqual([
      "'Sessions + Summary'!A:C",
      "'Sessions + Summary'!J:K",
      "'Withdrawals/Deposits'!A:B",
    ]);
  });

  it('uses only the smoothing rate from the summary block, wherever its label is', async () => {
    const standIn = createStandIn();
    const sheet = open(standIn);
    const before = await sheet.read();
    expect(before.smoothingRate).toBe(0.00277);

    const { cells } = standIn.tabs[0]!;
    cells[10]![10] = cell(987654);
    cells[15]![10] = cell('broken');
    [cells[19], cells[16]] = [cells[16]!, []];

    expect(await sheet.read()).toEqual(before);
  });

  it('names a row whose cells hold a true, a formula error or a number no date reaches', async () => {
    const standIn = createStandIn([
      ['2025-01-03', 4, 200],
      ['2025-01-04', 4, 200],
      [1e12, 4, 200],
    ]);
    standIn.tabs[0]!.cells[1]![1] = cell(true);
    standIn.tabs[0]!.cells[2]![2] = { effectiveValue: { errorValue: { type: 'REF' } } } as never;

    const contents = await open(standIn).read();

    expect(contents.sessions).toEqual([]);
    expect(contents.unreadableRows.map((u) => [u.row, u.reason])).toEqual([
      [2, 'hours is not a number'],
      [3, 'Result is not a number'],
      [4, 'date is not a date'],
    ]);
  });
});

describe('Dates', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('survive exactly when the server is in %s', async (zone) => {
    vi.stubEnv('TZ', zone);
    expect(new Date(2025, 0, 1).getTimezoneOffset()).toBe(zone === 'Pacific/Kiritimati' ? -840 : 660);
    const standIn = createStandIn();
    const sheet = open(standIn);
    // The serial numbers Google's own DATEVALUE gives for them.
    const serials = { '2024-02-29': 45351, '2025-01-01': 45658, '2026-12-31': 46387 };

    for (const date of Object.keys(serials)) await sheet.addSession({ ...session, date });

    expect([3, 4, 5].map((row) => entered(standIn, 0, row)[0])).toEqual(Object.values(serials));
    expect((await sheet.read()).sessions.slice(1).map((s) => s.date)).toEqual(Object.keys(serials));
  });
});

describe('Adding', () => {
  const twoSessions = () => createStandIn([['2025-01-03', 4, 200], ['2025-01-04', 5, 100]]);

  it('sends the typed values, the formulas and the formats of a Session in one write', async () => {
    const standIn = twoSessions();

    await open(standIn).addSession(session, { marker: 41 });

    const writes = sent(standIn, 'write');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]!.body).requests.map((r: object) => Object.keys(r)[0])).toEqual([
      'appendCells',
      'copyPaste',
      'copyPaste',
      'createDeveloperMetadata',
    ]);
    expect(entered(standIn, 0, 4)).toEqual([45662, 4.5, -123.45, ...TYPED_FORMULAS]);
    expect(standIn.tabs[0]!.table!.range.endRowIndex).toBe(4);
  });

  it('writes to the Sessions tab whatever its ID is, never to the tab with ID 0', async () => {
    const standIn = twoSessions();
    [standIn.tabs[0]!.sheetId, standIn.tabs[1]!.sheetId] = [7, 0];
    const other = structuredClone(standIn.tabs[1]);

    expect(await open(standIn).addSession(session)).toMatchObject({ kind: 'added', added: { row: 4 } });

    expect(entered(standIn, 0, 4).slice(0, 3)).toEqual([45662, 4.5, -123.45]);
    expect(standIn.tabs[1]).toEqual(other);
  });

  it('fills a row left free at the end of the table, even one that kept its formulas', async () => {
    const standIn = createStandIn([['2025-01-03', 4, 200], ['2025-01-04', 5, 100], [null, null, null], [null, null, null]]);

    expect(await open(standIn).addSession(session)).toEqual({ kind: 'added', added: { row: 4, ...session } });

    expect(entered(standIn, 0, 4)).toEqual([45662, 4.5, -123.45, ...TYPED_FORMULAS]);
    expect(entered(standIn, 0, 5).slice(0, 3)).toEqual([null, null, null]);
    expect(standIn.tabs[0]!.table!.range.endRowIndex).toBe(5);
  });

  it('copies the formulas from the nearest row that has them all', async () => {
    const standIn = createStandIn([['2025-01-03', 4, 200], ['2025-01-04', 5, 100], ['2025-01-05', 6, 50]]);
    standIn.tabs[0]!.cells[3]![5] = undefined;

    await open(standIn).addSession(session);

    expect(entered(standIn, 0, 5).slice(3, 6)).toEqual(['=C5/B5', '=E4*$K$17+D5', '=F4+C5']);
  });

  it.each([
    ['no row has formulas to copy', (s: StandIn) => s.tabs[0]!.cells.splice(1), 'formula'],
    ['the last row is below the table', (s: StandIn) => (s.tabs[0]!.table!.range.endRowIndex = 2), 'Row 3'],
  ])('refuses a Session when %s', async (_what, spoil, says) => {
    const standIn = twoSessions();
    spoil(standIn);

    const err = await failure(open(standIn).addSession(session));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain(says);
    expect(sent(standIn, 'write')).toEqual([]);
  });

  it('says to check the sheet when somebody else added a row in the meantime, and leaves their row', async () => {
    const standIn = twoSessions();
    standIn.beforeWrite(() => {
      standIn.tabs[0]!.cells[3] = ['2025-02-02', 1, 1].map(cell);
      standIn.tabs[0]!.table!.range.endRowIndex = 4;
    });

    const err = await failure(open(standIn).addSession(session));

    expect(err.failure).toBe('outcome-unknown');
    expect(err.message).toContain('Check the last rows');
    expect(entered(standIn, 0, 4).slice(0, 3)).toEqual([45690, 1, 1]);
  });

  it('puts a Transfer in A and B only, below the last one and beside the "Online" block', async () => {
    const standIn = createStandIn();

    expect(await open(standIn).addTransfer(transfer)).toMatchObject({ kind: 'added', added: { row: 3 } });

    expect(entered(standIn, 2, 3)).toEqual([45662, -300.5, null, null, 'Site 3', 300]);
  });

  it('gives the first Transfer of all the format of a date and of money, having no row to copy them from', async () => {
    const standIn = createStandIn(undefined, []);

    expect(await open(standIn).addTransfer(transfer)).toEqual({ kind: 'added', added: { row: 2, ...transfer } });

    expect(standIn.tabs[2]!.cells[1]!.slice(0, 2)).toEqual([
      { userEnteredValue: { numberValue: 45662 }, userEnteredFormat: { numberFormat: { type: 'DATE' } } },
      { userEnteredValue: { numberValue: -300.5 }, userEnteredFormat: { numberFormat: { type: 'CURRENCY' } } },
    ]);
  });

  it('adds a row to the tab when the Transfers fill it', async () => {
    const standIn = createStandIn();
    standIn.tabs[2]!.rowCount = 2;

    expect(await open(standIn).addTransfer(transfer)).toMatchObject({ kind: 'added' });

    expect(standIn.tabs[2]!.rowCount).toBe(3);
  });
});

describe('When a column was put in on the left', () => {
  /** What Google does to a tab, its table included. */
  function insertColumnA(standIn: StandIn): void {
    for (const tab of standIn.tabs) {
      tab.cells = tab.cells.map((cells) => [undefined, ...(cells ?? [])]);
      if (tab.table) {
        tab.table.range.startColumnIndex! += 1;
        tab.table.range.endColumnIndex! += 1;
      }
    }
  }

  it.each([
    ['a Session', (s: ResultsSheet) => s.addSession(session), 'Sessions + Summary'],
    ['a Transfer', (s: ResultsSheet) => s.addTransfer(transfer), 'Withdrawals/Deposits'],
  ])('adding %s is refused, saying which columns belong where', async (_what, add, tab) => {
    const standIn = createStandIn();
    insertColumnA(standIn);

    const err = await failure(add(open(standIn)));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain(tab);
    expect(err.message).toContain('column A');
    expect(sent(standIn, 'write')).toEqual([]);
  });

  it('an edit is refused', async () => {
    const standIn = createStandIn();
    insertColumnA(standIn);
    const sheet = open(standIn);

    const was = { date: '2025-01-03', hours: 4, resultCents: 20000 };
    const session2 = await failure(sheet.editSession(2, was, session));
    const transfer2 = await failure(sheet.editTransfer(2, { date: '2025-01-01', amountCents: 100000 }, transfer));

    expect([session2.failure, transfer2.failure]).toEqual(['did-not-happen', 'did-not-happen']);
    expect(session2.message).toContain('"Sessions + Summary" must have "Date" in column A');
    expect(transfer2.message).toContain('"Withdrawals/Deposits" must have "Date" in column A');

    expect(sent(standIn, 'write')).toEqual([]);
  });

  it.each([['Amount', 'Date'], ['Date', 'Notes']])('a Transfer is refused under the headers %s and %s', async (a, b) => {
    const standIn = createStandIn();
    standIn.tabs[2]!.cells[0]!.splice(0, 2, cell(a), cell(b));

    expect((await failure(open(standIn).addTransfer(transfer))).message).toContain('"Date"');

    expect(sent(standIn, 'write')).toEqual([]);
  });
});

describe('When the hours and Result columns were swapped', () => {
  /** The player drags column C to the left of B: the values and the headers move together. */
  function swapColumns({ tabs: [main] }: StandIn): void {
    for (const cells of main!.cells) if (cells) [cells[1], cells[2]] = [cells[2], cells[1]];
  }
  const FIX = '"Duration (hrs)" in column B and "Amount" in column C';

  it('no figures are read, saying what to fix, whichever of the tabs it is in', async () => {
    const swapped = createStandIn([['2025-01-05', 4.5, 100]]); // hours and Result both read as numbers
    swapColumns(swapped);
    const err = await failure(open(swapped).read());
    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain('"Sessions + Summary"');
    expect(err.message).toContain(FIX);
    expect(sent(swapped, 'read')).toHaveLength(1);

    const transfers = createStandIn();
    transfers.tabs[2]!.cells[0]!.splice(0, 2, cell('Amount'), cell('Date'));
    expect((await failure(open(transfers).read())).message).toContain('"Withdrawals/Deposits" must have "Date" in column A');
  });

  it.each([
    ['', {}],
    [', "Save anyway" included', { addAnyway: true }],
  ])('adding a Session is refused, saying what to fix%s', async (_what, options) => {
    const standIn = createStandIn([['2025-01-05', -123.45, 4.5]]); // swapped, it reads as a match
    swapColumns(standIn);

    const err = await failure(open(standIn).addSession(session, options));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain('"Sessions + Summary"');
    expect(err.message).toContain(FIX);
    expect(sent(standIn, 'write')).toEqual([]);
  });

  it('an edit is refused even where the row reads the same either way', async () => {
    const standIn = createStandIn([['2025-01-03', 4, 4]]);
    swapColumns(standIn);

    const was = { date: '2025-01-03', hours: 4, resultCents: 400 };
    const err = await failure(open(standIn).editSession(2, was, { ...was, hours: 5 }));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain(FIX);
    expect(sent(standIn, 'write')).toEqual([]);
  });
});

describe('An edit of a row loaded before the columns were swapped', () => {
  // As the page loaded them; the player swaps the columns before the edit is sent.
  it.each([
    [
      'Session', 0, 1, 2, '"Duration (hrs)" in column B and "Amount" in column C',
      (s: ResultsSheet) => s.editSession(2, { date: '2025-01-03', hours: 4, resultCents: 20000 }, session),
    ],
    [
      'Transfer', 2, 0, 1, '"Date" in column A and "Amount" in column B',
      (s: ResultsSheet) => s.editTransfer(2, { date: '2025-01-01', amountCents: 100000 }, transfer),
    ],
  ])('says what to fix rather than that the row has changed, after one read and no write: a %s', async (_what, tab, a, b, fix, edit) => {
    const standIn = createStandIn([['2025-01-03', 4, 200]], [['2025-01-01', 1000]]);
    for (const cells of standIn.tabs[tab]!.cells) if (cells) [cells[a], cells[b]] = [cells[b], cells[a]];

    const err = await failure(edit(open(standIn)));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain(fix);
    expect(sent(standIn, 'read')).toHaveLength(1);
    expect(sent(standIn, 'write')).toEqual([]);
  });
});

it('An edit of a Transfer is refused when its columns have lost their headers', async () => {
  const standIn = createStandIn();
  standIn.tabs[2]!.cells[0]!.splice(0, 2, cell('Amount'), cell('Date'));

  const was = { date: '2025-01-01', amountCents: 100000 };
  expect((await failure(open(standIn).editTransfer(2, was, { ...was, amountCents: 5 }))).message).toContain('"Date"');

  expect(sent(standIn, 'write')).toEqual([]);
});

describe('Editing', () => {
  it('writes only the typed cells', async () => {
    const standIn = createStandIn([['2025-01-03', 4, 200], ['2025-01-05', 4.5, -123.45]]);
    const formulas = entered(standIn, 0, 3).slice(3);

    await open(standIn).editSession(3, session, { ...session, hours: 5 }, { marker: 41 });

    expect(entered(standIn, 0, 3)).toEqual([45662, 5, -123.45, ...formulas]);
    const { requests } = JSON.parse(sent(standIn, 'write')[0]!.body);
    expect(requests.map((r: object) => Object.keys(r)[0])).toEqual(['updateCells', 'createDeveloperMetadata']);
    expect(requests[0].updateCells.fields).toBe('userEnteredValue'); // the formats stay
  });

  it('leaves a formula in a field the player did not change, and replaces it in one they did', async () => {
    const standIn = createStandIn([['2025-01-03', 4, 200]], [['2025-01-01', '=3-2'], ['2025-01-02', '=3-2']]);
    const sheet = open(standIn);
    const was = { date: '2025-01-01', amountCents: 100 };

    const moved = { ...was, date: '2025-02-01' };
    expect(await sheet.editTransfer(2, was, moved)).toEqual({ kind: 'edited', edited: { row: 2, ...moved } });
    await sheet.editTransfer(3, { ...was, date: '2025-01-02' }, { date: '2025-01-02', amountCents: 500 });

    expect(entered(standIn, 2, 2).slice(0, 2)).toEqual([45689, '=3-2']);
    expect(entered(standIn, 2, 3).slice(0, 2)).toEqual([45659, 5]);
  });

  it('sends no write when nothing differs', async () => {
    const standIn = createStandIn([['2025-01-05', 4.5, -123.45]]);

    expect(await open(standIn).editSession(2, session, session)).toEqual({ kind: 'edited', edited: { row: 2, ...session } });

    expect(sent(standIn, 'write')).toEqual([]);
  });
});

describe('Failures', () => {
  afterEach(() => vi.useRealTimers());

  const calls: Record<string, (sheet: ResultsSheet) => Promise<unknown>> = {
    read: (sheet) => sheet.read(),
    addSession: (sheet) => sheet.addSession(session),
    addTransfer: (sheet) => sheet.addTransfer(transfer),
    editSession: (sheet) => sheet.editSession(2, { date: '2025-01-03', hours: 4, resultCents: 20000 }, session),
    editTransfer: (sheet) => sheet.editTransfer(2, { date: '2025-01-01', amountCents: 100000 }, transfer),
    landed: (sheet) => sheet.landed([41]),
  };
  const writing = Object.keys(calls).filter((c) => c !== 'read' && c !== 'landed');

  /** Lets a call end on a clock the test controls; gives the error and the time it took. */
  async function onTheClock(standIn: StandIn, start: () => Promise<unknown>): Promise<{ err: SheetError; took: number }> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const began = Date.now();
    let took: number | undefined;
    const err = failure(start()).finally(() => (took = Date.now() - began));
    // The key is read from the disk in real time, so the clock stands still until then.
    while (standIn.sent.length === 0) await realTime(1);
    for (let second = 0; second < 40 && took === undefined; second++) {
      await vi.advanceTimersByTimeAsync(1000);
      await realTime(1); // a second sign-in reads the key again
    }
    return { err: await err, took: took! };
  }

  const never: StandInFailure[] = ['silent', 'deaf'];

  describe.each(Object.keys(calls))('%s', (name) => {
    it.each<[StandInFailure, tries: number]>([
      [401, 2],
      [403, 1],
      [429, 1],
      [503, 2],
      ['lost', 2],
      ['lost-midway', 2],
    ])('did not happen when its reading ends in %s', async (how, tries) => {
      const standIn = createStandIn();
      for (let i = 0; i < 3; i++) standIn.failNext('read', how);

      const err = await failure(calls[name]!(open(standIn)));

      expect(err.failure).toBe('did-not-happen');
      expect(sent(standIn, 'read')).toHaveLength(tries);
      expect(sent(standIn, 'write')).toEqual([]);
    });

    it.each([
      ...never.map((how) => ['read', how] as const),
      ...never.map((how) => ['sign-in', how] as const),
    ])('settles within 16 seconds, as not having happened, when the %s is %s', async (call, how) => {
      const standIn = createStandIn();
      for (let i = 0; i < 9; i++) standIn.failNext(call, how);
      const sheet = open(standIn);

      const { err, took } = await onTheClock(standIn, () => calls[name]!(sheet));

      expect(err.failure).toBe('did-not-happen');
      expect(took).toBeLessThanOrEqual(16_000);
      expect(sent(standIn, 'write')).toEqual([]);
    });

    it.each<StandInFailure>([401, 503, 'lost', 'lost-midway', { slow: 7000 }])('goes on when one read ends in %o', async (how) => {
      const standIn = createStandIn();
      standIn.failNext('read', how);
      const slow = typeof how === 'object';
      if (slow) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const done = calls[name]!(open(standIn));
      if (slow) {
        await vi.waitFor(() => expect(sent(standIn, 'read')).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(7000);
      }

      await done;

      expect(sent(standIn, 'read')).toHaveLength(slow ? 1 : 2);
    });
  });

  describe.each(writing)('%s', (name) => {
    it.each<[StandInFailure, SheetError['failure']]>([
      [400, 'did-not-happen'],
      [401, 'did-not-happen'],
      [403, 'did-not-happen'],
      [429, 'did-not-happen'],
      [500, 'outcome-unknown'],
      [503, 'outcome-unknown'],
      ['lost', 'outcome-unknown'],
      ['lost-midway', 'outcome-unknown'],
    ])('sends its write once; when that ends in %s: %s', async (how, expected) => {
      const standIn = createStandIn();
      standIn.failNext('write', how);

      const err = await failure(calls[name]!(open(standIn)));

      expect(err.failure).toBe(expected);
      expect(sent(standIn, 'write')).toHaveLength(1);
    });

    it.each(never)('settles 15 seconds after its write, outcome unknown, when that is %s', async (how) => {
      const standIn = createStandIn();
      standIn.failNext('write', how);
      const sheet = open(standIn);

      const { err, took } = await onTheClock(standIn, () => calls[name]!(sheet));

      expect(err.failure).toBe('outcome-unknown');
      expect(took).toBeGreaterThanOrEqual(15_000);
      expect(took).toBeLessThanOrEqual(16_000);
      expect(sent(standIn, 'write')).toHaveLength(1);
    });
  });

  it('sends no write once a sign-in and reads, each under 8 seconds, pass 16 together', async () => {
    const standIn = createStandIn();
    // 7 s to sign in, a read that says to sign in afresh, 7 s for that, then a slow read.
    standIn.failNext('sign-in', { slow: 7000 });
    standIn.failNext('read', 401);
    standIn.failNext('sign-in', { slow: 7000 });
    standIn.failNext('read', { slow: 7500 });
    const sheet = open(standIn);

    const { err, took } = await onTheClock(standIn, () => sheet.addSession(session));

    expect(err.failure).toBe('did-not-happen');
    expect(took).toBe(16_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(standIn.sent.map((s) => s.call)).toEqual(['sign-in', 'read', 'sign-in', 'read']);
  });

  it.each<StandInCall>(['read', 'sign-in'])('cuts a %s off at 8 seconds and tries it once more', async (call) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const standIn = createStandIn();
    standIn.failNext(call, 'silent');
    const reading = open(standIn).read();
    while (sent(standIn, call).length === 0) await realTime(1);

    await vi.advanceTimersByTimeAsync(7_999);
    await realTime(5);
    expect(sent(standIn, call)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect((await reading).sessions).toHaveLength(1);
    expect(sent(standIn, call)).toHaveLength(2);
  });

  it.each<StandInFailure>([503, 'lost'])('sends a sign-in that keeps ending in %s twice, and no read', async (how) => {
    const standIn = createStandIn();
    for (let i = 0; i < 9; i++) standIn.failNext('sign-in', how);

    expect((await failure(open(standIn).read())).failure).toBe('did-not-happen');

    expect(standIn.sent.map((s) => s.call)).toEqual(['sign-in', 'sign-in']);
  });

  it('signs in once for several calls, and afresh when Google withdraws the sign-in', async () => {
    const standIn = createStandIn();
    const sheet = open(standIn);
    await sheet.read();
    await sheet.addTransfer(transfer);
    expect(sent(standIn, 'sign-in')).toHaveLength(1);

    standIn.failNext('read', 401);
    await sheet.read();

    expect(sent(standIn, 'sign-in')).toHaveLength(2);
  });
});

describe('A write that Google refuses', () => {
  afterEach(() => vi.useRealTimers());

  const was = { date: '2025-01-03', hours: 4, resultCents: 20000 };
  const wasTransfer = { date: '2025-01-01', amountCents: 100000 };
  /** Each write with a Marker, and what it is told when it is done. */
  const writes = {
    addSession: { call: (s: ResultsSheet) => s.addSession(session, { marker: 41 }), done: { kind: 'added', added: { row: 3, ...session } } },
    addTransfer: { call: (s: ResultsSheet) => s.addTransfer(transfer, { marker: 41 }), done: { kind: 'added', added: { row: 3, ...transfer } } },
    editSession: { call: (s: ResultsSheet) => s.editSession(2, was, session, { marker: 41 }), done: { kind: 'edited', edited: { row: 2, ...session } } },
    editTransfer: { call: (s: ResultsSheet) => s.editTransfer(2, wasTransfer, transfer, { marker: 41 }), done: { kind: 'edited', edited: { row: 2, ...transfer } } },
  };
  /** What is typed in the two tabs' first rows. */
  const typed = (standIn: StandIn) => [2, 3, 4].flatMap((row) => [entered(standIn, 0, row, 3), entered(standIn, 2, row, 2)]);

  describe.each(Object.entries(writes))('%s', (_name, { call, done }) => {
    it('because its Marker is in use is told as done: it had landed, and its answer was lost', async () => {
      const [once, standIn] = [createStandIn(), createStandIn()];
      await call(open(once));
      standIn.failNext('write', { repeated: 'as Google does' });

      expect(await call(open(standIn))).toEqual(done);

      expect(typed(standIn)).toEqual(typed(once));
      expect(standIn.metadata.map((m) => m.metadataId)).toEqual([41]);
    });

    it.each([400, 401, 403, 429])('with %s is told as done when its Marker is there', async (status) => {
      const standIn = createStandIn();
      standIn.failNext('write', { repeated: status });

      expect(await call(open(standIn))).toEqual(done);

      expect(sent(standIn, 'write')).toHaveLength(1);
    });

    it.each([400, 401, 403, 429])('with %s did not happen when its Marker is missing', async (status) => {
      const standIn = createStandIn();
      const before = typed(standIn);
      standIn.failNext('write', status);

      expect(await failure(call(open(standIn)))).toMatchObject({ failure: 'did-not-happen', mayLand: null });

      expect(standIn.sent.map((s) => s.call).slice(-1)).toEqual(['read']);
      expect(typed(standIn)).toEqual(before);
      expect(standIn.metadata).toEqual([]);
    });

    it.each([400, 401, 403, 429])('with %s may still land when nobody can say whether its Marker is there', async (status) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const standIn = createStandIn();
      standIn.failNext('write', { repeated: status });
      standIn.onceWriteIsSent(() => standIn.failNext('read', 403));

      const err = await failure(call(open(standIn)));

      expect(err.failure).toBe('outcome-unknown');
      await waitsUntil(err, 200_000);
    });
  });

  /** What an answer to the question looks like when it says nothing about this sheet's Markers. */
  const senseless: [string, unknown][] = [
    ['{}', {}],
    ['a list', []],
    ['a number', 7],
    ['another spreadsheet', { spreadsheetId: 'another', developerMetadata: [] }],
    ['IDs as text', { spreadsheetId: SHEET_ID, developerMetadata: [{ metadataId: '41' }] }],
    ['metadata without an ID', { spreadsheetId: SHEET_ID, developerMetadata: [{}] }],
    ['metadata that is no list', { spreadsheetId: SHEET_ID, developerMetadata: {} }],
    ['metadata that is null', { spreadsheetId: SHEET_ID, developerMetadata: null }],
    ['a null in the list', { spreadsheetId: SHEET_ID, developerMetadata: [null] }],
  ];

  it.each(senseless)('may still land when the answer about its Marker is %s', async (_what, says) => {
    const standIn = createStandIn();
    standIn.failNext('write', { repeated: 400 });
    standIn.onceWriteIsSent(() => standIn.failNext('read', { says }));

    const err = await failure(writes.addSession.call(open(standIn)));

    expect(err.failure).toBe('outcome-unknown');
    expect(err.mayLand).not.toBeNull();
  });

  it.each(senseless)('the question by itself fails as a SheetError when the answer is %s', async (_what, says) => {
    const standIn = createStandIn();
    standIn.failNext('read', { says });

    expect((await failure(open(standIn).landed([41]))).failure).toBe('did-not-happen');
  });

  describe.each([400, 401, 403, 404, 429])('with %s', (status) => {
    it.each<[string, (s: StandIn) => void]>([
      ['is refused with 403', (s) => s.failNext('read', 403)],
      ['is refused with 429', (s) => s.failNext('read', 429)],
      ['gets 401 twice', (s) => [401, 401].forEach((how) => s.failNext('read', how))],
      ['gets 503 twice', (s) => [503, 503].forEach((how) => s.failNext('read', how))],
      ['is lost twice', (s) => (['lost', 'lost'] as const).forEach((how) => s.failNext('read', how))],
      ['gets no sense', (s) => s.failNext('read', { says: {} })],
      ['finds no new token', (s) => (s.failNext('read', 401), s.failNext('sign-in', 400))],
    ])('never says to try again, or that nothing was saved, when the question after it %s', async (_what, spoil) => {
      const standIn = createStandIn();
      standIn.failNext('write', { repeated: status });
      standIn.onceWriteIsSent(() => spoil(standIn));

      const err = await failure(writes.addSession.call(open(standIn)));

      expect(err.failure).toBe('outcome-unknown');
      expect(err.message).toBe(`Google Sheets answered with an error (${status}), and whether this was saved could not be checked.`);
    });
  });

  /** Checks that the wait for `err`'s write ends `ms` from now, and no sooner. */
  async function waitsUntil(err: SheetError, ms: number): Promise<void> {
    let over = false;
    void err.mayLand!.over.then(() => (over = true));
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(over).toBe(true);
  }

  it('with 401 may still land when there is no new token', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const standIn = createStandIn();
    standIn.failNext('write', { repeated: 401 });
    standIn.onceWriteIsSent(() => standIn.failNext('sign-in', 400));

    const err = await failure(writes.addSession.call(open(standIn)));

    expect(err.failure).toBe('outcome-unknown');
    await waitsUntil(err, 200_000);
  });

  it.each<StandInFailure>(['silent', 'deaf'])('after 14 seconds is answered 1 second later when the question after it is %s, and may still land', async (how) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const standIn = createStandIn();
    standIn.failNext('write', { slow: 14_000, status: 400 });
    standIn.onceWriteIsSent(() => {
      for (let i = 0; i < 3; i++) standIn.failNext('read', how);
    });
    let settled = false;
    const ending = failure(writes.addSession.call(open(standIn))).finally(() => (settled = true));
    while (sent(standIn, 'write').length === 0) await realTime(1);

    await vi.advanceTimersByTimeAsync(14_000);
    expect(sent(standIn, 'read')).toHaveLength(2); // its own, and the question
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = await ending;
    expect(err.failure).toBe('outcome-unknown');
    await waitsUntil(err, 185_000);
    expect(sent(standIn, 'read')).toHaveLength(2);
  });

  it('only after its 15 seconds asks nothing, and is over at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const standIn = createStandIn();
    standIn.failNext('write', { slow: 20_000, status: 400 });
    const ending = failure(writes.addSession.call(open(standIn)));
    while (sent(standIn, 'write').length === 0) await realTime(1);
    await vi.advanceTimersByTimeAsync(15_000);

    await waitsUntil(await ending, 5_000);

    expect(sent(standIn, 'read')).toHaveLength(1);
  });
});

describe('The source of tokens', () => {
  /** Gives these tokens in turn, and then rejects; notes those refused. */
  function giving(...tokens: string[]): TokenSource & { asked: number; refusals: string[] } {
    const source = {
      asked: 0,
      refusals: [] as string[],
      token: async () => tokens[source.asked++] ?? Promise.reject(new Error('Sign in to Google again.')),
      refused: (token: string) => void source.refusals.push(token),
    };
    return source;
  }
  const openWith = (standIn: StandIn, tokens: TokenSource) => createGoogleSheet({ sheetId: SHEET_ID, tokens, fetch: standIn.fetch });

  it.each<[string, (s: ResultsSheet) => Promise<unknown>]>([
    ['read', (s) => s.read()],
    ['add', (s) => s.addSession(session, { marker: 41 })],
    ['question', (s) => s.landed([41])],
  ])('that rejects ends a %s as not having happened, in its own words, with nothing sent', async (_what, call) => {
    const standIn = createStandIn();
    const tokens = giving();

    const err = await failure(call(openWith(standIn, tokens)));

    expect(err).toMatchObject({ failure: 'did-not-happen', message: 'Sign in to Google again.', mayLand: null });
    expect(tokens.asked).toBe(1);
    expect(standIn.sent).toEqual([]);
  });

  it('is told of a 401, and asked once more', async () => {
    const standIn = createStandIn();
    standIn.failNext('read', 401);
    const tokens = giving('first', 'second', 'third');

    await openWith(standIn, tokens).read();

    expect([tokens.asked, tokens.refusals]).toEqual([2, ['first']]);
  });

  it('is not asked a third time when that one is refused too', async () => {
    const standIn = createStandIn();
    for (let i = 0; i < 3; i++) standIn.failNext('read', 401);
    const tokens = giving('first', 'second', 'third');

    expect((await failure(openWith(standIn, tokens).landed([41]))).failure).toBe('did-not-happen');

    expect([tokens.asked, tokens.refusals]).toEqual([2, ['first', 'second']]);
  });

  it('that has no token after a 401 ends the call in its own words', async () => {
    const standIn = createStandIn();
    standIn.failNext('read', 401);

    expect(await failure(openWith(standIn, giving('first')).read())).toMatchObject({ failure: 'did-not-happen', message: 'Sign in to Google again.' });
  });
});

it('The old server leaves a Marker with every add and edit, each its own, and forgets none', async () => {
  const standIn = createStandIn();
  const server = await serve(open(standIn));
  const was = { date: '2025-01-01', amountCents: 100000 };
  const send = async (method: string, path: string, body: object) =>
    (await server.request(method, `/api${path}`, { body: { ...body, madeUp: false } })).json();

  expect(await send('POST', '/sessions', session)).toMatchObject({ kind: 'added' });
  expect(await send('POST', '/transfers', transfer)).toMatchObject({ kind: 'added' });
  expect(await send('PUT', '/transfers/2', { expected: was, to: { ...was, amountCents: 5 } })).toMatchObject({ kind: 'edited' });

  const ids = standIn.metadata.map((m) => m.metadataId);
  expect(new Set(ids).size).toBe(3);
  expect(ids.every((id) => Number.isInteger(id) && id >= 1 && id <= 2_147_483_647)).toBe(true);
});

describe('Behind the server', () => {
  it('takes an add, and an edit that leaves a formula alone; one that changes nothing, or is stale, writes nothing', async () => {
    const standIn = createStandIn(undefined, [['2025-01-01', '=3-2']]);
    const server = await serve(open(standIn));
    const send = async (method: string, path: string, body: object) =>
      (await server.request(method, `/api${path}`, { body: { ...body, madeUp: false } })).json();
    const was = { date: '2025-01-01', amountCents: 100 };
    const to = { ...was, date: '2025-02-01' };

    expect(await send('POST', '/sessions', session)).toEqual({ kind: 'added', added: { row: 3, ...session } });
    expect(await send('POST', '/sessions', session)).toMatchObject({ kind: 'matching', matches: [{ row: 3 }] });
    expect(await send('PUT', '/transfers/2', { expected: was, to })).toEqual({ kind: 'edited', edited: { row: 2, ...to } });
    expect(await send('PUT', '/transfers/2', { expected: to, to })).toMatchObject({ kind: 'edited' });
    expect(await send('PUT', '/transfers/2', { expected: was, to: { ...was, amountCents: 5 } })).toMatchObject({ kind: 'changed', now: to });
    expect(await send('PUT', '/transfers/2', { expected: {}, to: was })).toMatchObject({ kind: 'changed', now: to });

    expect(entered(standIn, 2, 2).slice(0, 2)).toEqual([45689, '=3-2']);
    expect(sent(standIn, 'write')).toHaveLength(2);
  });

  it.each([
    ['that does not say which sheet it is for', {}],
    ['made for made-up data', { madeUp: true }],
  ])('refuses an add or an edit %s, and writes nothing', async (_what, says) => {
    const standIn = createStandIn(undefined, [['2025-01-01', 1]]);
    const server = await serve(open(standIn));
    const was = { date: '2025-01-01', amountCents: 100 };
    const send = async (method: string, path: string, body: object) => {
      const res = await server.request(method, `/api${path}`, { body: { ...body, ...says } });
      return { status: res.status, body: await res.json() };
    };

    const refused = { status: 409, body: { kind: 'other-sheet', madeUp: false } };
    expect(await send('POST', '/sessions', session)).toMatchObject(refused);
    expect(await send('POST', '/sessions', { ...session, addAnyway: true })).toMatchObject(refused);
    expect(await send('PUT', '/transfers/2', { expected: was, to: { ...was, amountCents: 5 } })).toMatchObject(refused);
    expect(sent(standIn, 'write')).toEqual([]);
  });
});

describe('What to fix', () => {
  const fault = (what: string, act: (s: StandIn) => void, says: string, call = (s: ResultsSheet): Promise<unknown> => s.read()) =>
    [what, act, says, call] as const;

  it.each([
    fault('the sheet is not shared with the account', (s) => s.failNext('read', 403), "can't open the sheet any more. Pick it again"),
    fault('there is no such sheet', (s) => s.failNext('read', 404), "can't open the sheet any more: Google finds none that it may use. Pick it again"),
    fault('Google refuses the key', (s) => s.failNext('sign-in', 400), 'POKER_LOGGER_GOOGLE_KEY_FILE'),
    fault('the Sessions tab is missing', (s) => (s.tabs[0]!.title = 'Other'), 'no tab named "Sessions + Summary"'),
    fault('the Transfers tab is missing', (s) => (s.tabs[2]!.title = 'Other'), 'no tab named "Withdrawals/Deposits"'),
    fault('the table is missing', (s) => delete s.tabs[0]!.table, 'no table named "Sessions"', (s) => s.addSession(session)),
    fault('the label is missing', (s) => (s.tabs[0]!.cells[16]![9] = undefined), 'labelled "EWMA Smoothing Rate"'),
    fault('the rate is not a number', (s) => (s.tabs[0]!.cells[16]![10] = cell('low')), 'a number between 0 and 1'),
  ])('is said, with no secret, when %s', async (_what, spoil, says, call) => {
    const standIn = createStandIn();
    spoil(standIn);
    const keyFile = madeUpKeyFile();

    const err = await failure(call(open(standIn, keyFile)));

    expect(err.failure).toBe('did-not-happen');
    expect(err.message).toContain(says);
    expect(err.cause).toBeUndefined();
    for (const secret of [ACCOUNT, SHEET_ID, 'made-up-token', 'PRIVATE KEY']) expect(err.message).not.toContain(secret);
  });

  it('is said when the key file is missing, or is not a key', async () => {
    const missing = await failure(open(createStandIn(), '/nowhere/key.json').read());
    expect(missing.message).toContain("can't be read");
    expect(missing.message).toContain('POKER_LOGGER_GOOGLE_KEY_FILE');

    const wrong = await failure(open(createStandIn(), new URL('../package.json', import.meta.url).pathname).read());
    expect(wrong.message).toContain("isn't a service account's JSON key");
  });
});
