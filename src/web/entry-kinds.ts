// A Session or a Transfer, where it doesn't matter which, and the one table of what differs
// between the two on the page: their words, their checks and their calls to the API.
import { checkSession, checkTransfer, type Checked, type Given } from '../entries/index.ts';
import type { AddBody, EditBody } from '../server/answers.ts';
import type { AddOutcome, CalendarDate, Cents, EditOutcome, InRow, Session, Transfer } from '../sheet/index.ts';
import { rowRules } from '../sheet/rows.ts';
import { api, type ResultsAnswer } from './api.ts';
import { formatDate, formatHours, formatMoney } from './format.ts';

/** A Session or a Transfer, with which of the two it is. */
export type Entry = { kind: 'session'; value: Session } | { kind: 'transfer'; value: Transfer };
export type EntryKind = Entry['kind'];

/** An entry in the sheet: the row it is in, and what it held when loaded. */
export type RowEntry =
  | { kind: 'session'; value: InRow<Session> }
  | { kind: 'transfer'; value: InRow<Transfer> };

/** What a form gives for an entry, whichever its kind: a Transfer has no hours. */
interface Fields {
  date: string;
  hours: number | string | null;
  cents: number | null;
}

interface Kind<T> {
  noun: 'Session' | 'Transfer';
  /** The view that lists them, and their part of the API's answer. */
  list: 'sessions' | 'transfers';
  hasHours: boolean;
  amount: {
    /** Its name to the player. */
    field: 'Result' | 'amount';
    label: string;
    /** What the choice of its sign is called, and its two answers: above zero and below. */
    sign: string;
    above: string;
    below: string;
    /** What to say when no sign was chosen. */
    noSign: string;
  };
  given(fields: Fields): Given<T>;
  check(given: Given<T>, latest: CalendarDate): Checked<T>;
  same(a: T, b: T): boolean;
  cents(value: T): Cents;
  describe(value: T): string;
  rows(answer: ResultsAnswer): InRow<T>[];
  add(body: AddBody<T>): Promise<AddOutcome<T>>;
  edit(row: number, body: EditBody<T>): Promise<EditOutcome<T>>;
}

const session: Kind<Session> = {
  noun: 'Session',
  list: 'sessions',
  hasHours: true,
  amount: {
    field: 'Result',
    label: 'Result ($)',
    sign: 'Won or lost',
    above: 'Won',
    below: 'Lost',
    noSign: 'Choose won or lost for the Result.',
  },
  given: ({ date, hours, cents }) => ({ date, hours, resultCents: cents }),
  check: checkSession,
  same: rowRules.sessions.same,
  cents: ({ resultCents }) => resultCents,
  describe: ({ date, hours, resultCents }) =>
    `${formatDate(date)}, ${formatHours(hours)} ${hours === 1 ? 'hour' : 'hours'}, ${formatMoney(resultCents)}`,
  rows: ({ sessions }) => sessions,
  add: api.addSession,
  edit: api.editSession,
};

const transfer: Kind<Transfer> = {
  noun: 'Transfer',
  list: 'transfers',
  hasHours: false,
  amount: {
    field: 'amount',
    label: 'Amount ($)',
    sign: 'In or out',
    above: 'Money in',
    below: 'Money out',
    noSign: 'Choose money in or money out for the amount.',
  },
  given: ({ date, cents }) => ({ date, amountCents: cents }),
  check: checkTransfer,
  same: rowRules.transfers.same,
  cents: ({ amountCents }) => amountCents,
  describe: ({ date, amountCents }) => `${formatDate(date)}, ${formatMoney(amountCents)}`,
  rows: ({ transfers }) => transfers,
  add: api.addTransfer,
  edit: api.editTransfer,
};

/** By kind. Its functions are only for values of that kind: an Entry's own. */
export const KINDS: Record<EntryKind, Kind<Session | Transfer>> = { session, transfer };

/** An entry of a kind, from a value that is known to be of it. */
export const entryOf = (kind: EntryKind, value: Session | Transfer): Entry => ({ kind, value }) as Entry;

/** Whether two entries hold the same values. */
export const sameEntry = (a: Entry, b: Entry): boolean => a.kind === b.kind && KINDS[a.kind].same(a.value, b.value);

/** `Dec 26, 2026, 4.5 hours, −$150`; a Transfer has no hours. */
export const describeEntry = ({ kind, value }: Entry): string => KINDS[kind].describe(value);
