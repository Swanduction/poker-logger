// A stand-in for Google's server, for the fast tests of src/sheet/google.ts: it answers
// the sign-in, reads and batchUpdates a spreadsheet kept in memory, and fails when told
// to. It is handed over as `fetch`, so no test here reaches the network.
//
// It knows only the requests the app and the test-copy harness send. How Google really
// answers them is proved by `pnpm test:google`; a formula here is copied and shifted, but
// its value is always 1.
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServiceAccount } from '../src/server/service-account.ts';
import type { TokenSource } from '../src/sheet/google-api.ts';
import type { RawRow } from '../src/sheet/rows.ts';
import { cell, type TypedCell } from './google-cell.ts';
import { tempDir } from './temp-dir.ts';

export const SHEET_ID = 'made-up-sheet-id';
export const ACCOUNT = 'robot@made-up.example';

interface Range {
  sheetId?: number;
  startRowIndex?: number;
  endRowIndex?: number;
  startColumnIndex?: number;
  endColumnIndex?: number;
}
export interface StandInTab {
  sheetId: number;
  title: string;
  rowCount: number;
  /** Rows from row 1, cells from column A. */
  cells: (TypedCell | undefined)[][];
  table?: { tableId: string; name: string; range: Range };
  conditionalFormats?: object[];
}

/** Which request a failure is aimed at. */
export type StandInCall = 'sign-in' | 'read' | 'write';
/**
 * How it fails: an HTTP status, a connection lost before the answer or in the middle of
 * it, no answer until it is cut off, or no answer even then. `slow` answers after so many
 * milliseconds, with `status` if given. `lands` is a write that Google applies after so many
 * milliseconds, whatever became of the request: it is never answered, or at once with a lost
 * connection or an HTTP status. `repeated` is a write that Google applied, but whose answer was
 * lost, so that the browser sent it again: the repeat ends in this status, or in what Google
 * says to it. `says` is a 200 with this as its JSON.
 */
export type StandInFailure =
  | number
  | 'lost'
  | 'lost-midway'
  | 'silent'
  | 'deaf'
  | { slow: number; status?: number }
  | { lands: number; answer: 'never' | 'lost' | number }
  | { repeated: number | 'as Google does' }
  | { says: unknown };

/** What is typed in the first `columns` cells of a row, or in all it has: a formula, a number or a text. */
export const entered = (standIn: StandIn, tab: number, row: number, columns?: number): (string | number | null)[] => {
  const cells = standIn.tabs[tab]!.cells[row - 1] ?? [];
  return Array.from({ length: columns ?? cells.length }, (_, i) => {
    const value = cells[i]?.userEnteredValue;
    return value?.formulaValue ?? value?.numberValue ?? value?.stringValue ?? null;
  });
};

export interface SentRequest {
  call: StandInCall;
  url: URL;
  body: string;
}

export interface StandIn {
  fetch: typeof fetch;
  title: string;
  tabs: StandInTab[];
  /** The spreadsheet's developer metadata. */
  metadata: { metadataId: number; metadataKey: string }[];
  /** Everything sent, in order. */
  sent: SentRequest[];
  /** Fails the next request of this kind; several for one kind are used in order. */
  failNext(call: StandInCall, how: StandInFailure): void;
  /** Runs once, just before the next write is applied: another editor at work. */
  beforeWrite(act: () => void): void;
  /** Runs once, when the next write has been sent: to fail what is asked after it. */
  onceWriteIsSent(act: () => void): void;
}

const formulas = (row: number) => [
  `=C${row}/B${row}`,
  `=E${row - 1}*$K$17+D${row}`,
  `=F${row - 1}+C${row}`,
  `=SUM($B$2:B${row})`,
  `=SUM($C$2:C${row})/G${row}`,
  `=COUNT($C$2:C${row})`,
];

/** A sheet laid out as the player's, holding these rows from row 2 on. */
export function createStandIn(sessions: RawRow[] = [['2025-01-03', 4, 200]], transfers: RawRow[] = [['2025-01-01', 1000]]): StandIn {
  const summary: Record<number, [string, string | number]> = {
    11: ['Net Profit', '=sum(C2:C)'],
    16: ['Total Hours', '=SUM(B2:B)'],
    17: ['EWMA Smoothing Rate', 0.00277],
  };
  const main: StandInTab['cells'] = [
    ['Date', 'Duration (hrs)', 'Amount', 'Win Rate', 'EWMA', 'Running Profit', 'Cumulative Hours', 'WR Last 1000', 'Session WR'].map(cell),
    ...sessions.map((cells, i) => [...cells, ...formulas(i + 2)].map(cell)),
  ];
  for (const [row, pair] of Object.entries(summary)) {
    const cells = (main[Number(row) - 1] ??= []);
    [cells[9], cells[10]] = pair.map(cell);
  }
  const moves: StandInTab['cells'] = [
    [cell('Date'), cell('Amount'), undefined, undefined, cell('Online')],
    ...transfers.map((cells) => cells.map(cell)),
  ];
  for (const row of [2, 3, 4]) {
    const cells = (moves[row - 1] ??= []);
    [cells[4], cells[5]] = [cell(`Site ${row}`), cell(row * 100)];
  }
  const tabs: StandInTab[] = [
    {
      sheetId: 0,
      title: 'Sessions + Summary',
      rowCount: 996,
      cells: main,
      table: {
        tableId: 'table-1',
        name: 'Sessions',
        range: { startRowIndex: 0, endRowIndex: sessions.length + 1, startColumnIndex: 0, endColumnIndex: 9 },
      },
    },
    { sheetId: 7, title: 'ClubWPT Gold', rowCount: 10, cells: [[cell('Date')], [cell('2025-01-01')]] },
    { sheetId: 8, title: 'Withdrawals/Deposits', rowCount: 989, cells: moves },
  ];
  const failures: { call: StandInCall; how: StandInFailure }[] = [];
  let onWrite: (() => void) | undefined;
  let onSent: (() => void) | undefined;

  const tabOf = (id: number | undefined): StandInTab => {
    const tab = tabs.find((t) => t.sheetId === (id ?? 0));
    if (!tab) throw new Error(`the stand-in has no tab ${id}`);
    return tab;
  };

  function put(tab: StandInTab, row: number, column: number, given: TypedCell, fields: string): void {
    if (row >= tab.rowCount) throw new Error(`row ${row + 1} is past the end of ${tab.title}`);
    const next = { ...tab.cells[row]?.[column] };
    for (const field of fields.split(',').map((path) => path.split('.')[0]) as (keyof TypedCell)[]) {
      if (given[field] === undefined) delete next[field];
      else next[field] = given[field] as never;
    }
    // As Google does in a table's typed column: a number put in a cell with no format gets one.
    const inHours = column === 1 && row > 0 && row < (tab.table?.range.endRowIndex ?? 0);
    if (inHours && fields.includes('userEnteredValue') && next.userEnteredValue?.numberValue !== undefined) {
      next.userEnteredFormat ??= { numberFormat: { type: 'NUMBER' } };
    }
    const at = (tab.cells[row] ??= []);
    at[column] = Object.keys(next).length > 0 ? next : undefined;
  }

  /** Applies one request of a batchUpdate. */
  function apply(request: Record<string, any>): void {
    const [kind, r] = Object.entries(request)[0]!;
    switch (kind) {
      case 'appendCells': {
        const tab = tabs.find((t) => t.table?.tableId === r.tableId)!;
        const last = tab.cells.findLastIndex((cells) => (cells ?? []).slice(0, 9).some((c) => c?.userEnteredValue));
        // Google puts a whole new row in the tab for each one the table has no room for.
        tab.rowCount += Math.max(0, last + 1 + r.rows.length - tab.table!.range.endRowIndex!);
        (r.rows as { values: TypedCell[] }[]).forEach(({ values }, i) => {
          // As Google does (proved on the test copy): with no sheetId, the right table grows,
          // but the values land in the tab whose ID is 0.
          values.forEach((c, column) => put(tabOf(r.sheetId), last + 1 + i, column, c, r.fields));
          tab.table!.range.endRowIndex = Math.max(tab.table!.range.endRowIndex!, last + 2 + i);
        });
        return;
      }
      case 'updateCells':
        (r.rows as { values: TypedCell[] }[]).forEach(({ values }, i) =>
          values.forEach((c, j) =>
            put(tabOf(r.start.sheetId), (r.start.rowIndex ?? 0) + i, (r.start.columnIndex ?? 0) + j, c, r.fields),
          ),
        );
        return;
      case 'copyPaste': {
        const { source, destination } = r as { source: Required<Range>; destination: Required<Range> };
        const tab = tabOf(source.sheetId);
        const field = r.pasteType === 'PASTE_FORMAT' ? 'userEnteredFormat' : 'userEnteredValue';
        for (let row = destination.startRowIndex; row < destination.endRowIndex; row++) {
          for (let c = source.startColumnIndex; c < source.endColumnIndex; c++) {
            const from = structuredClone(tab.cells[source.startRowIndex]?.[c] ?? {});
            const formula = from.userEnteredValue?.formulaValue;
            const by = row - source.startRowIndex;
            if (formula) {
              from.userEnteredValue!.formulaValue = formula.replace(/\b([A-Z])(\d+)\b/g, (_, col, n) => `${col}${Number(n) + by}`);
            }
            put(tab, row, c, from, field);
          }
        }
        return;
      }
      case 'updateTable':
        tabs.find((t) => t.table?.tableId === r.table.tableId)!.table!.range = r.table.range;
        return;
      case 'deleteDimension': {
        const tab = tabOf(r.range.sheetId);
        const count = r.range.endIndex - r.range.startIndex;
        tab.cells.splice(r.range.startIndex, count);
        tab.rowCount -= count;
        if (tab.table && tab.table.range.endRowIndex! > r.range.startIndex) tab.table.range.endRowIndex! -= count;
        return;
      }
      case 'moveDimension': {
        const { cells } = tabOf(r.source.sheetId);
        const { startIndex, endIndex } = r.source;
        const moved = cells.splice(startIndex, endIndex - startIndex);
        cells.splice(r.destinationIndex > startIndex ? r.destinationIndex - moved.length : r.destinationIndex, 0, ...moved);
        return;
      }
      case 'createDeveloperMetadata':
        standIn.metadata.push(r.developerMetadata);
        return;
      case 'deleteDeveloperMetadata': {
        const { metadataId } = r.dataFilter.developerMetadataLookup;
        standIn.metadata = standIn.metadata.filter((m) => m.metadataId !== metadataId);
        return;
      }
      case 'deleteSheet':
        tabs.splice(tabs.indexOf(tabOf(r.sheetId)), 1);
        return;
      case 'appendDimension':
        tabOf(r.sheetId).rowCount += r.length;
        return;
      default:
        throw new Error(`the stand-in doesn't know ${kind}`);
    }
  }

  const seen = (c: TypedCell | undefined) =>
    c?.userEnteredValue
      ? { ...c, effectiveValue: c.userEnteredValue.formulaValue ? { numberValue: 1 } : c.userEnteredValue }
      : (c ?? {});

  /** The spreadsheet, cut down to `ranges` when there are any, or what is wrong with them. The field mask is ignored. */
  function show(ranges: string[]): object | string {
    const cut = ranges.map((range) => {
      const [, title, from, first, to, last] = /^'(.*)'!([A-Z])(\d*):([A-Z])(\d*)$/.exec(range)!;
      return { range, title, from: from!.charCodeAt(0) - 65, to: to!.charCodeAt(0) - 64, first: Number(first || 1), last: Number(last || 1e6) };
    });
    const bad = cut.find((c) => !tabs.some((t) => t.title === c.title));
    if (bad) return `Unable to parse range: ${bad.range}`;
    const sheets = tabs.flatMap((tab) => {
      const parts = ranges.length === 0 ? [{ from: 0, to: 26, first: 1, last: 1e6 }] : cut.filter((c) => c.title === tab.title);
      if (parts.length === 0) return [];
      return [
        {
          properties: { sheetId: tab.sheetId, title: tab.title, gridProperties: { rowCount: tab.rowCount } },
          ...(tab.table ? { tables: [tab.table] } : {}),
          ...(tab.conditionalFormats ? { conditionalFormats: tab.conditionalFormats } : {}),
          data: parts.map(({ from, to, first, last }) => ({
            ...(from > 0 ? { startColumn: from } : {}),
            rowData: Array.from(tab.cells.slice(first - 1, last), (cells) => ({
              values: Array.from((cells ?? []).slice(from, to), seen),
            })),
          })),
        },
      ];
    });
    return {
      spreadsheetId: SHEET_ID,
      properties: { title: standIn.title },
      sheets,
      ...(standIn.metadata.length > 0 ? { developerMetadata: standIn.metadata } : {}),
    };
  }

  const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });

  function respond(call: StandInCall, url: URL, body: string): Response {
    if (call === 'sign-in') return answer(200, { access_token: 'made-up-token', expires_in: 3600 });
    if (call === 'read') {
      const shown = show(url.searchParams.getAll('ranges'));
      return typeof shown === 'string' ? answer(400, { error: { code: 400, message: shown } }) : answer(200, shown);
    }
    onWrite?.();
    onWrite = undefined;
    const update = JSON.parse(body);
    // As Google does (proved on the test copy), it refuses the whole batch for an ID in use.
    const ids = (update.requests as Record<string, any>[]).flatMap((r) => r.createDeveloperMetadata?.developerMetadata.metadataId ?? []);
    if (ids.some((id) => standIn.metadata.some((m) => m.metadataId === id))) {
      return answer(400, { error: { code: 400, message: 'developer metadata with that ID already exists' } });
    }
    for (const request of update.requests) apply(request);
    return answer(200, update.includeSpreadsheetInResponse ? { updatedSpreadsheet: show(update.responseRanges) } : {});
  }

  // As Google's refusals do, it quotes what must never reach the player.
  const refusal = (status: number) => answer(status, { error: { code: status, message: `${ACCOUNT} may not open ${SHEET_ID}` } });

  const standIn: StandIn = {
    title: 'TEST made-up history',
    tabs,
    metadata: [],
    sent: [],
    failNext: (call, how) => void failures.push({ call, how }),
    beforeWrite: (act) => {
      onWrite = act;
    },
    onceWriteIsSent: (act) => {
      onSent = act;
    },
    async fetch(input, init) {
      const url = new URL(String(input));
      const call: StandInCall =
        url.hostname === 'oauth2.googleapis.com' ? 'sign-in' : url.pathname.endsWith(':batchUpdate') ? 'write' : 'read';
      const body = String(init?.body ?? '');
      const { signal } = init ?? {};
      signal?.throwIfAborted();
      standIn.sent.push({ call, url, body });
      const at = failures.findIndex((f) => f.call === call);
      const planned = at < 0 ? undefined : failures.splice(at, 1)[0]!.how;
      const lands = typeof planned === 'object' && 'lands' in planned;
      if (lands) setTimeout(() => respond(call, url, body), planned.lands);
      if (call === 'write') {
        onSent?.();
        onSent = undefined;
      }
      if (typeof planned === 'object' && 'says' in planned) return new Response(JSON.stringify(planned.says));
      if (typeof planned === 'object' && 'repeated' in planned) {
        respond(call, url, body);
        return planned.repeated === 'as Google does' ? respond(call, url, body) : refusal(planned.repeated);
      }
      const how = lands ? (planned.answer === 'never' ? 'deaf' : planned.answer) : planned;
      if (typeof how === 'number') return refusal(how);
      if (how === 'lost') throw new TypeError('fetch failed');
      if (how === 'lost-midway') {
        return new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(new TextEncoder().encode('{"sheets":'));
              stream.error(new TypeError('terminated'));
            },
          }),
        );
      }
      if (how !== undefined) {
        await new Promise<void>((resolve, reject) => {
          if (typeof how === 'object') setTimeout(resolve, how.slow);
          if (how !== 'deaf') signal?.addEventListener('abort', () => reject(signal.reason));
        });
        if (typeof how === 'object' && how.status !== undefined) return refusal(how.status);
      }
      return respond(call, url, body);
    },
  };
  return standIn;
}

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/** A key file of the shape Google gives, for nobody's account; removed when the test ends. */
export function madeUpKeyFile(): string {
  const file = join(tempDir(), 'key.json');
  writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: ACCOUNT, private_key: privateKey }));
  return file;
}

/** The sign-in as nobody's account, on the stand-in. */
export const signInOn = (standIn: StandIn, keyFile = madeUpKeyFile()): TokenSource =>
  createServiceAccount({ keyFile, fetch: standIn.fetch });
