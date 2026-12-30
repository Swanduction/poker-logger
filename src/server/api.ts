// The HTTP API under /api: joins the sheet to the page. It keeps no copy of the sheet;
// every request reads it afresh.
//
// Writes are done one at a time, each once: writes.ts says how.
//
// Every error is an ErrorBody. A failing sheet answers 500, never 502, 503 or 504:
// those come only from Tailscale, and mean this PC's server can't be reached.
import { Hono, type Context } from 'hono';
import {
  checkSession,
  checkTransfer,
  dateAt,
  isForMadeUp,
  type Checked,
  type EntryFault,
  type Given,
} from '../entries/index.ts';
import {
  newMarker,
  SheetError,
  type AddOptions,
  type AddOutcome,
  type CalendarDate,
  type EditOutcome,
  type InRow,
  type ResultsSheet,
  type WriteOptions,
} from '../sheet/index.ts';
import { isCalendarDate, rowRules } from '../sheet/rows.ts';
import { calculateStats, inDateOrder, type Period } from '../stats/index.ts';
import type { AddBody, EditBody, ErrorBody, ErrorKind, ForSheet, OneSend, ResultsAnswer } from './answers.ts';
import { eachOnce, inTurn } from './writes.ts';

export interface ApiOptions {
  sheet: ResultsSheet;
  now: () => Date;
}

/** How entries of one kind are checked, compared, and reached in the sheet. */
interface EntryHandling<T> {
  check(given: Given<T>, latest: CalendarDate): Checked<T>;
  same(a: T, b: T): boolean;
  add(value: T, options: AddOptions): Promise<AddOutcome<T>>;
  edit(row: number, expected: T, to: T, options: WriteOptions): Promise<EditOutcome<T>>;
  /** The kind's readable rows, read afresh. */
  rows(): Promise<InRow<T>[]>;
}

export function createApi({ sheet, now }: ApiOptions): Hono {
  const api = new Hono();
  const { madeUp } = sheet;
  const errorBody = (kind: ErrorKind, error: string): ErrorBody => ({ kind, error, madeUp });

  api.use(async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
  });

  api.onError((err, c) => {
    if (err instanceof BadRequest) return c.json(errorBody('bad-request', err.message), 400);
    if (err instanceof InvalidEntry) {
      return c.json({ ...errorBody('invalid-entry', err.message), faults: err.faults }, 400);
    }
    if (err instanceof OtherSheet) return c.json(errorBody('other-sheet', err.message), 409);
    if (err instanceof SheetError) {
      console.error(`poker-logger: ${c.req.method} ${c.req.path}: ${err.message}`);
      const kind = err.failure === 'did-not-happen' ? 'sheet-failed' : 'outcome-unknown';
      return c.json(errorBody(kind, err.message), 500);
    }
    console.error(err);
    return c.json(errorBody('server-failed', 'Something went wrong in the app’s server.'), 500);
  });

  api.get('/results', async (c) => {
    const period = readPeriod(c.req.query('from'), c.req.query('to'));
    const { smoothingRate, ...contents } = await sheet.read();
    const sessions = inDateOrder(contents.sessions);
    const answer: ResultsAnswer = {
      ...contents,
      sessions,
      stats: calculateStats({ ...contents, sessions, smoothingRate }, period),
      madeUp,
    };
    return c.json(answer);
  });

  /** Lets an add or edit through only when it is for this sheet. */
  const requireThisSheet = (given: Given<ForSheet>): void => {
    if (isForMadeUp(given.madeUp) !== madeUp) throw new OtherSheet(madeUp, given.madeUp !== undefined);
  };

  const takeTurn = inTurn();
  const once = eachOnce();

  /**
   * Answers an add or edit with what `work` gives for its body. The same request again gets
   * the same answer. "The same" is to the letter, so no two entries share one, whatever
   * their IDs. One without an ID, as from a page older than IDs, is always done.
   */
  async function answerOnce<B extends object>(c: Context, work: (body: B) => Promise<object>): Promise<Response> {
    const body = await readObject<B & Given<OneSend>>(c);
    const outcome =
      typeof body.sendId === 'string'
        ? await once([c.req.method, c.req.path, await c.req.text()].join('\n'), () => work(body))
        : await work(body);
    return c.json(outcome);
  }

  function routes<T>(path: string, kind: EntryHandling<T>): void {
    /** The entry in `given`, or an InvalidEntry thrown. */
    const valid = (given: Given<T>): T => {
      const result = kind.check(given, dayAfter(now()));
      if (!result.ok) throw new InvalidEntry(result.faults);
      return result.value;
    };

    api.post(path, (c) =>
      answerOnce<Given<AddBody<T>>>(c, async (body) => {
        requireThisSheet(body);
        const value = valid(body);
        return takeTurn((signal) => kind.add(value, { addAnyway: body.addAnyway === true, signal, marker: newMarker() }));
      }),
    );

    api.put(`${path}/:row{[0-9]+}`, (c) =>
      answerOnce<Given<EditBody<T>>>(c, async (body) => {
        const row = Number(c.req.param('row'));
        if (!isObject(body.expected) || !isObject(body.to)) {
          throw new BadRequest('An edit needs the values the row held, and the new ones.');
        }
        requireThisSheet(body);
        // Only ever compared with the row, so values that make no sense just don't match.
        const expected = body.expected as T;
        const to = valid(body.to as Given<T>);
        return takeTurn((signal) => edit(kind, row, expected, to, { signal, marker: newMarker() }));
      }),
    );
  }

  routes('/sessions', {
    check: checkSession,
    same: rowRules.sessions.same,
    add: (value, options) => sheet.addSession(value, options),
    edit: (row, expected, to, options) => sheet.editSession(row, expected, to, options),
    rows: async () => (await sheet.read()).sessions,
  });
  routes('/transfers', {
    check: checkTransfer,
    same: rowRules.transfers.same,
    add: (value, options) => sheet.addTransfer(value, options),
    edit: (row, expected, to, options) => sheet.editTransfer(row, expected, to, options),
    rows: async () => (await sheet.read()).transfers,
  });

  api.all('*', (c) => c.json(errorBody('not-found', 'There is nothing at this address.'), 404));

  return api;
}

/** A request that makes no sense. `message` is for the player. */
class BadRequest extends Error {}

/** An entry for made-up data sent to the player's own sheet, or the other way round. */
class OtherSheet extends Error {
  /** `madeUp` is what this sheet holds, and `said` whether the entry said which it is for. */
  constructor(madeUp: boolean, said: boolean) {
    super(
      !said
        ? 'Nothing was written: the app had not loaded when this entry was saved, so it does not say which sheet it is for.'
        : madeUp
          ? 'Nothing was written: this entry is for your own sheet, and the app shows made-up data now.'
          : 'Nothing was written: this entry was made before the app showed your own sheet. Discard it, and enter it again if it is real.',
    );
  }
}

/** An entry that can't be saved as it is. */
class InvalidEntry extends Error {
  readonly faults: EntryFault[];

  constructor(faults: EntryFault[]) {
    super(faults.map(({ message }) => message).join(' '));
    this.faults = faults;
  }
}

/**
 * Edits a row, except that nothing is written when it already holds `to`: an edit that
 * changes nothing, or one that landed before though its answer was lost.
 */
async function edit<T>(kind: EntryHandling<T>, row: number, expected: T, to: T, options: WriteOptions): Promise<EditOutcome<T>> {
  const outcome: EditOutcome<T> = kind.same(expected, to)
    ? { kind: 'changed', now: (await kind.rows()).find((r) => r.row === row) ?? null }
    : await kind.edit(row, expected, to, options);
  return outcome.kind === 'changed' && outcome.now !== null && kind.same(outcome.now, to)
    ? { kind: 'edited', edited: outcome.now }
    : outcome;
}

/** The date after `moment`'s, by the server's own time zone: the latest it can be on the phone. */
const dayAfter = (moment: Date): CalendarDate =>
  dateAt(new Date(moment.getFullYear(), moment.getMonth(), moment.getDate() + 1));

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request's JSON object, its fields not yet checked. */
async function readObject<T extends object>(c: Context): Promise<T> {
  const body: unknown = await c.req.json().catch(() => null);
  if (!isObject(body)) throw new BadRequest('The request holds nothing to save.');
  return body as T;
}

function readPeriod(from: string | undefined, to: string | undefined): Period {
  for (const date of [from, to]) {
    if (date !== undefined && !isCalendarDate(date)) {
      throw new BadRequest('A period needs real dates, written like 2026-01-31.');
    }
  }
  if (from !== undefined && to !== undefined && to < from) {
    throw new BadRequest('The period ends before it starts.');
  }
  return { from: from ?? null, to: to ?? null };
}
