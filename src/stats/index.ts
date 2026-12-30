// The stats module: every figure the app shows, calculated from the sheet's Sessions and
// Transfers. Pure: no clock, no sheet, no page. The definitions follow the sheet's own
// formulas (issue #1, Implementation Decisions).
import type { CalendarDate, Cents, InRow, Session, Transfer } from '../sheet/index.ts';

/** The dates the figures cover, both ends included. A null end is open: all time has two. */
export interface Period {
  from: CalendarDate | null;
  to: CalendarDate | null;
}

/** One Session of the Period, as the graphs plot it. */
export interface StatsPoint {
  /** The Session's row in the sheet. The page doesn't use it: the tests compare the sheet's own figures by it. */
  row: number;
  date: CalendarDate;
  /** Profit from the start of the Period up to and including this Session. */
  runningProfitCents: Cents;
  /** The EWMA after this Session, an hourly rate. It counts the full history. */
  ewmaCents: Cents;
}

/** One calendar month's Sessions within the Period. */
export interface MonthStats {
  /** `YYYY-MM` */
  month: string;
  profitCents: Cents;
  hours: number;
  hourlyRateCents: Cents;
}

/** Rates and percentages are null when the Period has no Sessions. */
export interface Stats {
  /** The Period these figures are for. */
  period: Period;
  sessionCount: number;
  profitCents: Cents;
  hours: number;
  hourlyRateCents: Cents | null;
  /** Big blinds an hour at a $3 big blind, rounded down to 0.1. */
  bbPerHour: number | null;
  /** Sessions with a Result above zero; one that broke even isn't among them. */
  winningSessions: number;
  /** Of all the Period's Sessions, 0 to 100, to 0.1. */
  winningPercentage: number | null;
  /** In date order. */
  points: StatsPoint[];
  /** The months that have Sessions, newest first. */
  months: MonthStats[];

  /** All time, whatever the Period. */
  bankrollCents: Cents;
  /** All time, whatever the Period. Null until more than 1,000 hours are played. */
  lastThousandHoursRateCents: Cents | null;
}

export interface StatsInput {
  /** Every Session, in date order (inDateOrder). */
  sessions: readonly InRow<Session>[];
  /** Every Transfer, in any order. */
  transfers: readonly Transfer[];
  smoothingRate: number;
}

const BIG_BLIND_CENTS = 300;

/** Oldest first; rows on one date keep the order they came in. */
export const inDateOrder = <T extends { date: CalendarDate }>(rows: readonly T[]): T[] =>
  rows.toSorted((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); // a stable sort

export function calculateStats({ sessions, transfers, smoothingRate }: StatsInput, period: Period): Stats {
  const ewma = ewmaAfterEach(sessions, smoothingRate);
  const covered = sessions
    .map((session, i) => ({ ...session, ewma: ewma[i]! }))
    .filter(({ date }) => covers(period, date));

  const { profitCents, hours, hourlyRateCents, bbPerHour } = totals(covered);
  const winningSessions = covered.filter((s) => s.resultCents > 0).length;
  let running = 0;
  return {
    period,
    sessionCount: covered.length,
    profitCents,
    hours,
    hourlyRateCents,
    bbPerHour,
    winningSessions,
    winningPercentage:
      covered.length === 0 ? null : Math.round((winningSessions / covered.length) * 1000) / 10,
    points: covered.map((session) => ({
      row: session.row,
      date: session.date,
      runningProfitCents: (running += session.resultCents),
      ewmaCents: wholeCents(session.ewma),
    })),
    months: byMonth(covered),
    bankrollCents: sum(sessions, (s) => s.resultCents) + sum(transfers, (t) => t.amountCents),
    lastThousandHoursRateCents: lastThousandHoursRate(sessions),
  };
}

const covers = ({ from, to }: Period, date: CalendarDate): boolean =>
  (from === null || date >= from) && (to === null || date <= to);

function totals(sessions: readonly Session[]) {
  const profitCents = sum(sessions, (s) => s.resultCents);
  const hours = tidy(sum(sessions, (s) => s.hours));
  if (hours === 0) return { profitCents, hours, hourlyRateCents: null, bbPerHour: null };
  const rate = profitCents / hours;
  return {
    profitCents,
    hours,
    hourlyRateCents: wholeCents(rate),
    bbPerHour: Math.floor(tidy((rate / BIG_BLIND_CENTS) * 10)) / 10 + 0,
  };
}

/** The unrounded EWMA after each Session, in cents an hour. */
function ewmaAfterEach(sessions: readonly Session[], a: number): number[] {
  let previous: number | null = null;
  return sessions.map(({ hours, resultCents }) => {
    previous =
      previous === null
        ? resultCents / hours
        : (resultCents * a + previous * (1 - a)) / (hours * a + (1 - a));
    return previous;
  });
}

function byMonth(sessions: readonly Session[]): MonthStats[] {
  const months = Map.groupBy(sessions, (s) => s.date.slice(0, 7));
  return [...months]
    .map(([month, its]) => {
      const { profitCents, hours, hourlyRateCents } = totals(its);
      return { month, profitCents, hours, hourlyRateCents: hourlyRateCents! }; // it has Sessions
    })
    .reverse();
}

/**
 * The rate over the Sessions after the last one whose cumulative hours are at most the
 * total minus 1,000. So it covers 1,000 hours, or more when a Session straddles that line.
 */
function lastThousandHoursRate(sessions: readonly Session[]): Cents | null {
  const before = tidy(sum(sessions, (s) => s.hours) - 1000);
  if (before <= 0) return null;
  let cumulative = 0;
  return totals(sessions.filter((s) => tidy((cumulative += s.hours)) > before)).hourlyRateCents;
}

const sum = <T>(items: readonly T[], value: (item: T) => number): number =>
  items.reduce((total, item) => total + value(item), 0);

/** Drops the error that adding fractions such as 0.1 and 0.2 leaves in the last digits. */
const tidy = (n: number): number => Math.round(n * 1e9) / 1e9;

/** Half a cent rounds away from zero, as the sheet shows it. `+ 0` turns -0 into 0. */
const wholeCents = (cents: number): Cents => Math.sign(cents) * Math.round(tidy(Math.abs(cents))) + 0;
