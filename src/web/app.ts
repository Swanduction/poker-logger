// The page's frame: the header, which view is open, what to do when loading fails, and
// the heading that says which Period the figures are for. What the results look like is
// each view's own.
//
// The open view is in the address (#sessions), so the phone's Back button works.
import { Component, computed, inject, signal } from '@angular/core';
import { FiguresView } from './figures-view.ts';
import { MonthTable } from './month-table.ts';
import { PeriodPicker } from './period-picker.ts';
import { choiceLabel, formatDates } from './periods.ts';
import { Results } from './results.ts';
import { SessionList } from './session-list.ts';
import { TransferList } from './transfer-list.ts';
import { TrendsView } from './trends-view.ts';

/** The views, first screen first. Those that follow the Period show the picker. */
const VIEWS = [
  { id: 'figures', label: 'Figures', followsPeriod: true },
  { id: 'trends', label: 'Trends', followsPeriod: true },
  { id: 'months', label: 'Months', followsPeriod: true },
  { id: 'sessions', label: 'Sessions', followsPeriod: false },
  { id: 'transfers', label: 'Transfers', followsPeriod: false },
] as const;

const viewInAddress = () => VIEWS.find(({ id }) => `#${id}` === location.hash) ?? VIEWS[0];

@Component({
  selector: 'app-root',
  imports: [FiguresView, MonthTable, PeriodPicker, SessionList, TransferList, TrendsView],
  host: { '(window:hashchange)': 'openViewInAddress()' },
  template: `
    <header class="page-header">
      <h1>Poker Logger</h1>
      @if (results.madeUp()) {
        <p class="made-up">Made-up data</p>
      }
    </header>
    <nav aria-label="Views">
      @for (each of views; track each.id) {
        <a [href]="'#' + each.id" [attr.aria-current]="each.id === view().id ? 'page' : null">{{ each.label }}</a>
      }
    </nav>
    <main>
      @if (view().followsPeriod) {
        <period-picker />
      }
      @if (results.error(); as error) {
        <div class="load-error" role="alert">
          <p>{{ error }}</p>
          <button type="button" (click)="results.load()" [disabled]="results.loading()">Try again</button>
        </div>
      }
      @if (view().followsPeriod) {
        @if (results.figures(); as figures) {
          <section aria-labelledby="period-heading">
            <h2 id="period-heading">{{ heading() }}</h2>
            @if (dates(); as dates) {
              <p class="muted dates">{{ dates }}</p>
            }
            @if (figures.answer.stats.sessionCount === 0) {
              <p>No Sessions in this period</p>
            }
            @if (view().id === 'figures') {
              <figures-view [stats]="figures.answer.stats" [unreadableRows]="figures.answer.unreadableRows" />
            } @else if (figures.answer.stats.sessionCount > 0) {
              @if (view().id === 'trends') {
                <trends-view [stats]="figures.answer.stats" />
              } @else {
                <month-table [months]="figures.answer.stats.months" />
              }
            }
          </section>
        } @else if (results.loading()) {
          <p class="muted" role="status">Loading…</p>
        }
      } @else if (results.answer(); as answer) {
        @if (view().id === 'sessions') {
          <session-list [sessions]="answer.sessions" />
        } @else {
          <transfer-list [transfers]="answer.transfers" />
        }
      } @else if (results.loading()) {
        <p class="muted" role="status">Loading…</p>
      }
    </main>
  `,
})
export class App {
  protected readonly results = inject(Results);
  protected readonly views = VIEWS;
  protected readonly view = signal<(typeof VIEWS)[number]>(viewInAddress());

  /** Both are of the figures on screen, not of the Period chosen since. */
  protected readonly heading = computed(() => {
    const figures = this.results.figures();
    return figures === null ? '' : choiceLabel(figures.choice);
  });
  /** The dates the figures cover, where the heading doesn't already say. */
  protected readonly dates = computed(() => {
    const figures = this.results.figures();
    if (figures === null || figures.choice.kind === 'custom') return null;
    const { from, to } = figures.period;
    return from === null || to === null ? null : formatDates({ from, to });
  });

  constructor() {
    void this.results.load();
  }

  protected openViewInAddress(): void {
    this.view.set(viewInAddress());
    scrollTo(0, 0);
  }
}
