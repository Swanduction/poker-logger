// Every Transfer, newest first.
import { Component, computed, input } from '@angular/core';
import type { InRow, Transfer } from '../sheet/index.ts';
import { inDateOrder } from '../stats/index.ts';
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
              <td>{{ formatDate(transfer.date) }}</td>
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
  protected readonly newestFirst = computed(() => inDateOrder(this.transfers()).reverse());

  protected readonly formatDate = formatDate;
  protected readonly formatMoney = formatMoney;
}
