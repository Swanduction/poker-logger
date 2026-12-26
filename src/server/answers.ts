// What the HTTP API answers with, for the server and the page alike. Types only: the
// page imports them, and must never pull server code into its bundle.
import type { InRow, Session, SheetContents } from '../sheet/index.ts';
import type { Stats } from '../stats/index.ts';

/**
 * `GET /api/results?from=&to=`: everything the sheet holds now, and the figures for the
 * Period from `from` to `to`. Leaving out an end leaves it open; both, all time.
 */
export interface ResultsAnswer extends Omit<SheetContents, 'sessions'> {
  /** In date order; Sessions on one date keep their sheet order. */
  sessions: InRow<Session>[];
  /** The Period's figures. The lists hold everything, whatever the Period. */
  stats: Stats;
  /** When the sheet was read, as an ISO 8601 time in UTC. */
  readAt: string;
  /** True when the rows are invented. */
  madeUp: boolean;
}

export type ErrorKind =
  /** The request itself makes no sense, such as a date that doesn't exist. */
  | 'bad-request'
  /** The sheet couldn't be read or written. */
  | 'sheet-failed'
  /** No such address in the API. */
  | 'not-found'
  /** A fault in the server itself. */
  | 'server-failed';

/** Every error answer under /api, except the 403 of access.ts, which is plain text. */
export interface ErrorBody {
  kind: ErrorKind;
  /** For the player. */
  error: string;
  /** As in ResultsAnswer, so the page can say so even when it has no results. */
  madeUp: boolean;
}
