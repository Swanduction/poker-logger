// The player's real sheet, through Google's Sheets API: which tabs, columns and formulas
// there are, and how a row is read, added and corrected. google-api.ts does the talking.
//
// A row is added after the last one that has anything typed in it. The typed cells, the
// formulas and the formats go in one batchUpdate, which Google applies whole or not at
// all. Google shifts the formulas itself (a formula paste, as Ctrl+C and Ctrl+Shift+V
// would): its docs don't say that a table fills them in for rows added through the API.
//
// Another editor can still change the sheet in the moment between this module's read and
// its write. A Session that extends the table is appended, so it can't land on somebody's
// new row, and the answer to every add is checked for the values it wrote, unless only its
// Marker tells that it landed. A row filled in place (a Transfer, an edit, a Session in a
// free row of the table) could overwrite what was typed there in that moment: Google has no
// write that depends on what a cell holds.
//
// After a write with no answer that moment lasts until Google has applied it or given up,
// some three minutes. The server lets no other add or edit begin meanwhile. A row that lands
// so late is still whole, formulas included, since they go in the same batchUpdate. But a
// Session appended below a row the player typed in those minutes gets its formulas in the
// place that was free when the app looked, not beside its values, and a Transfer
// or edit goes over what was typed in its place, as above.
import { createGoogleApi, ReadRefused, type Get, type GoogleApiOptions } from './google-api.ts';
import {
  SheetError,
  TABS,
  type AddOptions,
  type AddOutcome,
  type EditOutcome,
  type ResultsSheet,
  type SheetContents,
  type Tab,
  type WriteOptions,
} from './index.ts';
import { isBlank, readable, rowRules, unreadable, type RawCell, type RawRow, type RowRules } from './rows.ts';

/** The Google Sheets table that holds the Sessions. */
const TABLE = 'Sessions';
/** The label beside the smoothing rate, in the summary block. */
const RATE_LABEL = 'EWMA Smoothing Rate';
const SUMMARY = `'${TABS.sessions}'!J:K`;

/** How many columns are typed, from A. */
const TYPED = { sessions: 3, transfers: 2 } as const satisfies Record<Tab, number>;
/** The typed columns, as a range of the whole tab. */
const TYPED_RANGE = {
  sessions: `'${TABS.sessions}'!A:C`,
  transfers: `'${TABS.transfers}'!A:B`,
} as const satisfies Record<Tab, string>;
/** The table's columns: the typed ones, then the formulas, D to I. */
const TABLE_RANGE = `'${TABS.sessions}'!A:I`;
const TABLE_COLUMNS = 9;
/** Row 1 of each tab over the typed columns, from A: the only sign of which column is which. */
const HEADERS = {
  sessions: ['Date', 'Duration (hrs)', 'Amount'],
  transfers: ['Date', 'Amount'],
} as const satisfies Record<Tab, readonly string[]>;

// The parts of Google's answers used here. Google leaves out whatever is empty or zero.
interface CellValue {
  numberValue?: number;
  stringValue?: string;
  boolValue?: boolean;
  errorValue?: { type?: string };
  formulaValue?: string;
}
interface Cell {
  effectiveValue?: CellValue;
  userEnteredValue?: CellValue;
}
interface GridData {
  startColumn?: number;
  rowData?: { values?: Cell[] }[];
}
interface GoogleTab {
  properties: { sheetId?: number; title: string; gridProperties?: { rowCount?: number } };
  tables?: { tableId: string; name: string; range: { startColumnIndex?: number; endRowIndex?: number } }[];
  data?: GridData[];
}

export function createGoogleSheet(options: GoogleApiOptions): ResultsSheet {
  const api = createGoogleApi(options);

  /** Adds `value` after the tab's last row, unless a matching row exists. */
  async function add<T extends object>(
    tab: Tab,
    rules: RowRules<T>,
    value: T,
    { addAnyway = false, signal, marker, forget }: AddOptions = {},
  ): Promise<AddOutcome<T>> {
    const plan = await api.reading(async (get) => {
      const found =
        tab === 'sessions'
          ? await readTab(get, tab, TABLE_RANGE, 'properties(sheetId,title),tables(tableId,name,range),data.rowData.values(effectiveValue,userEnteredValue)')
          : await readTab(get, tab, TYPED_RANGE[tab], 'properties(sheetId,title,gridProperties.rowCount),data.rowData.values.effectiveValue');
      const rows = typedRows(tab, found);
      checkHeaders(tab, rows);
      const matches = addAnyway ? [] : readable(rules, underHeader(rows), 2).filter((r) => rules.same(r, value));
      if (matches.length > 0) return { matches };
      const last = rows.findLastIndex((cells, i) => i > 0 && !isBlank(cells)) + 1 || 1;
      const cells = googleRow(rules.write(value));
      return tab === 'sessions' ? sessionPlan(found, last, cells) : transferPlan(found, last, cells);
    }, signal);
    if ('matches' in plan) return { kind: 'matching', matches: plan.matches };

    const { row, requests } = plan;
    const columns = tab === 'sessions' ? `A${row}:C${row}` : `A${row}:B${row}`;
    const answer = (await api.write(
      { requests, includeSpreadsheetInResponse: true, responseRanges: [`'${TABS[tab]}'!${columns}`] },
      { query: new URLSearchParams({ fields: 'updatedSpreadsheet.sheets(properties.title,data.rowData.values.effectiveValue)' }), marker, forget },
    )) as { updatedSpreadsheet?: { sheets?: GoogleTab[] } } | null;
    // It landed, but the answer with the values is lost: they can't be checked.
    if (answer === null) return { kind: 'added', added: { ...value, row } };

    const landed = answer.updatedSpreadsheet?.sheets?.find((s) => s.properties.title === TABS[tab]);
    const reading = rules.read(landed ? (typedRows(tab, landed)[0] ?? []) : []);
    if (reading.kind !== 'readable' || !rules.same(reading.value, value)) {
      throw new SheetError(
        'outcome-unknown',
        `The sheet changed while this was being saved. Check the last rows of ${TABS[tab]}.`,
      );
    }
    return { kind: 'added', added: { ...value, row } };
  }

  /**
   * Turns row `row` from `expected` into `to`, if it still holds `expected`. Only the cells
   * of fields that differ are written: a typed cell may hold a formula of the player's,
   * such as =500-120, which must outlive a correction of the field beside it.
   */
  async function edit<T extends object>(
    tab: Tab,
    rules: RowRules<T>,
    row: number,
    expected: T,
    to: T,
    { signal, marker, forget }: WriteOptions = {},
  ): Promise<EditOutcome<T>> {
    const { sheetId, now } = await api.reading(async (get) => {
      // The whole column, not the one row: Google refuses a range past the tab's end.
      const found = await readTab(get, tab, TYPED_RANGE[tab], 'properties(sheetId,title),data.rowData.values.effectiveValue');
      const rows = typedRows(tab, found);
      checkHeaders(tab, rows); // first: under the wrong headers the row says nothing
      return { sheetId: idOf(found), now: readable(rules, underHeader(rows), 2).find((r) => r.row === row) ?? null };
    }, signal);
    if (now === null || !rules.same(now, expected)) return { kind: 'changed', now };
    const [was, will] = [rules.write(expected), rules.write(to)];
    const requests = googleRow(will).flatMap((cell, column) =>
      will[column] === was[column] ? [] : [writeCells(sheetId, row, [cell], column)],
    );
    if (requests.length > 0) await api.write({ requests }, { marker, forget });
    return { kind: 'edited', edited: { ...to, row } };
  }

  return {
    madeUp: false,
    landed: api.landed,
    read: () =>
      api.reading(async (get) => {
        const tabs = await readTabs(
          get,
          [TYPED_RANGE.sessions, SUMMARY, TYPED_RANGE.transfers],
          'properties.title,data(startColumn,rowData.values.effectiveValue)',
        );
        const sessions = tabNamed(tabs, 'sessions');
        const transfers = tabNamed(tabs, 'transfers');
        const sessionRows = typedRows('sessions', sessions);
        const transferRows = typedRows('transfers', transfers);
        checkHeaders('sessions', sessionRows);
        checkHeaders('transfers', transferRows);
        return {
          sessions: readable(rowRules.sessions, underHeader(sessionRows), 2),
          transfers: readable(rowRules.transfers, underHeader(transferRows), 2),
          smoothingRate: smoothingRate(sessions),
          unreadableRows: [...unreadable('sessions', underHeader(sessionRows), 2), ...unreadable('transfers', underHeader(transferRows), 2)],
        } satisfies SheetContents;
      }),
    addSession: (session, addOptions) => add('sessions', rowRules.sessions, session, addOptions),
    addTransfer: (transfer, addOptions) => add('transfers', rowRules.transfers, transfer, addOptions),
    editSession: (row, expected, to, how) => edit('sessions', rowRules.sessions, row, expected, to, how),
    editTransfer: (row, expected, to, how) => edit('transfers', rowRules.transfers, row, expected, to, how),
  };
}

// Reading

/** The named ranges, in one request; `fields` says which parts of each tab. */
async function readTabs(get: Get, ranges: string[], fields: string): Promise<GoogleTab[]> {
  const query = new URLSearchParams([...ranges.map((r) => ['ranges', r]), ['fields', `sheets(${fields})`]]);
  try {
    return ((await get(query)) as { sheets?: GoogleTab[] }).sheets ?? [];
  } catch (err) {
    // Google answers 400 "Unable to parse range: 'Name'!A:C" for a tab that isn't there.
    if (err instanceof ReadRefused && err.status === 400) {
      const missing = (['sessions', 'transfers'] as const).find((tab) => err.reason.includes(TABS[tab]));
      if (missing) throw noTab(missing);
    }
    throw err;
  }
}

const readTab = async (get: Get, tab: Tab, range: string, fields: string): Promise<GoogleTab> =>
  tabNamed(await readTabs(get, [range], fields), tab);

function tabNamed(tabs: GoogleTab[], tab: Tab): GoogleTab {
  const found = tabs.find((t) => t.properties.title === TABS[tab]);
  if (!found) throw noTab(tab);
  return found;
}

const noTab = (tab: Tab) => wrongSheet(`The sheet has no tab named "${TABS[tab]}". Give the tab that name again.`);

/** The sheet lacks what every read needs: it was changed, or it isn't the player's poker sheet. */
const wrongSheet = (message: string) => new SheetError('did-not-happen', message, null, { ofSheet: true });

const idOf = (tab: GoogleTab): number => tab.properties.sheetId ?? 0;

/** Each row's typed cells from the top of what was read, the date as text. */
function typedRows(tab: Tab, { data = [] }: GoogleTab): RawCell[][] {
  const fromA = data.find((d) => (d.startColumn ?? 0) === 0);
  return (fromA?.rowData ?? []).map(({ values = [] }) =>
    Array.from({ length: TYPED[tab] }, (_, column) => {
      const cell = rawCell(values[column]);
      return column === 0 && typeof cell === 'number' ? dateOfSerial(cell) : cell;
    }),
  );
}

/** The tab's rows from row 2 on, given those from row 1. */
const underHeader = (rows: RawCell[][]): RawCell[][] => rows.slice(1);

function rawCell(cell: Cell | undefined): RawCell {
  const value = cell?.effectiveValue;
  if (value === undefined) return null;
  // A true, a false or an error isn't a number, a date or blank: as text, it is named so.
  return value.numberValue ?? value.stringValue ?? String(value.boolValue ?? value.errorValue?.type ?? 'error');
}

/** Refuses to read or write under headers that say the typed columns aren't where they were. */
function checkHeaders(tab: Tab, [headers = []]: RawRow[]): void {
  if (HEADERS[tab].every((header, i) => String(headers[i] ?? '').trim() === header)) return;
  const places = HEADERS[tab].map((header, i) => `"${header}" in column ${'ABC'[i]}`);
  throw wrongSheet(
    `Row 1 of "${TABS[tab]}" must have ${places.slice(0, -1).join(', ')} and ${places.at(-1)}. Put the columns or their headers back.`,
  );
}

/** The rate beside its label in J and K, wherever in the block that is. */
function smoothingRate({ data = [] }: GoogleTab): number {
  const block = data.find((d) => d.startColumn === 9)?.rowData ?? [];
  const row = block.find(({ values }) => values?.[0]?.effectiveValue?.stringValue?.trim() === RATE_LABEL);
  if (!row) {
    throw wrongSheet(`"${TABS.sessions}" has no cell labelled "${RATE_LABEL}" in column J. Put the label back beside the rate.`);
  }
  const rate = row.values?.[1]?.effectiveValue?.numberValue;
  if (rate === undefined || !(rate > 0 && rate < 1)) {
    throw wrongSheet(`The cell beside "${RATE_LABEL}" in "${TABS.sessions}" must hold a number between 0 and 1.`);
  }
  return rate;
}

// Writing

interface Plan {
  /** Where the new row goes. */
  row: number;
  requests: object[];
}

/** Adds a Session after row `last`, the table's last with anything typed in it. */
function sessionPlan(tab: GoogleTab, last: number, cells: Cell[]): Plan {
  const table = tab.tables?.find((t) => t.name === TABLE);
  if (!table) {
    throw new SheetError(
      'did-not-happen',
      `"${TABS.sessions}" has no table named "${TABLE}". Give the table that name again.`,
    );
  }
  if ((table.range.startColumnIndex ?? 0) !== 0) {
    throw new SheetError(
      'did-not-happen',
      `The "${TABLE}" table in "${TABS.sessions}" must start in column A. Take out the column to the left of it.`,
    );
  }
  const end = table.range.endRowIndex ?? 0;
  if (last > end) {
    throw new SheetError(
      'did-not-happen',
      `Row ${last} of "${TABS.sessions}" is below the "${TABLE}" table. Extend the table over it.`,
    );
  }
  const rows = tab.data?.[0]?.rowData ?? [];
  const source = rows.slice(0, last).findLastIndex(({ values = [] }) => hasFormulas(values)) + 1;
  if (source === 0) {
    throw new SheetError(
      'did-not-happen',
      `No Session in "${TABS.sessions}" has a formula in each of D to I for the new row to copy.`,
    );
  }
  const row = last + 1;
  const sheetId = idOf(tab);
  return {
    row,
    requests: [
      // A row left free inside the table is filled in place. An append would skip one that
      // still holds its formulas. The append needs the sheetId too, though Google's docs say
      // tableId is enough: without the sheetId the table grows, but the values overwrite a row of the
      // tab whose ID is 0.
      row <= end
        ? writeCells(sheetId, row, cells)
        : { appendCells: { sheetId, tableId: table.tableId, rows: [{ values: cells }], fields: 'userEnteredValue' } },
      paste('PASTE_FORMULA', sheetId, source, row, TYPED.sessions, TABLE_COLUMNS),
      paste('PASTE_FORMAT', sheetId, source, row, 0, TABLE_COLUMNS),
    ],
  };
}

const hasFormulas = (values: Cell[]): boolean =>
  Array.from({ length: TABLE_COLUMNS - TYPED.sessions }, (_, i) => values[TYPED.sessions + i]).every(
    (cell) => cell?.userEnteredValue?.formulaValue !== undefined,
  );

/**
 * Adds a Transfer after row `last`. The tab isn't a table, and an append would go below
 * the block beside it, so the cells are written in place.
 */
function transferPlan(tab: GoogleTab, last: number, cells: Cell[]): Plan {
  const row = last + 1;
  const sheetId = idOf(tab);
  const missing = row - (tab.properties.gridProperties?.rowCount ?? row);
  return {
    row,
    requests: [
      ...(missing > 0 ? [{ appendDimension: { sheetId, dimension: 'ROWS', length: missing } }] : []),
      writeCells(sheetId, row, cells),
      last > 1
        ? paste('PASTE_FORMAT', sheetId, last, row, 0, TYPED.transfers)
        : { // The header is no format to copy, so the first Transfer gets the sheet's own for a date and for money.
            updateCells: {
              start: { sheetId, rowIndex: row - 1, columnIndex: 0 },
              rows: [{ values: ['DATE', 'CURRENCY'].map((type) => ({ userEnteredFormat: { numberFormat: { type } } })) }],
              fields: 'userEnteredFormat.numberFormat',
            },
          },
    ],
  };
}

/** Writes values from `column` (A is 0) of `row` on, and leaves formats and other cells alone. */
const writeCells = (sheetId: number, row: number, cells: Cell[], column = 0) => ({
  updateCells: {
    start: { sheetId, rowIndex: row - 1, columnIndex: column },
    rows: [{ values: cells }],
    fields: 'userEnteredValue',
  },
});

/** Copies columns `from` up to but not including `to` (A is 0) of one row to another. */
function paste(pasteType: string, sheetId: number, source: number, row: number, from: number, to: number) {
  const cells = (at: number) => ({
    sheetId,
    startRowIndex: at - 1,
    endRowIndex: at,
    startColumnIndex: from,
    endColumnIndex: to,
  });
  return { copyPaste: { source: cells(source), destination: cells(row), pasteType } };
}

const googleRow = ([date, ...numbers]: RawRow): Cell[] =>
  [serialOfDate(date as string), ...(numbers as number[])].map((numberValue) => ({ userEnteredValue: { numberValue } }));

// Google keeps a date as the days since 1899-12-30, with no time zone. The sums are in
// UTC, so this PC's time zone can't move one.
const DAY = 86_400_000;
const DAY_ZERO = Date.UTC(1899, 11, 30);

const serialOfDate = (date: string): number => (Date.parse(`${date}T00:00:00Z`) - DAY_ZERO) / DAY;

/** `YYYY-MM-DD`; a number too far off to be a four-digit year comes back as its digits. */
function dateOfSerial(serial: number): string {
  const time = DAY_ZERO + Math.floor(serial) * DAY;
  const year = Number.isNaN(new Date(time).getTime()) ? NaN : new Date(time).getUTCFullYear();
  return year >= 0 && year <= 9999 ? new Date(time).toISOString().slice(0, 10) : String(serial);
}
