// Every Session, newest first. A Session's date opens it for editing, where that is `editable`.
import { Component, computed, input } from '@angular/core';
import type { InRow, Session } from '../sheet/index.ts';
import { describeEntry } from './entry-kinds.ts';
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
              <td>
                @if (editable()) {
                  <a [href]="'#edit-session-' + session.row" [attr.aria-label]="'Edit the Session of ' + describe(session)">{{ formatDate(session.date) }}</a>
                } @else {
                  {{ formatDate(session.date) }}
                }
              </td>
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
  /** Whether a row's date opens it for editing. */
  readonly editable = input(true);
  protected readonly newestFirst = computed(() => this.sessions().toReversed());

  protected readonly describe = (value: Session): string => describeEntry({ kind: 'session', value });
  protected readonly formatDate = formatDate;
  protected readonly formatHours = formatHours;
  protected readonly formatMoney = formatMoney;
}
