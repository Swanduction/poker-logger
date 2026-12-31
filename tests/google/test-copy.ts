// The player's test copy of the sheet, for `pnpm test:google`: the guard that lets writes
// reach nothing else, the undo record, and a hand in the sheet for the tests.
//
// The copy holds the player's real results. Nothing here, and no message it gives, shows
// a value from it: only tab names, cell addresses, counts and hashes. A test that has to
// say something about a cell says it with these, or throws a SafeError (see reporter.ts).
//
// What a run changes, it undoes from a snapshot taken before its first write. The snapshot
// is also kept in a file, the undo record, until the copy is back as it was: a run cut
// short leaves it, and the next run starts by undoing from it.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createServiceAccount } from '../../src/server/service-account.ts';
import { createGoogleApi, deleteMarker, MARKER_KEY } from '../../src/sheet/google-api.ts';
import { createGoogleSheet } from '../../src/sheet/google.ts';
import { newMarker, TABS, type Marker, type ResultsSheet, type Tab } from '../../src/sheet/index.ts';
import type { RawRow } from '../../src/sheet/rows.ts';
import { cell } from '../google-cell.ts';
import type { SheetDriver } from '../sheet-contract.ts';

/** An error whose message holds nothing from the sheet, so it may be shown. */
export class SafeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeError';
  }
}

/** Where the player keeps the copy's ID and its key (#3). Only ever read. */
export const TEST_ENV_FILE = join(homedir(), '.config/poker-logger/test.env');
/** Where the undo record is kept: outside the repo, and not beside the player's settings. */
const STATE_DIR = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'poker-logger/google-tests');

/** How the title of a tab that a test adds must start: undoing takes such a tab out. */
export const EXTRA_TAB = 'poker-logger test tab';

export interface TestSettings {
  sheetId: string;
  keyFile: string;
}

/** Reads test.env. These settings have their own names, so the app's can't end up here. */
export function readTestSettings(file: string): TestSettings {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new SafeError(`${file} can't be read; issue #3 says what goes in it`);
  }
  const setting = (name: string): string => {
    const value = new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim();
    if (!value) throw new SafeError(`${file} has no ${name}`);
    return value;
  };
  return { sheetId: setting('POKER_LOGGER_TEST_SHEET_ID'), keyFile: setting('POKER_LOGGER_TEST_KEY_FILE') };
}

interface CellState {
  userEnteredValue?: Record<string, unknown>;
  userEnteredFormat?: object;
  dataValidation?: object;
  note?: string;
}
const CELL_FIELDS = ['userEnteredValue', 'userEnteredFormat', 'dataValidation', 'note'] as const;

interface TabState {
  sheetId: number;
  title: string;
  grid: { rowCount?: number };
  tables: { tableId: string; range: { endRowIndex?: number } }[];
  merges: object[];
  charts: object[];
  conditionalFormats: object[];
  filters: object[];
  protectedRanges: object[];
  /** By address, such as `B12`; empty cells are left out. */
  cells: Record<string, CellState>;
}
/** Everything typed, set or laid out in the whole spreadsheet, and nothing calculated. */
export interface Snapshot {
  tabs: TabState[];
  /** The app's Markers. No player sees them, so `changes` leaves them out; undoing takes out new ones. */
  markers: Marker[];
}

/** One row as the sheet has it, from column A. */
export interface RowView {
  entered: (Record<string, unknown> | undefined)[];
  effective: (Record<string, unknown> | undefined)[];
  /** As the player sees it. */
  shown: (string | undefined)[];
  numberFormats: (object | undefined)[];
}

export interface TestCopy extends SheetDriver {
  /** The only way out to Google: refuses every address but the copy's and the sign-in's. */
  guarded: typeof fetch;
  /** The app's sheet on the copy. A write that doesn't say which Marker it carries gets one. */
  sheet: ResultsSheet;
  /** Sends these requests as one batchUpdate; every tab a test adds is titled EXTRA_TAB…. */
  write(requests: object[]): Promise<void>;
  snapshot(): Promise<Snapshot>;
  /** Rows `from` to `to` of a tab, columns A to I. */
  rows(tab: Tab, from: number, to: number): Promise<RowView[]>;
  /** The summary block's results, each by the label in J beside it. */
  summary(): Promise<Record<string, Record<string, unknown> | undefined>>;
  /** Waits until there is room under Google's per-minute quotas for one more test. */
  ready(): Promise<void>;
  /** Undoes everything, checks that the copy is as it was, and lets the next run in. */
  close(): Promise<void>;
}

export interface TestCopyOptions {
  settings: TestSettings;
  stateDir?: string;
  /** Sends the requests. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Told what the run finds and leaves: counts and hashes only. */
  log?: (line: string) => void;
}

/**
 * Opens the copy for one run: refuses a second run at the same time, refuses any sheet
 * but the copy, undoes what an earlier run left, and records how the copy stands.
 */
export async function openTestCopy({
  settings,
  stateDir = STATE_DIR,
  fetch: send = fetch,
  log = () => {},
}: TestCopyOptions): Promise<TestCopy> {
  const { sheetId, keyFile } = settings;
  const lock = await takeLock(`${stateDir}:${sheetId}`);
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const calls = callCounter(join(stateDir, 'calls.json'));
    const recordFile = join(stateDir, `undo-${hash(sheetId)}.json`);
    let isTestCopy = false;

    const guarded: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.href !== 'https://oauth2.googleapis.com/token') {
        const writes = (init?.method ?? 'GET') !== 'GET';
        const path = `/v4/spreadsheets/${encodeURIComponent(sheetId)}`;
        if (url.origin !== 'https://sheets.googleapis.com' || url.pathname !== path + (writes ? ':batchUpdate' : '')) {
          throw new SafeError('the tests may only reach the sheet test.env names');
        }
        if (writes && !isTestCopy) throw new SafeError("nothing may be written before the sheet's title is checked");
        calls.count(writes ? 'write' : 'read');
      }
      return send(input, init);
    };
    const tokens = createServiceAccount({ keyFile, fetch: guarded });
    const api = createGoogleApi({ sheetId, tokens, fetch: guarded });

    const { properties } = (await api.reading((get) => get(new URLSearchParams({ fields: 'properties.title' })))) as {
      properties?: { title?: string };
    };
    if (!properties?.title?.startsWith('TEST')) {
      throw new SafeError("the sheet test.env names has a title that doesn't start with TEST, so the tests refuse it");
    }
    isTestCopy = true;

    const snapshot = async (): Promise<Snapshot> =>
      toSnapshot(
        await api.reading((get) =>
          get(
            new URLSearchParams({
              fields: `developerMetadata(metadataId,metadataKey),sheets(properties(sheetId,title,gridProperties),tables,merges,charts,conditionalFormats,basicFilter,filterViews,protectedRanges,data.rowData.values(${CELL_FIELDS}))`,
            }),
          ),
        ),
      );
    const write = async (requests: object[]) => {
      await api.write({ requests });
    };
    const undoTo = async (before: Snapshot): Promise<void> => {
      const now = await snapshot();
      const extra = [
        ...extraTabRequests(before, now),
        ...extraRowRequests(before, now),
        ...extraMarkers(before, now).map(deleteMarker),
      ];
      if (extra.length > 0) await write(extra);
      const requests = undoRequests(before, await snapshot());
      if (requests.length > 0) await write(requests);
    };
    /** Undoes everything, and drops the record only once the copy is seen to be as it was. */
    const undoForGood = async (before: Snapshot): Promise<void> => {
      await undoTo(before);
      const left = leftovers(before, await snapshot());
      if (left.length > 0) {
        throw new SafeError(`the copy could NOT be put back as it was; still changed: ${left.join(', ')}. Undo record: ${recordFile}`);
      }
      rmSync(recordFile);
    };

    if (existsSync(recordFile)) {
      const before = readRecord(recordFile);
      const left = leftovers(before, await snapshot());
      log(`An earlier run was cut short and left ${left.length} changes; undoing them.`);
      await undoForGood(before);
      log(`Undone:  ${describe(before)}`);
    }
    const before = await snapshot();
    writeRecord(recordFile, before);
    log(`Before:  ${describe(before)}`);

    /** Sends the sheet's last write once more. */
    let resend: (() => Promise<Response>) | undefined;
    const sheet = createGoogleSheet({
      sheetId,
      tokens,
      fetch: (input, init) => {
        if (init?.method === 'POST') resend = () => guarded(input, init);
        return guarded(input, init);
      },
    });

    const typed = { sessions: 3, transfers: 2 } as const;
    const stateOf = (state: Snapshot, tab: Tab) => state.tabs.find((t) => t.title === TABS[tab])!;
    const typedCells = (sheet: number, row: number, cells: RawRow) => ({
      updateCells: {
        start: { sheetId: sheet, rowIndex: row - 1, columnIndex: 0 },
        rows: [{ values: cells.map((c) => cell(c) ?? {}) }],
        fields: 'userEnteredValue',
      },
    });

    return {
      guarded,
      sheet: {
        ...sheet,
        addSession: (session, how) => sheet.addSession(session, { marker: newMarker(), ...how }),
        addTransfer: (transfer, how) => sheet.addTransfer(transfer, { marker: newMarker(), ...how }),
        editSession: (row, expected, to, how) => sheet.editSession(row, expected, to, { marker: newMarker(), ...how }),
        editTransfer: (row, expected, to, how) => sheet.editTransfer(row, expected, to, { marker: newMarker(), ...how }),
      },
      async repeatLastWrite() {
        if (!resend) throw new SafeError('the sheet has sent no write to repeat');
        await (await resend()).text();
      },
      async putRows(tab, rows) {
        const state = stateOf(await snapshot(), tab);
        const lastOf = (columns: string) =>
          Math.max(1, ...Object.entries(state.cells).flatMap(([at, c]) => (columns.includes(at[0]!) && c.userEnteredValue ? [rowOf(at)] : [])));
        const last = lastOf('ABC'.slice(0, typed[tab]));
        const numbers = rows.map((_, i) => last + 1 + i);
        const requests: object[] = numbers.map((row, i) => typedCells(state.sheetId, row, rows[i]!));
        if (tab === 'sessions') {
          // As the player would: the table drawn over the rows, its formulas filled down.
          const [table] = state.tables;
          const cells = { sheetId: state.sheetId, startColumnIndex: 3, endColumnIndex: 9 };
          const end = last + rows.length;
          requests.push(
            { updateTable: { table: { tableId: table!.tableId, range: { ...table!.range, endRowIndex: end } }, fields: 'range' } },
            {
              copyPaste: {
                source: { ...cells, startRowIndex: last - 1, endRowIndex: last },
                destination: { ...cells, startRowIndex: last, endRowIndex: end },
                pasteType: 'PASTE_FORMULA',
              },
            },
          );
        }
        await write(requests);
        return numbers;
      },
      async changeRow(tab, row, cells) {
        await write([typedCells(stateOf(before, tab).sheetId, row, cells)]);
      },
      async deleteRow(tab, row) {
        const range = { sheetId: stateOf(before, tab).sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row };
        await write([{ deleteDimension: { range } }]);
      },
      async moveRowUp(tab, row) {
        const source = { sheetId: stateOf(before, tab).sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row };
        await write([{ moveDimension: { source, destinationIndex: row - 2 } }]);
      },
      cleanUp: () => undoTo(before),
      write,
      snapshot,
      async rows(tab, from, to) {
        const found = (await api.reading((get) =>
          get(
            new URLSearchParams({
              ranges: `'${TABS[tab]}'!A${from}:I${to}`,
              fields: 'sheets.data.rowData.values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat.numberFormat)',
            }),
          ),
        )) as { sheets: { data: { rowData?: { values?: Record<string, any>[] }[] }[] }[] };
        return (found.sheets[0]?.data[0]?.rowData ?? []).map(({ values = [] }) => ({
          entered: values.map((c) => c.userEnteredValue),
          effective: values.map((c) => c.effectiveValue),
          shown: values.map((c) => c.formattedValue),
          numberFormats: values.map((c) => c.effectiveFormat?.numberFormat),
        }));
      },
      async summary() {
        const found = (await api.reading((get) =>
          get(new URLSearchParams({ ranges: `'${TABS.sessions}'!J:K`, fields: 'sheets.data.rowData.values.effectiveValue' })),
        )) as { sheets: { data: { rowData?: { values?: { effectiveValue?: Record<string, unknown> }[] }[] }[] }[] };
        return Object.fromEntries(
          (found.sheets[0]?.data[0]?.rowData ?? []).flatMap(({ values: [label, result] = [] }) =>
            typeof label?.effectiveValue?.stringValue === 'string' ? [[label.effectiveValue.stringValue.trim(), result?.effectiveValue]] : [],
          ),
        );
      },
      ready: () => calls.waitForRoom(),
      async close() {
        try {
          await calls.waitForRoom();
          await undoForGood(before);
          log(`After:   ${describe(await snapshot())}`);
        } finally {
          calls.save();
          lock.close();
        }
      },
    };
  } catch (err) {
    lock.close();
    throw err;
  }
}

/**
 * What differs between two snapshots: `<tab>!<address>` for a cell's contents, with
 * ` (format)` for its format or other settings, and `<tab>: <part>` for a tab's layout.
 */
export function changes(before: Snapshot, after: Snapshot): string[] {
  const titles = [...new Set([...before.tabs, ...after.tabs].map((t) => t.title))];
  return titles.flatMap((title) => {
    const a = before.tabs.find((t) => t.title === title);
    const b = after.tabs.find((t) => t.title === title);
    if (!a || !b) return [`${title}: tab`];
    const layout = (['sheetId', 'grid', 'tables', 'merges', 'charts', 'conditionalFormats', 'filters', 'protectedRanges'] as const).filter((part) => !same(a[part], b[part]));
    return [
      ...layout.map((part) => `${title}: ${part}`),
      ...changedCells(a, b).map(({ at, contents }) => `${title}!${at}${contents ? '' : ' (format)'}`),
    ];
  });
}

/** The cells that differ, by row and column; `contents` is whether what is typed there does. */
function changedCells(a: TabState, b: TabState): { at: string; contents: boolean }[] {
  return [...new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])]
    .filter((at) => !same(a.cells[at], b.cells[at]))
    .toSorted((x, y) => rowOf(x) - rowOf(y) || columnOf(x) - columnOf(y))
    .map((at) => ({ at, contents: !same(a.cells[at]?.userEnteredValue, b.cells[at]?.userEnteredValue) }));
}

const extraMarkers = (before: Snapshot, now: Snapshot): Marker[] => now.markers.filter((m) => !before.markers.includes(m));

/** What still has to be undone: `changes`, and Markers, by their number only. */
function leftovers(before: Snapshot, now: Snapshot): string[] {
  const { length } = extraMarkers(before, now);
  return [...changes(before, now), ...(length > 0 ? [`Markers: ${length}`] : [])];
}

/** The requests that take out tabs a test added; any other new tab is the player's. */
const extraTabRequests = (before: Snapshot, now: Snapshot): object[] =>
  now.tabs
    .filter((t) => t.title.startsWith(EXTRA_TAB) && !before.tabs.some((was) => was.sheetId === t.sheetId))
    .map(({ sheetId }) => ({ deleteSheet: { sheetId } }));

/**
 * The requests that take out rows the tabs didn't have. An append to a table that is full
 * puts a whole new row in the tab, below the table, which also stretches the charts' ranges;
 * taking a row out there undoes both. Anything left in the wrong place is a cell to restore.
 */
function extraRowRequests(before: Snapshot, now: Snapshot): object[] {
  return before.tabs.flatMap((was) => {
    const rows = was.grid.rowCount ?? 0;
    const extra = (now.tabs.find((t) => t.sheetId === was.sheetId)?.grid.rowCount ?? 0) - rows;
    if (extra <= 0) return [];
    const startIndex = was.tables[0]?.range.endRowIndex ?? rows;
    return [
      { deleteDimension: { range: { sheetId: was.sheetId, dimension: 'ROWS', startIndex, endIndex: startIndex + extra } } },
    ];
  });
}

/** The requests that put the cells and tables of `now` back as they were `before`. */
function undoRequests(before: Snapshot, now: Snapshot): object[] {
  return before.tabs.flatMap((was) => {
    const is = now.tabs.find((t) => t.sheetId === was.sheetId);
    if (!is) return [];
    const tables = was.tables.filter((t) => !same(t.range, is.tables.find((n) => n.tableId === t.tableId)?.range));
    return [
      ...tables.map(({ tableId, range }) => ({ updateTable: { table: { tableId, range }, fields: 'range' } })),
      // The format by itself, and last: a value written to a typed column of a table brings a
      // format along, even over one cleared in the same request.
      ...changedCells(was, is).flatMap(({ at, contents }) =>
        [...(contents ? ['userEnteredValue'] : []), 'dataValidation,note', 'userEnteredFormat'].map((fields) => ({
          updateCells: {
            start: { sheetId: was.sheetId, rowIndex: rowOf(at) - 1, columnIndex: columnOf(at) },
            rows: [{ values: [was.cells[at] ?? {}] }],
            fields,
          },
        })),
      ),
    ];
  });
}

function toSnapshot(found: unknown): Snapshot {
  interface Found {
    properties: { sheetId?: number; title: string; gridProperties: TabState['grid'] };
    tables?: TabState['tables'];
    merges?: object[];
    charts?: object[];
    conditionalFormats?: object[];
    basicFilter?: object;
    filterViews?: object[];
    protectedRanges?: object[];
    data?: { rowData?: { values?: CellState[] }[] }[];
  }
  const { sheets, developerMetadata = [] } = found as {
    sheets: Found[];
    developerMetadata?: { metadataId: number; metadataKey?: string }[];
  };
  const markers = developerMetadata.filter((m) => m.metadataKey === MARKER_KEY).map((m) => m.metadataId);
  const tabs = sheets.map(({ properties, tables = [], merges = [], charts = [], conditionalFormats = [], basicFilter, filterViews = [], protectedRanges = [], data }) => {
    const cells: Record<string, CellState> = {};
    (data?.[0]?.rowData ?? []).forEach(({ values = [] }, row) =>
      values.forEach((c, column) => {
        const kept = Object.fromEntries(CELL_FIELDS.flatMap((f) => (c[f] === undefined ? [] : [[f, c[f]]])));
        if (Object.keys(kept).length > 0) cells[`${String.fromCharCode(65 + column)}${row + 1}`] = kept;
      }),
    );
    return { sheetId: properties.sheetId ?? 0, title: properties.title, grid: properties.gridProperties, tables, merges, charts, conditionalFormats, filters: [...(basicFilter ? [basicFilter] : []), ...filterViews], protectedRanges, cells };
  });
  return { tabs, markers };
}

/** Row counts and a hash of everything typed, formulas included. */
function describe(state: Snapshot): string {
  const typed = state.tabs.map((t) => [
    t.title,
    Object.entries(t.cells).flatMap(([at, c]) => (c.userEnteredValue ? [[at, c.userEnteredValue]] : [])),
  ]);
  const rows = (tab: Tab) => {
    const cells = state.tabs.find((t) => t.title === TABS[tab])?.cells ?? {};
    return Object.entries(cells).filter(([at, c]) => /^A\d+$/.test(at) && at !== 'A1' && c.userEnteredValue).length;
  };
  const count = (part: 'conditionalFormats' | 'filters' | 'protectedRanges') => state.tabs.reduce((sum, t) => sum + t[part].length, 0);
  const layout = `${count('conditionalFormats')} conditional formats, ${count('filters')} filters, ${count('protectedRanges')} protected ranges`;
  return `${rows('sessions')} Session rows, ${rows('transfers')} Transfer rows, ${layout}, typed cells and formulas ${hash(canonical(typed))}, everything ${hash(canonical(state))}`;
}

const rowOf = (at: string): number => Number(at.slice(1));
const columnOf = (at: string): number => at.charCodeAt(0) - 65;
const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** JSON with every object's keys in order, so equal things give equal text. */
const canonical = (thing: unknown): string =>
  JSON.stringify(thing, (_, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  ) ?? '';

/** Whole and on the disk before it has its name: a run may be killed at any moment. */
function writeRecord(file: string, snapshot: Snapshot): void {
  const partial = `${file}.partial`;
  rmSync(partial, { force: true });
  const fd = openSync(partial, 'wx', 0o600);
  writeFileSync(fd, JSON.stringify(snapshot));
  fsyncSync(fd);
  closeSync(fd);
  renameSync(partial, file);
}

function readRecord(file: string): Snapshot {
  try {
    const record = JSON.parse(readFileSync(file, 'utf8')) as Partial<Snapshot>;
    // A record from before there were Markers has none.
    if (Array.isArray(record.tabs)) return { markers: [], ...record } as Snapshot;
  } catch {
    // Said below. The parser's own message would quote the record.
  }
  throw new SafeError(
    `the undo record ${file} is damaged, so what an earlier run left in the test copy can't be undone from it. ` +
      'In Google Sheets, put the copy back with File > Version history, to the version before that run. Then delete the record and run the tests again.',
  );
}

/**
 * One run at a time. The lock is a Linux abstract socket: the kernel drops it when the
 * process ends, however it ends, so a killed run never leaves one behind.
 */
async function takeLock(name: string): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.on('error', (err: NodeJS.ErrnoException) =>
      reject(err.code === 'EADDRINUSE' ? new SafeError('another run of these tests is using the test copy; wait for it to end') : err),
    );
    server.listen(`\0poker-logger-google-tests-${hash(name)}`, resolve);
  });
  server.unref();
  return server;
}

/**
 * Google allows 60 reads and 60 writes a minute. The calls are remembered between runs,
 * so two runs in a row count together.
 */
function callCounter(file: string) {
  const ROOM_FOR = 45;
  const MINUTE = 60_000;
  let calls: { kind: 'read' | 'write'; at: number }[] = [];
  try {
    calls = JSON.parse(readFileSync(file, 'utf8')) as typeof calls;
  } catch {
    // No earlier run, or one cut short while it wrote this: start from nothing.
  }
  const save = () => {
    writeFileSync(file, JSON.stringify(calls), { mode: 0o600 });
  };
  return {
    count(kind: 'read' | 'write') {
      calls.push({ kind, at: Date.now() });
    },
    async waitForRoom() {
      calls = calls.filter((c) => c.at > Date.now() - MINUTE);
      save();
      const waits = (['read', 'write'] as const).map((kind) => {
        const blocking = calls.filter((c) => c.kind === kind).at(-ROOM_FOR);
        return blocking ? blocking.at + MINUTE - Date.now() : 0;
      });
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, ...waits)));
    },
    save,
  };
}
