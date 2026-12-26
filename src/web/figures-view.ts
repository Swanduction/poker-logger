// The first screen: the Period's headline figures with the graph of running Profit, and
// the rows of the sheet the figures leave out.
import { Component, computed, input } from '@angular/core';
import type { UnreadableRow } from '../sheet/index.ts';
import type { Stats } from '../stats/index.ts';
import { formatBigBlinds, formatHours, formatMoney, formatRate } from './format.ts';
import { LineChart } from './line-chart.ts';

@Component({
  selector: 'figures-view',
  imports: [LineChart],
  template: `
    <div class="figures-and-graph">
      <dl class="figures">
        @if (stats().sessionCount > 0) {
          <div class="headline">
            <dt>Profit</dt>
            <dd>{{ formatMoney(stats().profitCents) }}</dd>
          </div>
          <div>
            <dt>Hourly Rate</dt>
            <dd>{{ formatRate(stats().hourlyRateCents!) }}</dd>
          </div>
          <div>
            <dt>BB/hour at $3 BB</dt>
            <dd>{{ formatBigBlinds(stats().bbPerHour!) }}</dd>
          </div>
          <div>
            <dt>Hours</dt>
            <dd>{{ formatHours(stats().hours) }}</dd>
          </div>
        }
        <div>
          <dt>Bankroll</dt>
          <dd>{{ formatMoney(stats().bankrollCents) }}</dd>
        </div>
      </dl>
      @if (stats().sessionCount > 0) {
        <line-chart name="Profit by date" valueName="Profit" [points]="profit()" [from]="stats().period.from" [fromZero]="true" />
      }
    </div>
    @if (unreadableRows().length > 0) {
      <section class="unreadable" aria-labelledby="unreadable-heading">
        <h3 id="unreadable-heading">Rows that could not be read</h3>
        <p>The figures leave these rows of your sheet out:</p>
        <ul>
          @for (bad of unreadableRows(); track $index) {
            <li>{{ bad.tab }}, row {{ bad.row }}: {{ bad.reason }}</li>
          }
        </ul>
      </section>
    }
  `,
})
export class FiguresView {
  readonly stats = input.required<Stats>();
  readonly unreadableRows = input.required<UnreadableRow[]>();
  protected readonly profit = computed(() =>
    this.stats().points.map((p) => ({ date: p.date, cents: p.runningProfitCents })),
  );

  protected readonly formatBigBlinds = formatBigBlinds;
  protected readonly formatHours = formatHours;
  protected readonly formatMoney = formatMoney;
  protected readonly formatRate = formatRate;
}
