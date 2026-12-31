// The harness of `pnpm test:google` (tests/google/test-copy.ts) against the stand-in: that
// it writes to nothing but the test copy, and always puts the copy back.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { cell } from './google-cell.ts';
import { createStandIn, madeUpKeyFile, SHEET_ID, type StandIn } from './google-stand-in.ts';
import { changes, EXTRA_TAB, openTestCopy, readTestSettings, type TestCopyOptions } from './google/test-copy.ts';
import { tempDir } from './temp-dir.ts';

const session = { date: '2025-01-05', hours: 4.5, resultCents: -12345 };

function options(standIn: StandIn, over: Partial<TestCopyOptions> = {}): TestCopyOptions {
  return {
    settings: { sheetId: SHEET_ID, keyFile: madeUpKeyFile() },
    stateDir: tempDir(),
    fetch: standIn.fetch,
    ...over,
  };
}
const contents = (standIn: StandIn) => structuredClone(standIn.tabs);
const writes = (standIn: StandIn) => standIn.sent.filter((s) => s.call === 'write').length;

describe('The guard', () => {
  it.each(['Poker History', 'My TEST history', 'test history', ''])('refuses a sheet titled "%s", having written nothing', async (title) => {
    const standIn = createStandIn();
    standIn.title = title;

    await expect(openTestCopy(options(standIn))).rejects.toThrow("doesn't start with TEST");

    expect(writes(standIn)).toBe(0);
  });

  it('takes the ID and key from test.env alone, under names the app never uses', () => {
    const file = join(tempDir(), 'test.env');
    writeFileSync(file, 'POKER_LOGGER_SHEET_ID=real\nPOKER_LOGGER_GOOGLE_KEY_FILE=/real\n');
    expect(() => readTestSettings(file)).toThrow('has no POKER_LOGGER_TEST_SHEET_ID');

    writeFileSync(file, 'POKER_LOGGER_TEST_SHEET_ID=copy\nPOKER_LOGGER_TEST_KEY_FILE=/key.json\n');
    expect(readTestSettings(file)).toEqual({ sheetId: 'copy', keyFile: '/key.json' });
  });

  it('lets no request reach any other sheet', async () => {
    const standIn = createStandIn();
    const given = options(standIn);
    const copy = await openTestCopy(given);
    const sentBefore = standIn.sent.length;
    // The settings change under the open copy: only the ID it was opened with counts.
    given.settings.sheetId = 'another-sheet';

    expect(standIn.sent.every((s) => s.call === 'sign-in' || s.url.pathname.includes(`/${SHEET_ID}`))).toBe(true);
    await expect(copy.guarded('https://sheets.googleapis.com/v4/spreadsheets/another-sheet')).rejects.toThrow('only reach');
    await expect(
      copy.guarded('https://sheets.googleapis.com/v4/spreadsheets/another-sheet:batchUpdate', { method: 'POST' }),
    ).rejects.toThrow('only reach');
    await expect(copy.guarded('https://example.com/')).rejects.toThrow('only reach');
    expect(standIn.sent).toHaveLength(sentBefore);
    await copy.close();
  });
});

describe('Undoing', () => {
  it('removes the rows a test added and restores the rows it changed, when the test ends', async () => {
    const standIn = createStandIn();
    const asItWas = contents(standIn);
    const copy = await openTestCopy(options(standIn));

    await copy.putRows('sessions', [['1999-01-01', 1, 1]]);
    await copy.sheet.addSession(session);
    await copy.sheet.addTransfer({ date: '2025-01-05', amountCents: 100 });
    await copy.sheet.editSession(2, { date: '2025-01-03', hours: 4, resultCents: 20000 }, session);
    await copy.cleanUp();

    const { cells, table } = standIn.tabs[0]!;
    expect(cells.slice(0, 2)).toEqual(asItWas[0]!.cells.slice(0, 2));
    expect(cells.slice(2, 10).flat().filter(Boolean)).toEqual([]);
    expect(table).toEqual(asItWas[0]!.table);
    await copy.close();
  });

  it('takes out the Markers a run left, and no metadata that is not the app\'s', async () => {
    const standIn = createStandIn();
    const theirs = { metadataId: 5, metadataKey: 'something else' };
    const earlier = { metadataId: 6, metadataKey: 'poker-logger' };
    standIn.metadata = [theirs, earlier];
    const copy = await openTestCopy(options(standIn));

    await copy.sheet.addSession(session);
    await copy.sheet.addTransfer({ date: '2025-01-05', amountCents: 100 }, { marker: 41 });
    expect(standIn.metadata).toHaveLength(4);
    await copy.cleanUp();

    expect(standIn.metadata).toEqual([theirs, earlier]);
    await copy.close();
  });

  it('takes out the Markers of a run that was cut short', async () => {
    const standIn = createStandIn();
    const given = options(standIn);
    const cutShort = await openTestCopy(given);
    await cutShort.sheet.addSession(session);
    standIn.failNext('write', 403);
    await expect(cutShort.close()).rejects.toThrow();
    expect(standIn.metadata).toHaveLength(1);

    const next = await openTestCopy(given);

    expect(standIn.metadata).toEqual([]);
    await next.close();
  });

  it('keeps the record while a Marker is still there, and says how many, not which', async () => {
    const standIn = createStandIn();
    const given = options(standIn);
    const copy = await openTestCopy(given);
    await copy.sheet.addSession(session, { marker: 1234567 });
    // Google says yes to deleting it, and doesn't.
    const [left] = standIn.metadata;
    Object.defineProperty(standIn, 'metadata', { get: () => [left], set: () => {} });

    const closing = copy.close();

    await expect(closing).rejects.toThrow('still changed: Markers: 1.');
    await expect(closing).rejects.not.toThrow('1234567');
    expect(readdirSync(given.stateDir!).filter((f) => f.startsWith('undo-'))).toHaveLength(1);
  });

  it('keeps a record only its owner can read, until the copy is seen to be as it was', async () => {
    const standIn = createStandIn();
    const given = options(standIn);
    const copy = await openTestCopy(given);
    const record = () => readdirSync(given.stateDir!).filter((f) => f.startsWith('undo-'));

    expect(record()).toHaveLength(1);
    expect(statSync(join(given.stateDir!, record()[0]!)).mode & 0o777).toBe(0o600);
    await copy.sheet.addSession(session);
    standIn.failNext('write', 403);
    await expect(copy.close()).rejects.toThrow();
    expect(record()).toHaveLength(1);

    await (await openTestCopy(given)).close();
    expect(record()).toEqual([]);
  });

  it('refuses a second run while one is open; after a kill, the next first undoes what was left', async () => {
    const standIn = createStandIn();
    const before = await snapshotOf(standIn);
    const given = options(standIn);
    const { settings, stateDir } = given;
    // The run to be killed, in its own process, on a stand-in that starts out the same.
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { createStandIn } = await import(${JSON.stringify(new URL('./google-stand-in.ts', import.meta.url).href)});
         const { openTestCopy } = await import(${JSON.stringify(new URL('./google/test-copy.ts', import.meta.url).href)});
         const { fetch } = createStandIn();
         await openTestCopy({ settings: ${JSON.stringify(settings)}, stateDir: ${JSON.stringify(stateDir)}, fetch });
         console.log('open');
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    onTestFinished(() => void child.kill('SIGKILL'));
    await once(child.stdout, 'data');

    await expect(openTestCopy(given)).rejects.toThrow('another run');
    expect(standIn.sent).toEqual([]);

    child.kill('SIGKILL');
    await once(child, 'close');
    // What the killed run could have left: an added row, a changed one of the player's, and a tab.
    const main = standIn.tabs[0]!;
    main.cells[2] = [cell('1999-01-05'), cell(5), cell(1)];
    main.table!.range.endRowIndex = 3;
    main.cells[1]![1] = cell(99);
    standIn.tabs.push({ sheetId: 99, title: `${EXTRA_TAB} 1`, rowCount: 3, cells: [[cell('Date')]] });
    const lines: string[] = [];
    const next = await openTestCopy({ ...given, log: (line) => lines.push(line) });

    expect(changes(before, await next.snapshot())).toEqual([]);
    expect(lines[0]).toContain('left 6 changes');
    await next.close();
    expect(lines.at(-1)!.replace('After: ', 'Before:')).toBe(lines.at(-2));
  });

  it.each(['', '{"tabs":[', '{}'])('says which file to look at when the undo record holds only "%s"', async (damaged) => {
    const standIn = createStandIn();
    const given = options(standIn);
    const copy = await openTestCopy(given);
    const file = join(given.stateDir!, readdirSync(given.stateDir!).find((f) => f.startsWith('undo-'))!);
    await copy.close();
    writeFileSync(file, damaged);

    const refused = openTestCopy(given);

    await expect(refused).rejects.toMatchObject({ name: 'SafeError', message: expect.stringContaining(file) });
    await expect(refused).rejects.toThrow('Version history');
    expect(writes(standIn)).toBe(0);
  });

  it('takes out the extra tab a test made, and no tab of the player\'s', async () => {
    const standIn = createStandIn();
    const given = options(standIn);
    const copy = await openTestCopy(given);
    standIn.tabs.push({ sheetId: 99, title: `${EXTRA_TAB} 1`, rowCount: 3, cells: [[cell('Date')]] });
    await copy.close();
    expect(standIn.tabs.map((t) => t.sheetId)).toEqual([0, 7, 8]);

    const again = await openTestCopy(given);
    standIn.tabs.push({ sheetId: 98, title: 'Mine', rowCount: 3, cells: [] });
    await expect(again.close()).rejects.toThrow('Mine: tab');
    expect(standIn.tabs.map((t) => t.sheetId)).toEqual([0, 7, 8, 98]);
  });

  it('says so, and keeps the record, when something it cannot put back has changed', async () => {
    const standIn = createStandIn();
    const copy = await openTestCopy(options(standIn));
    standIn.tabs[1]!.title = 'Renamed';

    await expect(copy.close()).rejects.toThrow('could NOT be put back');
  });

  it('names what changed by address, never by value', async () => {
    const standIn = createStandIn();
    const before = await snapshotOf(standIn);
    standIn.tabs[0]!.cells[1]![2] = cell(424242);
    standIn.tabs[0]!.cells[16]![10] = cell(0.5);
    standIn.tabs[2]!.rowCount += 1;

    expect(changes(before, await snapshotOf(standIn))).toEqual([
      'Sessions + Summary!C2',
      'Sessions + Summary!K17',
      'Withdrawals/Deposits: grid',
    ]);
  });
});

it('A change to a conditional format is seen, and said to be one that cannot be put back', async () => {
  const standIn = createStandIn();
  const main = standIn.tabs[0]!;
  main.conditionalFormats = [{ ranges: [{ endRowIndex: 2 }] }];
  const copy = await openTestCopy(options(standIn));
  main.conditionalFormats = [{ ranges: [{ endRowIndex: 3 }] }];

  await expect(copy.close()).rejects.toThrow('still changed: Sessions + Summary: conditionalFormats');
});

async function snapshotOf(standIn: StandIn) {
  const copy = await openTestCopy(options(standIn));
  const snapshot = await copy.snapshot();
  await copy.close();
  standIn.sent.length = 0;
  return snapshot;
}
