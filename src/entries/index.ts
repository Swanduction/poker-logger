// What makes an entry, a Session or Transfer about to be added or edited, one that can be
// saved. The page checks with these rules before sending, and the server again before
// writing. Rows already in the sheet follow the looser rules of src/sheet/rows.ts.
import type { CalendarDate, Session, Transfer } from '../sheet/index.ts';
import { isCalendarDate } from '../sheet/rows.ts';

/** A field by the name the player knows it by. */
export type EntryField = 'date' | 'hours' | 'Result' | 'amount';

export interface EntryFault {
  field: EntryField;
  /** What is wrong, for the player. It names the field. */
  message: string;
}

/** What was given for an entry, not yet known to be of the right kinds. */
export type Given<T> = { [K in keyof T]?: unknown };

export type Checked<T> = { ok: true; value: T } | { ok: false; faults: EntryFault[] };

/** A Session may have a Result of $0. `latest` is the last date that isn't in the future. */
export function checkSession(given: Given<Session>, latest: CalendarDate): Checked<Session> {
  const { date, hours, resultCents } = given;
  return checked(
    [
      { field: 'date', message: dateFault(date, latest) },
      { field: 'hours', message: hoursFault(hours) },
      { field: 'Result', message: centsFault('Result', resultCents) },
    ],
    () => ({ date: date as CalendarDate, hours: hours as number, resultCents: (resultCents as number) + 0 }),
  );
}

/** A Transfer of $0 moves nothing, so it is refused. */
export function checkTransfer(given: Given<Transfer>, latest: CalendarDate): Checked<Transfer> {
  const { date, amountCents } = given;
  return checked(
    [
      { field: 'date', message: dateFault(date, latest) },
      {
        field: 'amount',
        message: centsFault('amount', amountCents) ?? (amountCents === 0 ? 'The amount can’t be zero.' : null),
      },
    ],
    () => ({ date: date as CalendarDate, amountCents: amountCents as number }),
  );
}

/** What is wrong with an amount of money given in cents, or null. `name` is for the player. */
export function centsFault(name: string, cents: unknown): string | null {
  if (isMissing(cents)) return `Enter the ${name}.`;
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return `The ${name} must be a number.`;
  if (!Number.isInteger(cents)) return `The ${name} can’t have fractions of a cent.`;
  return Number.isSafeInteger(cents) ? null : `The ${name} is too large.`;
}

/** The calendar date of a moment, by this machine's own time zone. */
export function dateAt(moment: Date): CalendarDate {
  const pad = (n: number, length: number) => String(n).padStart(length, '0');
  return `${pad(moment.getFullYear(), 4)}-${pad(moment.getMonth() + 1, 2)}-${pad(moment.getDate(), 2)}`;
}

function checked<T>(fields: { field: EntryField; message: string | null }[], value: () => T): Checked<T> {
  const faults = fields.filter((f): f is EntryFault => f.message !== null);
  return faults.length === 0 ? { ok: true, value: value() } : { ok: false, faults };
}

/**
 * Whether an add or edit is for made-up data, by what it says of itself. One that doesn't say
 * counts as made-up, so that it never reaches the player's own sheet.
 */
export const isForMadeUp = (madeUp: unknown): boolean => madeUp !== false;

const isMissing = (given: unknown): boolean => given === undefined || given === null || given === '';

function dateFault(date: unknown, latest: CalendarDate): string | null {
  if (isMissing(date)) return 'Enter a real date.';
  if (typeof date !== 'string' || !isCalendarDate(date)) return 'That date doesn’t exist.';
  // No entry is that old: a year typed as "26" arrives as 0026.
  if (date < '1900-01-01') return 'The date is before 1900.';
  return date > latest ? 'The date is in the future.' : null;
}

function hoursFault(hours: unknown): string | null {
  if (isMissing(hours)) return 'Enter the hours.';
  if (typeof hours !== 'number' || !Number.isFinite(hours)) return 'The hours must be a number.';
  return hours > 0 ? null : 'The hours must be more than zero.';
}
