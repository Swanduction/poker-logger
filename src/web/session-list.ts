// Every Session, newest first.
import { Component, computed, input } from '@angular/core';
import type { InRow, Session } from '../sheet/index.ts';
import { formatDate, formatHours, formatMoney } from './format.ts';

@Component({
  selector: 'session-list',
  template: `
    <h2 id="sessions-heading">Sessions</h2>
    @if (newestFirst().length === 0) {
      <p class="muted">No Sessions yet.</p>
    } @else {
      <table aria-labelledby="sessions-heading">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col" class="number">Hours</th>
            <th scope="col" class="number">Result</th>
          </tr>
        </thead>
        <tbody>
          @for (session of newestFirst(); track session.row) {
            <tr>
              <td>{{ formatDate(session.date) }}</td>
              <td class="number">{{ formatHours(session.hours) }}</td>
              <td class="number" [class.won]="session.resultCents > 0" [class.lost]="session.resultCents < 0">
                {{ formatMoney(session.resultCents) }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class SessionList {
  /** In date order, oldest first, as the API gives them. */
  readonly sessions = input.required<InRow<Session>[]>();
  protected readonly newestFirst = computed(() => this.sessions().toReversed());

  protected readonly formatDate = formatDate;
  protected readonly formatHours = formatHours;
  protected readonly formatMoney = formatMoney;
}
