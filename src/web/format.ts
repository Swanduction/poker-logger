// How values are written on the page.
import type { CalendarDate, Cents } from '../sheet/index.ts';
import type { Entry } from './draft.ts';

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const wholeDollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dollarsAndCents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thousands = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const hoursFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/**
 * `Feb 14, 2026`, whatever the phone's time zone. Text that isn't a date comes back as it
 * is, so that a message about it can still be shown.
 */
export function formatDate(date: CalendarDate): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(time) ? date : dateFormat.format(time);
}

/** `−$410`, `$0`, `$1,325.50`: cents only when there are some, and a true minus sign. */
export function formatMoney(cents: Cents): string {
  return inDollars(cents, cents % 100 === 0 ? wholeDollars : dollarsAndCents);
}

/** `−$1.32`, `$50.00`: a rate always shows its cents. */
export const formatRate = (cents: Cents): string => inDollars(cents, dollarsAndCents);

/** An axis's amounts, all in one style: `$500`, `$0.50`, or `$20K` when it reaches $10,000. */
export function formatMoneyTicks(ticks: readonly Cents[]): string[] {
  if (ticks.some((cents) => Math.abs(cents) >= 1_000_000)) {
    return ticks.map((cents) => (cents === 0 ? '$0' : `${inDollars(cents / 1000, thousands)}K`));
  }
  const format = ticks.every((cents) => cents % 100 === 0) ? wholeDollars : dollarsAndCents;
  return ticks.map((cents) => inDollars(cents, format));
}

const inDollars = (cents: number, format: Intl.NumberFormat): string =>
  `${cents < 0 ? '−' : ''}$${format.format(Math.abs(cents) / 100)}`;

/** `−0.5`, `6.7` */
export const formatBigBlinds = (bb: number): string => `${bb < 0 ? '−' : ''}${Math.abs(bb).toFixed(1)}`;

/** `40%`, `33.3%` */
export const formatPercentage = (percentage: number): string => `${percentage}%`;

/** `2026-02` as `Feb 2026` */
export const formatMonth = (month: string): string => monthFormat.format(new Date(`${month}-01T00:00:00Z`));

/** `6.5` */
export const formatHours = (hours: number): string => hoursFormat.format(hours);

const momentFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/** `Dec 26, 2026, 10:30 PM`, by the phone's own clock and time zone. */
export const formatMoment = (ms: number): string => momentFormat.format(ms);

/** ` 2 times`, or nothing for once. */
export const formatTimes = (count: number): string => (count > 1 ? ` ${count} times` : '');

/** `Dec 26, 2026, 4.5 hours, −$150`; a Transfer has no hours. */
export function describeEntry(entry: Entry): string {
  const date = formatDate(entry.value.date);
  if (entry.kind === 'transfer') return `${date}, ${formatMoney(entry.value.amountCents)}`;
  const { hours, resultCents } = entry.value;
  return `${date}, ${formatHours(hours)} ${hours === 1 ? 'hour' : 'hours'}, ${formatMoney(resultCents)}`;
}
