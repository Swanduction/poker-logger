// Every Transfer, newest first. A Transfer's date opens it for editing, where that is `editable`.
import { Component, computed, input } from '@angular/core';
import type { InRow, Transfer } from '../sheet/index.ts';
import { inDateOrder } from '../stats/index.ts';
import { describeEntry } from './entry-kinds.ts';
import { formatDate, formatMoney } from './format.ts';

@Component({
  selector: 'transfer-list',
  template: `
    <h2 id="transfers-heading">Transfers</h2>
    @if (newestFirst().length === 0) {
      <p class="muted">No Transfers yet.</p>
    } @else {
      <table aria-labelledby="transfers-heading">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col" class="number">Amount</th>
          </tr>
        </thead>
        <tbody>
          @for (transfer of newestFirst(); track transfer.row) {
            <tr>
              <td>
                @if (editable()) {
                  <a [href]="'#edit-transfer-' + transfer.row" [attr.aria-label]="'Edit the Transfer of ' + describe(transfer)">{{ formatDate(transfer.date) }}</a>
                } @else {
                  {{ formatDate(transfer.date) }}
                }
              </td>
              <td class="number">{{ formatMoney(transfer.amountCents) }}</td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class TransferList {
  /** In sheet order, as the API gives them. */
  readonly transfers = input.required<InRow<Transfer>[]>();
  /** Whether a row's date opens it for editing. */
  readonly editable = input(true);
  protected readonly newestFirst = computed(() => inDateOrder(this.transfers()).reverse());

  protected readonly describe = (value: Transfer): string => describeEntry({ kind: 'transfer', value });
  protected readonly formatDate = formatDate;
  protected readonly formatMoney = formatMoney;
}
