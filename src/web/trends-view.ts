// One tap from the first screen: how often the player wins, the last-1,000-hours rate and
// the EWMA graph. Shown only for a Period that has Sessions.
import { Component, computed, input } from '@angular/core';
import type { Stats } from '../stats/index.ts';
import { formatPercentage, formatRate } from './format.ts';
import { LineChart } from './line-chart.ts';

@Component({
  selector: 'trends-view',
  imports: [LineChart],
  template: `
    <div class="figures-and-graph">
      <dl class="figures">
        <div>
          <dt>Winning Sessions</dt>
          <dd>
            {{ formatPercentage(stats().winningPercentage!) }}
            <small>{{ stats().winningSessions }} of {{ stats().sessionCount }}</small>
          </dd>
        </div>
        @if (stats().lastThousandHoursRateCents !== null) {
          <div>
            <dt>Hourly Rate, last 1,000 hours</dt>
            <dd>{{ formatRate(stats().lastThousandHoursRateCents!) }} <small>all time</small></dd>
          </div>
        }
      </dl>
      <line-chart name="EWMA by date" valueName="EWMA" [points]="ewma()" [from]="stats().period.from" />
    </div>
    <p class="muted">EWMA is your smoothed Hourly Rate. It always counts your full history.</p>
  `,
})
export class TrendsView {
  readonly stats = input.required<Stats>();
  protected readonly ewma = computed(() => this.stats().points.map((p) => ({ date: p.date, cents: p.ewmaCents })));

  protected readonly formatPercentage = formatPercentage;
  protected readonly formatRate = formatRate;
}
