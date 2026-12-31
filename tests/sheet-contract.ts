// What every ResultsSheet does, as one set of tests that each implementation runs:
// tests/fake-sheet.test.ts against the fake, tests/google-sheet.test.ts against the Google
// sheet on a stand-in, and `pnpm test:google` against the test copy, so they can't drift apart.
//
// A sheet here may already hold rows, so every assertion is about the rows a test put or
// added. Their dates are in 1999, long before any row a sheet would hold.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newMarker, TABS, type InRow, type ResultsSheet, type Tab } from '../src/sheet/index.ts';
import type { RawRow } from '../src/sheet/rows.ts';

/** What the contract needs beyond ResultsSheet: a hand in the sheet itself. */
export interface SheetDriver {
  sheet: ResultsSheet;
  /** Writes raw rows straight after the tab's last row, as the player would; gives their row numbers. */
  putRows(tab: Tab, rows: RawRow[]): Promise<number[]>;
  /** Overwrites a row's typed cells behind the app's back. */
  changeRow(tab: Tab, row: number, cells: RawRow): Promise<void>;
  /** Has the last add or edit `sheet` wrote arrive once more, as when a browser repeats a request by itself. */
  repeatLastWrite(): Promise<void>;
  /** Takes a row out of the tab. */
  deleteRow(tab: Tab, row: number): Promise<void>;
  /** Swaps a row with the one above it. */
  moveRowUp(tab: Tab, row: number): Promise<void>;
  /** Removes every row the test put or added, and undoes its changes. */
  cleanUp(): Promise<void>;
}

/** Runs the contract. `openDriver` is called before each test, and `cleanUp` after it. */
export function describeSheetContract(name: string, openDriver: () => Promise<SheetDriver>): void {
  describe(name, () => {
    let driver: SheetDriver;
    let sheet: ResultsSheet;

    beforeEach(async () => {
      driver = await openDriver();
      sheet = driver.sheet;
    });
    afterEach(() => driver.cleanUp());

    const sessionsIn = async (rows: number[]) =>
      (await sheet.read()).sessions.filter((s) => rows.includes(s.row));
    const transfersIn = async (rows: number[]) =>
      (await sheet.read()).transfers.filter((t) => rows.includes(t.row));
    const lastRow = (rows: InRow<object>[]) => Math.max(1, ...rows.map((r) => r.row));

    describe('Reading', () => {
      it('gives each Session with its row number, in sheet order, money in cents', async () => {
        const rows = await driver.putRows('sessions', [
          ['1999-03-02', 4.5, 120.25],
          ['1999-01-15', 8, -410],
          ['1999-01-15', 3, 0],
        ]);

        expect(await sessionsIn(rows)).toEqual([
          { row: rows[0], date: '1999-03-02', hours: 4.5, resultCents: 12025 },
          { row: rows[1], date: '1999-01-15', hours: 8, resultCents: -41000 },
          { row: rows[2], date: '1999-01-15', hours: 3, resultCents: 0 },
        ]);
      });

      it('gives each Transfer with its row number, money out as negative', async () => {
        const rows = await driver.putRows('transfers', [
          ['1999-01-01', 1000],
          ['1999-02-01', -300.5],
        ]);

        expect(await transfersIn(rows)).toEqual([
          { row: rows[0], date: '1999-01-01', amountCents: 100000 },
          { row: rows[1], date: '1999-02-01', amountCents: -30050 },
        ]);
      });

      it('gives the smoothing rate, above 0 and below 1', async () => {
        const { smoothingRate } = await sheet.read();
        expect(smoothingRate).toBeGreaterThan(0);
        expect(smoothingRate).toBeLessThan(1);
      });

      it.each<[problem: string, tab: Tab, cells: RawRow, field: RegExp]>([
        ['no date', 'sessions', [null, 5, 100], /date/i],
        ['text for a date', 'sessions', ['soon', 5, 100], /date/i],
        ['no hours', 'sessions', ['1999-01-02', null, 100], /hours/i],
        ['text for hours', 'sessions', ['1999-01-02', 'five', 100], /hours/i],
        ['zero hours', 'sessions', ['1999-01-02', 0, 100], /hours/i],
        ['negative hours', 'sessions', ['1999-01-02', -2, 100], /hours/i],
        ['no Result', 'sessions', ['1999-01-02', 5, null], /result/i],
        ['text for a Result', 'sessions', ['1999-01-02', 5, 'won'], /result/i],
        ['no date', 'transfers', [null, 100], /date/i],
        ['no amount', 'transfers', ['1999-01-02', null], /amount/i],
        ['text for an amount', 'transfers', ['1999-01-02', 'lots'], /amount/i],
      ])('reports a row with %s (%s) as unreadable, and leaves it out', async (_problem, tab, cells, field) => {
        const [row] = await driver.putRows(tab, [cells]);

        const contents = await sheet.read();

        expect(contents.unreadableRows.filter((u) => u.tab === TABS[tab] && u.row === row)).toEqual([
          { tab: TABS[tab], row, reason: expect.stringMatching(field) },
        ]);
        expect(contents[tab].filter((r) => r.row === row)).toEqual([]);
      });

      it.each<[Tab, RawRow, RawRow]>([
        ['sessions', ['1999-01-02', 5, 100], [null, null, null]],
        ['transfers', ['1999-01-02', 100], [null, null]],
      ])('skips a fully blank row in %s without a report', async (tab, cells, blank) => {
        const rows = await driver.putRows(tab, [cells, blank, cells]);

        const contents = await sheet.read();

        expect(contents[tab].map((r) => r.row).filter((r) => rows.includes(r))).toEqual([rows[0], rows[2]]);
        expect(contents.unreadableRows.filter((u) => u.tab === TABS[tab] && rows.includes(u.row))).toEqual([]);
      });

      it('sees a row changed by hand since the last read', async () => {
        const [row] = await driver.putRows('sessions', [['1999-01-02', 5, 100]]);
        await sheet.read();

        await driver.changeRow('sessions', row!, ['1999-01-03', 6, 250]);

        expect(await sessionsIn([row!])).toEqual([
          { row, date: '1999-01-03', hours: 6, resultCents: 25000 },
        ]);
      });
    });

    describe('Adding', () => {
      it('puts a Session straight after the last one, whatever its date', async () => {
        const session = { date: '1999-01-05', hours: 4.5, resultCents: -12345 };
        const [last] = await driver.putRows('sessions', [['1999-06-01', 5, 100]]);

        const outcome = await sheet.addSession(session);

        const row = last! + 1;
        expect(outcome).toEqual({ kind: 'added', added: { row, ...session } });
        expect(await sessionsIn([last!, row])).toEqual([
          { row: last, date: '1999-06-01', hours: 5, resultCents: 10000 },
          { row, ...session },
        ]);
      });

      it('puts a Transfer straight after the last one', async () => {
        const transfer = { date: '1999-01-05', amountCents: -30050 };
        const [last] = await driver.putRows('transfers', [['1999-06-01', 100]]);

        const outcome = await sheet.addTransfer(transfer);

        const row = last! + 1;
        expect(outcome).toEqual({ kind: 'added', added: { row, ...transfer } });
        expect(await transfersIn([row])).toEqual([{ row, ...transfer }]);
      });

      it('never overwrites a last row it cannot read', async () => {
        const [bad] = await driver.putRows('sessions', [['1999-01-02', 'five', 100]]);

        const outcome = await sheet.addSession({ date: '1999-01-05', hours: 4, resultCents: 100 });

        expect(outcome).toMatchObject({ kind: 'added', added: { row: bad! + 1 } });
        const unreadable = (await sheet.read()).unreadableRows.filter((u) => u.tab === TABS.sessions);
        expect(unreadable.map((u) => u.row)).toContain(bad);
      });

      it('writes nothing, and gives the matching rows, when a Session has the same date, hours and Result', async () => {
        const session = { date: '1999-01-05', hours: 4.5, resultCents: 20000 };
        const rows = await driver.putRows('sessions', [
          ['1999-01-05', 4.5, 200],
          ['1999-01-05', 4.5, 201],
          ['1999-01-05', 4, 200],
          ['1999-01-06', 4.5, 200],
          ['1999-01-05', 4.5, 200],
        ]);
        const before = await sheet.read();

        const outcome = await sheet.addSession(session);

        expect(outcome).toEqual({
          kind: 'matching',
          matches: [
            { row: rows[0], ...session },
            { row: rows[4], ...session },
          ],
        });
        expect(await sheet.read()).toEqual(before);
      });

      it('writes nothing, and gives the matching rows, when a Transfer has the same date and amount', async () => {
        const transfer = { date: '1999-01-05', amountCents: 20000 };
        const rows = await driver.putRows('transfers', [
          ['1999-01-05', -200],
          ['1999-01-05', 200],
        ]);
        const before = await sheet.read();

        const outcome = await sheet.addTransfer(transfer);

        expect(outcome).toEqual({ kind: 'matching', matches: [{ row: rows[1], ...transfer }] });
        expect(await sheet.read()).toEqual(before);
      });

      it('adds a second identical Session when told to add anyway', async () => {
        const session = { date: '1999-01-05', hours: 4.5, resultCents: 20000 };
        const [first] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);

        const outcome = await sheet.addSession(session, { addAnyway: true });

        expect(outcome).toMatchObject({ kind: 'added' });
        expect(await sessionsIn([first!, first! + 1])).toEqual([
          { row: first, ...session },
          { row: first! + 1, ...session },
        ]);
      });

      it('adds a second identical Transfer when told to add anyway', async () => {
        const transfer = { date: '1999-01-05', amountCents: 20000 };
        const [first] = await driver.putRows('transfers', [['1999-01-05', 200]]);

        const outcome = await sheet.addTransfer(transfer, { addAnyway: true });

        expect(outcome).toMatchObject({ kind: 'added' });
        expect(await transfersIn([first!, first! + 1])).toHaveLength(2);
      });
    });

    it('sends nothing to be written once the caller has given up', async () => {
      const [row] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);
      const [other] = await driver.putRows('transfers', [['1999-01-05', 200]]);
      const [session, transfer] = [{ date: '1999-01-05', hours: 4.5, resultCents: 20000 }, { date: '1999-01-05', amountCents: 20000 }];
      const before = await sheet.read();
      const signal = AbortSignal.abort();

      for (const call of [
        () => sheet.addSession({ ...session, hours: 5 }, { signal }),
        () => sheet.addTransfer({ ...transfer, amountCents: 5 }, { signal }),
        () => sheet.editSession(row!, session, { ...session, hours: 5 }, { signal }),
        () => sheet.editTransfer(other!, transfer, { ...transfer, amountCents: 5 }, { signal }),
      ]) {
        await expect(call()).rejects.toMatchObject({ failure: 'did-not-happen' });
      }

      expect(await sheet.read()).toEqual(before);
    });

    describe('Editing', () => {
      const session = { date: '1999-01-05', hours: 4.5, resultCents: 20000 };
      const newSession = { date: '1999-01-06', hours: 5, resultCents: -20050 };

      it('replaces the values of a Session, and of no other row', async () => {
        const rows = await driver.putRows('sessions', [
          ['1999-01-05', 4.5, 200],
          ['1999-01-05', 4.5, 200],
        ]);

        const outcome = await sheet.editSession(rows[1]!, session, newSession);

        expect(outcome).toEqual({ kind: 'edited', edited: { row: rows[1], ...newSession } });
        expect(await sessionsIn(rows)).toEqual([
          { row: rows[0], ...session },
          { row: rows[1], ...newSession },
        ]);
      });

      it('replaces the values of a Transfer', async () => {
        const [row] = await driver.putRows('transfers', [['1999-01-05', 200]]);
        const to = { date: '1999-01-06', amountCents: -30000 };

        const outcome = await sheet.editTransfer(row!, { date: '1999-01-05', amountCents: 20000 }, to);

        expect(outcome).toEqual({ kind: 'edited', edited: { row, ...to } });
        expect(await transfersIn([row!])).toEqual([{ row, ...to }]);
      });

      it.each<[field: string, cells: RawRow]>([
        ['date', ['1999-01-04', 4.5, 200]],
        ['hours', ['1999-01-05', 4, 200]],
        ['Result', ['1999-01-05', 4.5, 200.01]],
      ])('is refused with the fresh values when the %s of the Session changed', async (_field, cells) => {
        const [row] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);
        await driver.changeRow('sessions', row!, cells);
        const [now] = await sessionsIn([row!]);

        const outcome = await sheet.editSession(row!, session, newSession);

        expect(outcome).toEqual({ kind: 'changed', now });
        expect(now).toMatchObject({ date: cells[0], hours: cells[1] });
        expect(await sessionsIn([row!])).toEqual([now]);
      });

      it('is refused with the fresh values when the Transfer changed', async () => {
        const [row] = await driver.putRows('transfers', [['1999-01-05', 200]]);
        await driver.changeRow('transfers', row!, ['1999-01-05', 250]);

        const outcome = await sheet.editTransfer(
          row!,
          { date: '1999-01-05', amountCents: 20000 },
          { date: '1999-01-05', amountCents: 30000 },
        );

        const now = { row, date: '1999-01-05', amountCents: 25000 };
        expect(outcome).toEqual({ kind: 'changed', now });
        expect(await transfersIn([row!])).toEqual([now]);
      });

      it.each<[what: string, cells: RawRow]>([
        ['blank', [null, null, null]],
        ['unreadable', ['1999-01-05', 'five', 200]],
      ])('is refused with no fresh values when the row is now %s', async (_what, cells) => {
        const [row] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);
        await driver.changeRow('sessions', row!, cells);

        const outcome = await sheet.editSession(row!, session, newSession);

        expect(outcome).toEqual({ kind: 'changed', now: null });
        expect(await sessionsIn([row!])).toEqual([]);
      });

      it('is refused for a row past the end of the tab', async () => {
        const past = lastRow((await sheet.read()).sessions) + 50;

        expect(await sheet.editSession(past, session, newSession)).toEqual({ kind: 'changed', now: null });
      });
    });

    describe('Markers', () => {
      const session = { date: '1999-01-05', hours: 4.5, resultCents: 20000 };
      const transfer = { date: '1999-01-05', amountCents: 20000 };
      const madeIn1999 = <T extends { date: string }>(rows: T[]) => rows.filter((r) => r.date.startsWith('1999'));

      it('one leaves a single row of an add that arrives twice, and without one there are two', async () => {
        await sheet.addSession(session, { marker: newMarker() });
        await driver.repeatLastWrite();
        await sheet.addTransfer(transfer, { marker: newMarker() });
        await driver.repeatLastWrite();

        const { sessions, transfers } = await sheet.read();
        expect(madeIn1999(sessions)).toMatchObject([session]);
        expect(madeIn1999(transfers)).toMatchObject([transfer]);

        // A Session, because Google appends one; a Transfer goes to the same cells both times.
        await sheet.addSession({ ...session, hours: 9 }, { marker: undefined });
        await driver.repeatLastWrite();
        expect(madeIn1999((await sheet.read()).sessions).map((s) => s.hours)).toEqual([4.5, 9, 9]);
      });

      it('one has an edit that arrives twice written once, so what was typed since stays', async () => {
        const [row] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);
        const [other] = await driver.putRows('transfers', [['1999-01-05', 200]]);

        await sheet.editSession(row!, session, { ...session, hours: 5 }, { marker: newMarker() });
        await driver.changeRow('sessions', row!, ['1999-01-05', 6, 200]);
        await driver.repeatLastWrite();
        await sheet.editTransfer(other!, transfer, { ...transfer, amountCents: 5 }, { marker: newMarker() });
        await driver.changeRow('transfers', other!, ['1999-01-05', 7]);
        await driver.repeatLastWrite();

        expect(await sessionsIn([row!])).toEqual([{ row, ...session, hours: 6 }]);
        expect(await transfersIn([other!])).toEqual([{ row: other, ...transfer, amountCents: 700 }]);
      });

      it('one that is there already has a second call told as done, with nothing written', async () => {
        const marker = newMarker();
        await sheet.addSession(session, { marker });

        const added = await sheet.addSession(session, { marker, addAnyway: true });
        const [row] = await driver.putRows('transfers', [['1999-01-05', 200]]);
        const edited = await sheet.editTransfer(row!, transfer, { ...transfer, amountCents: 5 }, { marker });

        expect([added.kind, edited.kind]).toEqual(['added', 'edited']);
        expect(madeIn1999((await sheet.read()).sessions)).toHaveLength(1);
        expect(await transfersIn([row!])).toEqual([{ row, ...transfer }]);
      });

      it('are found exactly when they landed, also once their row was changed, moved or deleted', async () => {
        const [changed, moved, deleted, never, unasked] = Array.from({ length: 5 }, newMarker) as [number, number, number, number, number];
        const rowOf = async (hours: number, marker: number) => {
          const outcome = await sheet.addSession({ ...session, hours }, { marker });
          return outcome.kind === 'added' ? outcome.added.row : expect.fail('it should have been added');
        };
        const first = await rowOf(1, changed);
        await rowOf(2, moved);
        const third = await rowOf(3, deleted);
        await sheet.addTransfer(transfer, { marker: unasked });
        const asked = [never, deleted, moved, changed];
        expect(await sheet.landed(asked)).toEqual([deleted, moved, changed]);

        await driver.changeRow('sessions', first, ['1999-01-09', 9, 9]);
        await driver.moveRowUp('sessions', first + 1);
        await driver.deleteRow('sessions', third);

        expect(madeIn1999((await sheet.read()).sessions).map((s) => s.hours)).toEqual([2, 9]);
        expect(await sheet.landed(asked)).toEqual([deleted, moved, changed]);
        expect(await sheet.landed([])).toEqual([]);
      });

      it('that a write is to forget go with it, and one that is not there does not stop it', async () => {
        const [old, never, kept, latest] = Array.from({ length: 4 }, newMarker) as [number, number, number, number];
        await sheet.addSession(session, { marker: old });
        await sheet.addTransfer(transfer, { marker: kept });
        const { sessions } = await sheet.read();
        const { row } = sessions.at(-1)!;

        const outcome = await sheet.editSession(row, session, { ...session, hours: 5 }, { marker: latest, forget: [never, old] });

        expect(outcome).toEqual({ kind: 'edited', edited: { row, ...session, hours: 5 } });
        expect(await sheet.landed([old, never, kept, latest])).toEqual([kept, latest]);

        expect(await sheet.addTransfer({ ...transfer, amountCents: 5 }, { forget: [old, kept] })).toMatchObject({ kind: 'added' });
        expect(await sheet.landed([old, kept, latest])).toEqual([latest]);
      });

      it('are not left by a call that writes nothing, nor forgotten by one', async () => {
        const old = newMarker();
        await sheet.addSession(session, { marker: old });
        const marker = newMarker();
        const how = { marker, forget: [old] };
        const { row } = (await sheet.read()).sessions.at(-1)!;

        expect(await sheet.addSession(session, how)).toMatchObject({ kind: 'matching' });
        expect(await sheet.editSession(row, { ...session, hours: 9 }, session, how)).toMatchObject({ kind: 'changed' });
        await expect(sheet.addSession({ ...session, hours: 8 }, { ...how, signal: AbortSignal.abort() })).rejects.toMatchObject({ failure: 'did-not-happen' });

        expect(await sheet.landed([marker, old])).toEqual([old]);
      });

      it('are neither left nor forgotten by an edit that changes nothing', async () => {
        const old = newMarker();
        await sheet.addTransfer({ ...transfer, amountCents: 5 }, { marker: old });
        const [row] = await driver.putRows('sessions', [['1999-01-05', 4.5, 200]]);
        const [other] = await driver.putRows('transfers', [['1999-01-05', 200]]);
        const [one, two] = [newMarker(), newMarker()];

        expect(await sheet.editSession(row!, session, session, { marker: one, forget: [old] })).toEqual({ kind: 'edited', edited: { row, ...session } });
        expect(await sheet.editTransfer(other!, transfer, transfer, { marker: two, forget: [old] })).toEqual({ kind: 'edited', edited: { row: other, ...transfer } });

        expect(await sheet.landed([one, two, old])).toEqual([old]);
      });
    });
  });
}
