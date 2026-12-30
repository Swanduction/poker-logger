// The Period month by month, newest first: only months that have Sessions.
import { Component, input } from '@angular/core';
import type { MonthStats } from '../stats/index.ts';
import { formatHours, formatMoney, formatMonth, formatRate } from './format.ts';

@Component({
  selector: 'month-table',
  template: `
    <table aria-label="Months">
      <thead>
        <tr>
          <th scope="col">Month</th>
          <th scope="col" class="number">Profit</th>
          <th scope="col" class="number">Hours</th>
          <th scope="col" class="number">Hourly Rate</th>
        </tr>
      </thead>
      <tbody>
        @for (month of months(); track month.month) {
          <tr>
            <td>{{ formatMonth(month.month) }}</td>
            <td class="number" [class.won]="month.profitCents > 0" [class.lost]="month.profitCents < 0">
              {{ formatMoney(month.profitCents) }}
            </td>
            <td class="number">{{ formatHours(month.hours) }}</td>
            <td class="number">{{ formatRate(month.hourlyRateCents) }}</td>
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class MonthTable {
  /** Newest first, as the API gives them. */
  readonly months = input.required<MonthStats[]>();

  protected readonly formatHours = formatHours;
  protected readonly formatMoney = formatMoney;
  protected readonly formatMonth = formatMonth;
  protected readonly formatRate = formatRate;
}
