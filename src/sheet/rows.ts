// The rules for a row's typed cells: what makes a readable Session or Transfer, what a
// blank row is, and what an unreadable one says is wrong. Every ResultsSheet uses these,
// so a row means the same whichever sheet it is in.
import { TABS, type CalendarDate, type Cents, type InRow, type Session, type Tab, type Transfer, type UnreadableRow } from './index.ts';

/**
 * A typed cell: a number, text, or null when empty. A date is `YYYY-MM-DD` text here,
 * and money is in dollars, as typed.
 */
export type RawCell = string | number | null;

/** A row's typed cells, in the tab's column order from A. */
export type RawRow = readonly RawCell[];

/** What a row turns out to be. */
export type RowReading<T> =
  | { kind: 'readable'; value: T }
  | { kind: 'blank' }
  | { kind: 'unreadable'; reason: string };

/** How one tab's rows are read, written and compared. */
export interface RowRules<T> {
  read(cells: RawRow): RowReading<T>;
  /** The typed cells that hold `value`. */
  write(value: T): RawRow;
  /** The same values, so that one row matches the other. */
  same(a: T, b: T): boolean;
}

const sessionRow: RowRules<Session> = {
  read([date, hours, result]) {
    const cells = [date, hours, result];
    return reading(cells, [dateFault(date), hoursFault(hours), numberFault('Result', result)], () => ({
      date: date as CalendarDate,
      hours: hours as number,
      resultCents: toCents(result as number),
    }));
  },
  write: ({ date, hours, resultCents }) => [date, hours, resultCents / 100],
  same: (a, b) => a.date === b.date && a.hours === b.hours && a.resultCents === b.resultCents,
};

const transferRow: RowRules<Transfer> = {
  read([date, amount]) {
    return reading([date, amount], [dateFault(date), numberFault('amount', amount)], () => ({
      date: date as CalendarDate,
      amountCents: toCents(amount as number),
    }));
  },
  write: ({ date, amountCents }) => [date, amountCents / 100],
  same: (a, b) => a.date === b.date && a.amountCents === b.amountCents,
};

/** The rules for each tab. */
export const rowRules = { sessions: sessionRow, transfers: transferRow } as const;

/** The readable ones of some rows, of which the first is row `first`. */
export function readable<T>(rules: RowRules<T>, rows: readonly RawRow[], first: number): InRow<T>[] {
  return rows.flatMap((cells, i) => {
    const reading = rules.read(cells);
    return reading.kind === 'readable' ? [{ row: first + i, ...reading.value }] : [];
  });
}

/** The unreadable ones, as the player is told of them. */
export function unreadable(tab: Tab, rows: readonly RawRow[], first: number): UnreadableRow[] {
  return rows.flatMap((cells, i) => {
    const reading = rowRules[tab].read(cells);
    return reading.kind === 'unreadable' ? [{ tab: TABS[tab], row: first + i, reason: reading.reason }] : [];
  });
}

/** Whether a row has nothing typed in it. */
export const isBlank = (cells: readonly (RawCell | undefined)[]): boolean => cells.every(isEmpty);

/** Whether `text` is a `YYYY-MM-DD` date the calendar has (2025-02-29 is not one). */
export function isCalendarDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
}

function reading<T>(
  cells: (RawCell | undefined)[],
  faults: (string | null)[],
  value: () => T,
): RowReading<T> {
  if (isBlank(cells)) return { kind: 'blank' };
  const reason = faults.filter((f) => f !== null).join('; ');
  return reason === '' ? { kind: 'readable', value: value() } : { kind: 'unreadable', reason };
}

function isEmpty(cell: RawCell | undefined): boolean {
  return cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');
}

function dateFault(cell: RawCell | undefined): string | null {
  if (isEmpty(cell)) return 'date is missing';
  return typeof cell === 'string' && isCalendarDate(cell) ? null : 'date is not a date';
}

function numberFault(field: string, cell: RawCell | undefined): string | null {
  if (isEmpty(cell)) return `${field} is missing`;
  return typeof cell === 'number' && Number.isFinite(cell) ? null : `${field} is not a number`;
}

function hoursFault(cell: RawCell | undefined): string | null {
  return numberFault('hours', cell) ?? ((cell as number) > 0 ? null : 'hours is not more than zero');
}

/** Dollars to whole cents. `+ 0` turns -0 into 0. */
const toCents = (dollars: number): Cents => Math.round(dollars * 100) + 0;
