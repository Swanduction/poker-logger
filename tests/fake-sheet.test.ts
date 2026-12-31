// The fake sheet: the contract every ResultsSheet meets, then the controls only the
// fake has, which tests use to change rows, fail calls and hold them open.
import { describe, expect, it } from 'vitest';
import { createFakeSheet, type FakeSeed, type FakeSheet } from '../src/sheet/fake.ts';
import { SheetError } from '../src/sheet/index.ts';
import { describeSheetContract, type SheetDriver } from './sheet-contract.ts';

async function openFakeDriver(seed?: FakeSeed): Promise<SheetDriver> {
  const sheet = createFakeSheet(seed);
  return {
    sheet,
    putRows: async (tab, rows) => sheet.putRows(tab, rows),
    changeRow: async (tab, row, cells) => sheet.changeRow(tab, row, cells),
    repeatLastWrite: async () => sheet.repeatLastWrite(),
    // A Marker is kept apart from the rows, so all that matters is that the row is gone, or elsewhere.
    deleteRow: async (tab, row) => sheet.changeRow(tab, row, [null, null, null]),
    moveRowUp: async (tab, row) => {
      const [above, moved] = sheet.rows(tab).slice(row - 3, row - 1);
      sheet.changeRow(tab, row - 1, moved!);
      sheet.changeRow(tab, row, above!);
    },
    cleanUp: async () => {}, // each test has its own fake
  };
}

describeSheetContract('The fake sheet, empty', () => openFakeDriver());
describeSheetContract('The fake sheet, with rows already there', () =>
  openFakeDriver({
    sessions: [
      ['2025-01-03', 4, 200],
      [null, null, null],
      ['2025-01-04', 'x', 5],
    ],
    transfers: [['2025-01-01', 1000]],
  }),
);

const session = { date: '2025-01-05', hours: 4, resultCents: 100 };
const transfer = { date: '2025-01-01', amountCents: 1000 };

describe("The fake sheet's failures", () => {
  it('fails the next call as not having happened, once', async () => {
    const sheet = createFakeSheet();
    sheet.failNext('did-not-happen');

    const failed = sheet.addSession(session);

    await expect(failed).rejects.toBeInstanceOf(SheetError);
    await expect(failed).rejects.toMatchObject({ failure: 'did-not-happen' });
    expect(sheet.rows('sessions')).toEqual([]);
    expect(await sheet.addSession(session)).toMatchObject({ kind: 'added' });
  });

  it.each([
    { how: 'unknown-and-written', rows: [['2025-01-05', 4, 1]] },
    { how: 'unknown-and-not-written', rows: [] },
  ] as const)('fails the next write as $how, letting reads through', async ({ how, rows }) => {
    const sheet = createFakeSheet();
    sheet.failNext(how);
    await sheet.read();

    await expect(sheet.addSession(session)).rejects.toMatchObject({ failure: 'outcome-unknown' });

    expect(sheet.rows('sessions')).toEqual(rows);
    expect(sheet.writes).toBe(rows.length);
  });

  it.each([
    ['unknown-and-not-written', 'did-not-happen'],
    ['did-not-happen', 'unknown-and-not-written'],
  ] as const)('fails calls in the order asked for: %s, then %s', async (...asked) => {
    const sheet = createFakeSheet();
    for (const how of asked) sheet.failNext(how, 'write');

    const failed = [];
    for (const _ of asked) failed.push(await sheet.addSession(session).catch((err: SheetError) => err.failure));

    expect(failed).toEqual(asked.map((how) => (how === 'did-not-happen' ? how : 'outcome-unknown')));
  });

  it('can fail an edit with the row written', async () => {
    const sheet = createFakeSheet({ transfers: [['2025-01-01', 10]] });
    sheet.failNext('unknown-and-written');

    await expect(
      sheet.editTransfer(2, { date: '2025-01-01', amountCents: 1000 }, { date: '2025-01-01', amountCents: 2000 }),
    ).rejects.toMatchObject({ failure: 'outcome-unknown' });

    expect(sheet.rows('transfers')).toEqual([['2025-01-01', 20]]);
  });

  describe.each([
    {
      tab: 'sessions',
      unchanged: (sheet: FakeSheet) => sheet.editSession(2, session, session),
      change: (sheet: FakeSheet) => sheet.editSession(2, session, { ...session, resultCents: 200 }),
      changed: ['2025-01-05', 4, 2],
    },
    {
      tab: 'transfers',
      unchanged: (sheet: FakeSheet) => sheet.editTransfer(2, transfer, transfer),
      change: (sheet: FakeSheet) => sheet.editTransfer(2, transfer, { ...transfer, amountCents: 2000 }),
      changed: ['2025-01-01', 20],
    },
  ] as const)('on an edit of $tab that changes nothing', ({ tab, unchanged, change, changed }) => {
    const seed: FakeSeed = { sessions: [['2025-01-05', 4, 1]], transfers: [['2025-01-01', 10]] };

    it.each([undefined, 'write'] as const)('fails it as not having happened, once (aimed at: %s)', async (on) => {
      const sheet = createFakeSheet(seed);
      sheet.failNext('did-not-happen', on);

      await expect(unchanged(sheet)).rejects.toMatchObject({ failure: 'did-not-happen' });

      expect(await unchanged(sheet)).toMatchObject({ kind: 'edited' });
      expect(await change(sheet)).toMatchObject({ kind: 'edited' });
      expect(sheet.rows(tab)).toEqual([changed]);
    });

    it('keeps an unknown outcome for the next write', async () => {
      const sheet = createFakeSheet(seed);
      sheet.failNext('unknown-and-written');

      expect(await unchanged(sheet)).toMatchObject({ kind: 'edited' });
      expect(sheet.writes).toBe(0);

      await expect(change(sheet)).rejects.toMatchObject({ failure: 'outcome-unknown' });
      expect(sheet.rows(tab)).toEqual([changed]);
    });
  });

  it('can aim a failure at the next read, letting writes through', async () => {
    const sheet = createFakeSheet();
    sheet.failNext('did-not-happen', 'read');

    expect(await sheet.addSession(session)).toMatchObject({ kind: 'added' });
    await expect(sheet.read()).rejects.toMatchObject({ failure: 'did-not-happen' });
  });
});

describe("The fake sheet's held calls", () => {
  it('holds a write after its checks and before it writes', async () => {
    const sheet = createFakeSheet();
    const held = sheet.holdNext('write');
    const adding = sheet.addSession(session);
    await held.reached;
    expect(sheet.rows('sessions')).toEqual([]);

    // Its matching-row check is behind it, so an identical row can now slip in.
    expect(await sheet.addSession(session)).toMatchObject({ kind: 'added' });
    held.release();

    expect(await adding).toMatchObject({ kind: 'added' });
    expect(sheet.rows('sessions')).toHaveLength(2);
  });

  it('holds a read, which then answers with the rows as they were when it began', async () => {
    const sheet = createFakeSheet({ sessions: [['2025-01-03', 4, 200]] });
    const held = sheet.holdNext('read');
    const reading = sheet.read();
    await held.reached;

    sheet.changeRow('sessions', 2, ['2025-01-03', 9, 200]);
    held.release();

    expect((await reading).sessions).toMatchObject([{ hours: 4 }]);
  });
});
