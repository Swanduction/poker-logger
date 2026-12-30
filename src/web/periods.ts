// The Periods the player can choose, and the dates each one covers today. "Today" is the
// phone's date.
import { dateAt } from '../entries/index.ts';
import type { CalendarDate } from '../sheet/index.ts';
import type { Period } from '../stats/index.ts';
import { formatDate } from './format.ts';

/** The choices with a name of their own, in the order the page offers them. `short` is what their buttons have room for. */
export const NAMED_PERIODS = [
  { kind: 'all-time', label: 'All time', short: 'All' },
  { kind: 'this-year', label: 'This year', short: 'Year' },
  { kind: 'last-12-months', label: 'Last 12 months', short: '12 mo' },
  { kind: 'last-90-days', label: 'Last 90 days', short: '90 days' },
] as const;

export type NamedPeriod = (typeof NAMED_PERIODS)[number]['kind'];

/** What the player chose. The dates of a named one move with the days. */
export type PeriodChoice = { kind: NamedPeriod } | { kind: 'custom'; from: CalendarDate; to: CalendarDate };

export function sameChoice(a: PeriodChoice, b: PeriodChoice): boolean {
  if (a.kind === 'custom' && b.kind === 'custom') return a.from === b.from && a.to === b.to;
  return a.kind === b.kind;
}

/** `Last 90 days`, or a custom one's dates. */
export const choiceLabel = (choice: PeriodChoice): string =>
  choice.kind === 'custom'
    ? formatDates(choice)
    : NAMED_PERIODS.find(({ kind }) => kind === choice.kind)!.label;

/** `Jan 1, 2026 – Dec 26, 2026` */
export const formatDates = ({ from, to }: { from: CalendarDate; to: CalendarDate }): string =>
  `${formatDate(from)} – ${formatDate(to)}`;

/** The dates `choice` covers when it is `today`. */
export function periodOf(choice: PeriodChoice, today: CalendarDate): Period {
  switch (choice.kind) {
    case 'all-time':
      return { from: null, to: null };
    case 'this-year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'last-12-months':
      return { from: addDays(yearBefore(today), 1), to: today };
    case 'last-90-days':
      return { from: addDays(today, -89), to: today }; // today is one of the 90
    case 'custom':
      return { from: choice.from, to: choice.to };
  }
}

/** Today by the phone's own clock and time zone. */
export const todayOnPhone = (): CalendarDate => dateAt(new Date());

const DAY_MS = 24 * 60 * 60 * 1000;

/** A date as a count of days, for sums and for placing it on an axis. */
export const dayNumber = (date: CalendarDate): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

export const dateOfDay = (day: number): CalendarDate => new Date(day * DAY_MS).toISOString().slice(0, 10);

const addDays = (date: CalendarDate, days: number): CalendarDate => dateOfDay(dayNumber(date) + days);

/** The same date a year earlier; 28 February for a 29th that year lacks. */
function yearBefore(date: CalendarDate): CalendarDate {
  const year = Number(date.slice(0, 4)) - 1;
  const monthAndDay = date.slice(5);
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
  return `${year}-${monthAndDay === '02-29' && !leap ? '02-28' : monthAndDay}`;
}
