// Google's Sheets API over HTTP for one spreadsheet: the time limits of a whole operation,
// when a failed write may still land, and the Markers. The access tokens come from a
// TokenSource. It knows nothing of tabs or columns (google.ts does).
//
// Every call here settles within its limits, whatever Google, the network or the sign-in
// does: a limit rejects by itself, and doesn't wait for the work it cuts off. A write isn't
// cut off: Google may apply it all the same, so its request is left open, to hear when
// it is over.
//
// A Marker is developer metadata on the spreadsheet, with an ID of its own and no value.
// Google refuses a batch that uses an ID already there, and refuses it whole. Deleting an ID
// that isn't there does nothing, which its docs don't say. `pnpm test:google` proves both.
//
// It runs in a browser too, so nothing in this folder may use what only Node has.
import { NoAnswer, Passing, readRequest, refusal, request, TooSlow, twice, within, type Answer } from './google-request.ts';
import { SheetError, type Marker, type MayLand, type WriteOptions } from './index.ts';

/** Milliseconds for all the reading of one operation: every read, sign-in and retry. */
const READING_LIMIT = 16_000;
/** Milliseconds for a write, which is never tried again, and for asking what became of it. */
const WRITE_LIMIT = 15_000;
/**
 * Milliseconds after which a write with no answer can't land any more. Google gives up on a
 * request it has processed for 180 seconds (Sheets API, "Usage limits"); the rest is for
 * its way there. So this isn't certain when a request takes over 20 seconds to reach Google
 * (the connection stops just after sending) and Google is then as slow as it may be. A
 * longer wait would be paid at every save with no answer.
 */
const LANDS_WITHIN = 200_000;

/** Says whose the metadata is; nothing in it is about poker. */
export const MARKER_KEY = 'poker-logger';

/** Where the access tokens come from: whoever signs in to Google. */
export interface TokenSource {
  /**
   * A token that will outlast an operation, asked for before every read. When it rejects, the
   * call ends as `did-not-happen` with its error's message, which is shown to the player, so
   * it may hold no secret. `signal` aborts when nobody waits for it any more.
   */
  token(signal: AbortSignal): Promise<string>;
  /** Google refused this token, so it isn't to be given again. */
  refused(token: string): void;
}

export interface GoogleApiOptions {
  sheetId: string;
  tokens: TokenSource;
  /** Sends the requests. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** GETs the spreadsheet with this query. */
export type Get = (query: URLSearchParams) => Promise<unknown>;

export interface GoogleApi {
  /**
   * Runs all the reading of one operation within READING_LIMIT. Any failure is
   * `did-not-happen`. A request the work makes after the limit isn't sent. `signal` ends it sooner.
   */
  reading<T>(work: (get: Get) => Promise<T>, signal?: AbortSignal): Promise<T>;
  /**
   * POSTs one batchUpdate, which Google applies whole or not at all, together with its Marker
   * and those to forget. It comes after a reading(), whose token it uses. Gives Google's answer, or
   * null when that was a refusal and yet the Marker is in the sheet: then an earlier arrival
   * of this same request was applied.
   *
   * Only Google's own yes says by itself that it is over, or a refusal (4xx) that comes after
   * the limit. A refusal within it may answer the browser's own repeat, so the Marker decides.
   * Until that is known, and after a lost connection, a 5xx or no answer in time, it may
   * still land.
   */
  write(batch: Batch, options?: BatchOptions): Promise<unknown>;
  /** Those of `markers` that are in the sheet, within READING_LIMIT. */
  landed(markers: readonly Marker[]): Promise<Marker[]>;
}

/** The body of a batchUpdate. */
export interface Batch {
  requests: object[];
  includeSpreadsheetInResponse?: boolean;
  responseRanges?: string[];
}

export interface BatchOptions extends Pick<WriteOptions, 'marker' | 'forget'> {
  query?: URLSearchParams;
}

/** Google refused a read; `status` and `reason` say how. `reason` is Google's: never show it. */
export class ReadRefused extends SheetError {
  readonly status: number;
  readonly reason: string;

  constructor(answer: Answer) {
    super('did-not-happen', refusal(answer.status), null, { ofSheet: [400, 403, 404].includes(answer.status) });
    this.status = answer.status;
    this.reason = reasonIn(answer.body);
  }
}

export function createGoogleApi({ sheetId, tokens, fetch: send = fetch }: GoogleApiOptions): GoogleApi {
  const address = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}`;
  /** The last token given, which a write uses; null once Google refused it. */
  let current: string | null = null;

  async function newToken(signal: AbortSignal): Promise<string> {
    try {
      current = await tokens.token(signal);
      return current;
    } catch (err) {
      throw new SheetError('did-not-happen', err instanceof Error ? err.message : 'Signing in to Google failed.');
    }
  }

  function refuse(token: string): void {
    if (current === token) current = null;
    tokens.refused(token);
  }

  async function get(query: URLSearchParams, signal: AbortSignal): Promise<unknown> {
    // A sign-in may have its own second try. Were it inside this one's, it could be sent 4 times.
    let token: string | null = await newToken(signal);
    const answer = await twice(async () => {
      token ??= await newToken(signal);
      const got = await readRequest(send, `${address}?${query}`, { headers: { authorization: `Bearer ${token}` } }, signal);
      if (got.status === 401) {
        // The sign-in ran out early or was withdrawn: ask for another.
        refuse(token);
        token = null;
        throw new Passing('did-not-happen', refusal(got.status));
      }
      return got;
    });
    if (answer.status !== 200) throw new ReadRefused(answer);
    return answer.body;
  }

  async function reading<T>(work: (get: Get) => Promise<T>, stop?: AbortSignal): Promise<T> {
    try {
      return await within(READING_LIMIT, stop ?? null, (signal) => work((query) => get(query, signal)));
    } catch (err) {
      if (err instanceof TooSlow) throw new SheetError('did-not-happen', 'Google Sheets did not answer in time.');
      throw err;
    }
  }

  /**
   * What `ask` finds of `markers`. Google leaves developerMetadata out when there is none, so
   * the answer must also name this spreadsheet: any other one says nothing about a Marker.
   */
  async function inSheet(markers: readonly Marker[], ask: Get): Promise<Marker[]> {
    const found = (await ask(new URLSearchParams({ fields: 'spreadsheetId,developerMetadata.metadataId' }))) as {
      spreadsheetId?: unknown;
      developerMetadata?: unknown;
    };
    const { spreadsheetId, developerMetadata: all = [] } = found;
    const ids = Array.isArray(all) ? all.map((m: { metadataId?: unknown } | null) => m?.metadataId) : [null];
    if (spreadsheetId !== sheetId || !ids.every(Number.isInteger)) {
      throw new SheetError('did-not-happen', "Google Sheets gave an answer the app can't read. Try again.");
    }
    return markers.filter((marker) => ids.includes(marker));
  }

  return {
    reading,
    landed: (markers) => reading((ask) => inSheet(markers, ask)),
    async write(batch, { query = new URLSearchParams(), marker, forget = [] } = {}) {
      if (current === null) throw new SheetError('did-not-happen', refusal(401));
      const token = current;
      const init = {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...batch,
          requests: [...batch.requests, ...(marker === undefined ? [] : [leaveMarker(marker)]), ...forget.map(deleteMarker)],
        }),
      };
      const tooLong = new AbortController();
      const asked = request(send, `${address}:batchUpdate?${query}`, init, tooLong.signal);
      const { mayLand, isOver } = landing(() => tooLong.abort());

      // Past the limit this goes on, unheard, until Google answers: to know when it is over.
      const settle = async (signal: AbortSignal): Promise<unknown> => {
        const answer = await asked;
        if (answer.status === 200) {
          isOver();
          return answer.body;
        }
        if (answer.status === 401) refuse(token);
        const said = refusal(answer.status);
        if (answer.status < 400 || answer.status >= 500) throw new SheetError('outcome-unknown', said, mayLand);
        if (marker !== undefined && !signal.aborted) {
          const found = await inSheet([marker], (what) => get(what, signal)).catch(() => {
            // Not `said`: that is for a save that didn't happen, and may say to try again.
            throw new SheetError(
              'outcome-unknown',
              `Google Sheets answered with an error (${answer.status}), and whether this was saved could not be checked.`,
              mayLand,
            );
          });
          if (found.length > 0) {
            isOver();
            return null;
          }
        }
        isOver();
        throw new SheetError('did-not-happen', said);
      };

      return within(WRITE_LIMIT, null, settle).catch((err: unknown) => {
        if (err instanceof TooSlow) throw new SheetError('outcome-unknown', 'Google Sheets did not answer in time.', mayLand);
        if (err instanceof NoAnswer) throw new SheetError('outcome-unknown', 'The connection to Google Sheets was lost.', mayLand);
        throw err;
      });
    },
  };
}

const leaveMarker = (marker: Marker) => ({
  createDeveloperMetadata: {
    developerMetadata: { metadataId: marker, metadataKey: MARKER_KEY, location: { spreadsheet: true }, visibility: 'PROJECT' },
  },
});

/** Takes a Marker out of the sheet; does nothing when it isn't there. */
export const deleteMarker = (marker: Marker) => ({
  deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataId: marker } } },
});

/** When the write just sent is over: once `isOver` is called, or else after LANDS_WITHIN, when it calls `giveUp`. */
function landing(giveUp: () => void): { mayLand: MayLand; isOver: () => void } {
  const over = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    over.resolve();
    giveUp();
  }, LANDS_WITHIN);
  return {
    mayLand: { over: over.promise, until: performance.now() + LANDS_WITHIN },
    isOver() {
      clearTimeout(timer);
      over.resolve();
    },
  };
}

function reasonIn(body: unknown): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === 'string' ? message : '';
}
