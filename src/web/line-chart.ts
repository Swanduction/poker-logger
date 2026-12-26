// A graph of one money value by date, drawn at the width it is given. Tapping it,
// pointing at it or using the arrow keys reads out the nearest point; the table under it
// holds every value.
//
// A point sits at the end of its day and the axis begins at the start of its first day,
// so a line that starts from zero has room to rise even on a single day.
import { Component, computed, DestroyRef, ElementRef, inject, input, linkedSignal, signal } from '@angular/core';
import type { CalendarDate, Cents } from '../sheet/index.ts';
import { formatDate, formatMoney, formatMoneyTicks } from './format.ts';
import { dateOfDay, dayNumber } from './periods.ts';

export interface ChartPoint {
  date: CalendarDate;
  cents: Cents;
}

const HEIGHT = 240;
const TOP = 10;
const BOTTOM = HEIGHT - 28; // the date labels go below
const RIGHT_MARGIN = 8;
/** About one character of a 12 px label. */
const CHARACTER = 7;
const DATE_LABEL_WIDTH = 85;
const DATE_LABEL_GAP = 10;

@Component({
  selector: 'line-chart',
  template: `
    <h3>{{ name() }}</h3>
    <p class="readout" role="status">
      @if (read(); as point) {
        <strong>{{ formatMoney(point.cents) }}</strong> {{ formatDate(point.date) }}
      } @else {
        <span class="muted">Tap the graph to read a point.</span>
      }
    </p>
    <svg
      role="img"
      tabindex="0"
      [attr.aria-label]="summary()"
      [attr.width]="width()"
      [attr.height]="height"
      (pointerdown)="readNearest($event)"
      (pointermove)="readNearest($event)"
      (pointerleave)="$event.pointerType === 'mouse' && readIndex.set(null)"
      (keydown.arrowleft)="$event.preventDefault(); step(-1)"
      (keydown.arrowright)="$event.preventDefault(); step(1)"
    >
      @for (tick of moneyTicks(); track tick.cents) {
        <line
          [class]="tick.cents === 0 ? 'zero-line' : 'grid-line'"
          [attr.x1]="left()"
          [attr.x2]="right()"
          [attr.y1]="tick.y"
          [attr.y2]="tick.y"
        />
        <text class="money-tick" text-anchor="end" dy="0.32em" [attr.x]="left() - 6" [attr.y]="tick.y">{{ tick.label }}</text>
      }
      @for (tick of dateTicks(); track tick.date) {
        <text class="date-tick" [attr.text-anchor]="tick.anchor" [attr.x]="tick.x" [attr.y]="height - 8">{{ formatDate(tick.date) }}</text>
      }
      @if (fromZero()) {
        <path class="wash" [attr.d]="wash()" />
      }
      <path class="line" [attr.d]="line()" />
      @if (read(); as point) {
        <line class="crosshair" [attr.x1]="point.x" [attr.x2]="point.x" [attr.y1]="top" [attr.y2]="bottom" />
      }
      @if (read() ?? plotted().at(-1); as dot) {
        <circle class="dot" r="5" [attr.cx]="dot.x" [attr.cy]="dot.y" />
      }
    </svg>
    <details>
      <summary>Show as a table</summary>
      <table [attr.aria-label]="name()">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col" class="number">{{ valueName() }}</th>
          </tr>
        </thead>
        <tbody>
          @for (point of points(); track $index) {
            <tr>
              <td>{{ formatDate(point.date) }}</td>
              <td class="number">{{ formatMoney(point.cents) }}</td>
            </tr>
          }
        </tbody>
      </table>
    </details>
  `,
})
export class LineChart {
  readonly name = input.required<string>();
  /** The heading of the table's value column. */
  readonly valueName = input.required<string>();
  /** In date order, at least one. */
  readonly points = input.required<ChartPoint[]>();
  /** The first day on the axis, or null for the first point's. */
  readonly from = input.required<CalendarDate | null>();
  /** Whether the line starts from $0 at the start of the first day. */
  readonly fromZero = input(false);

  protected readonly height = HEIGHT;
  protected readonly top = TOP;
  protected readonly bottom = BOTTOM;
  protected readonly formatDate = formatDate;
  protected readonly formatMoney = formatMoney;

  protected readonly width = signal(0);
  /** Which point is read out. New points start with none. */
  protected readonly readIndex = linkedSignal<ChartPoint[], number | null>({
    source: this.points,
    computation: () => null,
  });

  private readonly moneyScale = computed(() => {
    const values = this.points().map((p) => p.cents);
    if (this.fromZero()) values.push(0);
    return roundTicks(Math.min(...values), Math.max(...values));
  });
  private readonly moneyLabels = computed(() => formatMoneyTicks(this.moneyScale()));
  protected readonly left = computed(
    () => Math.max(...this.moneyLabels().map((label) => label.length)) * CHARACTER + 10,
  );
  protected readonly right = computed(() => Math.max(this.width() - RIGHT_MARGIN, this.left() + 1));

  private readonly firstDay = computed(() => dayNumber(this.from() ?? this.points()[0]!.date));
  private readonly lastDay = computed(() => dayNumber(this.points().at(-1)!.date));

  protected readonly plotted = computed(() =>
    this.points().map((p) => ({ ...p, x: this.xOf(dayNumber(p.date) + 1), y: this.yOf(p.cents) })),
  );
  protected readonly read = computed(() => {
    const i = this.readIndex();
    return i === null ? null : this.plotted()[i]!;
  });

  protected readonly line = computed(() => {
    const corners = this.plotted().map(({ x, y }) => `${x},${y}`);
    if (this.fromZero()) corners.unshift(`${this.left()},${this.yOf(0)}`);
    return `M${corners.join('L')}`;
  });
  protected readonly wash = computed(
    () => `${this.line()}L${this.plotted().at(-1)!.x},${this.yOf(0)}Z`,
  );

  protected readonly moneyTicks = computed(() =>
    this.moneyScale().map((cents, i) => ({ cents, y: this.yOf(cents), label: this.moneyLabels()[i]! })),
  );
  /** The first and last day, and those evenly between them that have room. */
  protected readonly dateTicks = computed(() => {
    const [left, right] = [this.left(), this.right()];
    const days = this.lastDay() - this.firstDay();
    const ticks = [{ date: dateOfDay(this.firstDay()), x: left, anchor: 'start' }];
    if (days === 0) return ticks;
    const gaps = Math.max(1, Math.min(days, 5, Math.floor((right - left) / (DATE_LABEL_WIDTH * 1.4))));
    let clearFrom = left + DATE_LABEL_WIDTH + DATE_LABEL_GAP;
    for (let i = 1; i < gaps; i++) {
      const day = this.firstDay() + Math.round((i * days) / gaps);
      const x = this.xOf(day + 1);
      const half = DATE_LABEL_WIDTH / 2;
      if (x - half < clearFrom || x + half > right - DATE_LABEL_WIDTH - DATE_LABEL_GAP) continue;
      ticks.push({ date: dateOfDay(day), x, anchor: 'middle' });
      clearFrom = x + half + DATE_LABEL_GAP;
    }
    return [...ticks, { date: dateOfDay(this.lastDay()), x: right, anchor: 'end' }];
  });

  protected readonly summary = computed(() => {
    const last = this.points().at(-1)!;
    const first = dateOfDay(this.firstDay());
    return `${this.name()}, ${formatDate(first)} to ${formatDate(last.date)}, ending at ${formatMoney(last.cents)}`;
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const observer = new ResizeObserver(() => this.width.set(host.clientWidth));
    observer.observe(host);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  /** Reads out the point nearest across, and of those on one date, the nearest up or down. */
  protected readNearest(event: PointerEvent): void {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const across = event.clientX - box.left;
    const down = event.clientY - box.top;
    let nearest = 0;
    const plotted = this.plotted();
    plotted.forEach(({ x, y }, i) => {
      const best = plotted[nearest]!;
      const closer = Math.abs(x - across) - Math.abs(best.x - across);
      if (closer < 0 || (closer === 0 && Math.abs(y - down) < Math.abs(best.y - down))) nearest = i;
    });
    this.readIndex.set(nearest);
  }

  /** Moves the readout by one point; from none, to the last or the first. */
  protected step(by: 1 | -1): void {
    const last = this.points().length - 1;
    const i = this.readIndex() ?? (by === 1 ? -1 : last + 1);
    this.readIndex.set(Math.min(Math.max(i + by, 0), last));
  }

  private xOf(day: number): number {
    const share = (day - this.firstDay()) / (this.lastDay() + 1 - this.firstDay());
    return this.left() + share * (this.right() - this.left());
  }

  private yOf(cents: Cents): number {
    const ticks = this.moneyScale();
    const lowest = ticks[0]!;
    return BOTTOM - ((cents - lowest) / (ticks.at(-1)! - lowest)) * (BOTTOM - TOP);
  }
}

/** Round amounts, evenly spaced, that reach from `low` or below to `high` or above. */
function roundTicks(low: Cents, high: Cents): Cents[] {
  const rough = Math.max((high - low) / 4, 25); // never finer than a quarter
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((s) => s >= rough)!;
  const first = Math.floor(low / step);
  const last = Math.max(Math.ceil(high / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step + 0);
}
