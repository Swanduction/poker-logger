// What the HTTP API answers with, for the server and the page alike. Types only: the
// page imports them, and must never pull server code into its bundle.
import type { EntryFault } from '../entries/index.ts';
import type { InRow, Session, SheetContents } from '../sheet/index.ts';
import type { Stats } from '../stats/index.ts';

export type { EntryFault } from '../entries/index.ts';

/**
 * `GET /api/results?from=&to=`: everything the sheet holds now, and the figures for the
 * Period from `from` to `to`. Leaving out an end leaves it open; both, all time.
 */
export interface ResultsAnswer extends Omit<SheetContents, 'sessions' | 'smoothingRate'> {
  /** In date order; Sessions on one date keep their sheet order. */
  sessions: InRow<Session>[];
  /** The Period's figures. The lists hold everything, whatever the Period. */
  stats: Stats;
  /** True when the rows are invented. */
  madeUp: boolean;
}

/**
 * Every add and edit says which sheet it is for, so that one made while the page showed
 * made-up data never reaches the player's own sheet, nor the other way round. One that
 * doesn't say, because the phone couldn't know yet, counts as made-up (isForMadeUp in
 * src/entries). A mismatch is refused with `other-sheet`.
 */
export interface ForSheet {
  madeUp?: boolean;
}

/**
 * Every add and edit carries an ID of its own, new each time the player saves. The browser
 * may send one request twice by itself: the ID is how the server knows, and gives the repeat
 * the first one's answer.
 */
export interface OneSend {
  sendId?: string;
}

/**
 * What `POST /api/sessions` and `POST /api/transfers` take. They answer with the sheet's
 * AddOutcome: added, or not written because rows match. `addAnyway` writes it even so.
 */
export type AddBody<T> = T & ForSheet & OneSend & { addAnyway?: boolean };

/**
 * What `PUT /api/sessions/<row>` and `PUT /api/transfers/<row>` take: the values the row
 * held when it was loaded, and those it should hold. They answer with the sheet's
 * EditOutcome, where `edited` also covers a row that already holds `to`.
 */
export interface EditBody<T> extends ForSheet, OneSend {
  expected: T;
  to: T;
}

export type ErrorKind =
  /** The request itself makes no sense, such as a date that doesn't exist. */
  | 'bad-request'
  /** A Session or Transfer that can't be saved as it is: `faults` says why. */
  | 'invalid-entry'
  /** An add or edit for made-up data sent to the player's own sheet, or the other way round. Nothing was written. */
  | 'other-sheet'
  /** The sheet couldn't be read or written. Nothing was written, for certain. */
  | 'sheet-failed'
  /** The sheet was asked to write, and may or may not have done it. */
  | 'outcome-unknown'
  /** No such address in the API. */
  | 'not-found'
  /** A fault in the server itself. */
  | 'server-failed';

/** Every error answer under /api, except the 403 of access.ts, which is plain text. */
export interface ErrorBody {
  kind: ErrorKind;
  /** For the player. */
  error: string;
  /** Only with `invalid-entry`: each field that is wrong. */
  faults?: EntryFault[];
  /** As in ResultsAnswer, so the page can say so even when it has no results. */
  madeUp: boolean;
}
