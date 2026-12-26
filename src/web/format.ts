// How values are written on the page.
import type { CalendarDate, Cents } from '../sheet/index.ts';

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const wholeDollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dollarsAndCents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hoursFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** `Feb 14, 2026`, whatever the phone's time zone. */
export const formatDate = (date: CalendarDate): string => dateFormat.format(new Date(`${date}T00:00:00Z`));

/** `−$410`, `$0`, `$1,325.50`: cents only when there are some, and a true minus sign. */
export function formatMoney(cents: Cents): string {
  const format = cents % 100 === 0 ? wholeDollars : dollarsAndCents;
  return `${cents < 0 ? '−' : ''}$${format.format(Math.abs(cents) / 100)}`;
}

/** `6.5` */
export const formatHours = (hours: number): string => hoursFormat.format(hours);
