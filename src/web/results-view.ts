// One view of the results: the Period's figures, graphs or months under the heading that says
// which Period they are for, or one of the two lists.
import { Component, computed, inject, input } from '@angular/core';
import { FiguresView } from './figures-view.ts';
import { MonthTable } from './month-table.ts';
import { choiceLabel, formatDates } from './periods.ts';
import { Results } from './results.ts';
import { SessionList } from './session-list.ts';
import { TransferList } from './transfer-list.ts';
import { TrendsView } from './trends-view.ts';
import type { View } from './views.ts';

@Component({
  selector: 'results-view',
  imports: [FiguresView, MonthTable, SessionList, TransferList, TrendsView],
  template: `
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
    } @else if (results.lists()?.answer; as answer) {
      @if (view().id === 'sessions') {
        <session-list [sessions]="answer.sessions" [editable]="editable()" />
      } @else {
        <transfer-list [transfers]="answer.transfers" [editable]="editable()" />
      }
    } @else if (results.loading()) {
      <p class="muted" role="status">Loading…</p>
    }
  `,
})
export class ResultsView {
  readonly view = input.required<View>();
  /** Whether the lists' rows open a form to edit them. */
  readonly editable = input(true);
  protected readonly results = inject(Results);

  /** Both are of the figures on screen, not of the Period chosen since. */
  protected readonly heading = computed(() => {
    const figures = this.results.figures();
    return figures === null ? '' : choiceLabel(figures.choice);
  });
  /** The dates the figures cover, where the heading doesn't already say. */
  protected readonly dates = computed(() => {
    const figures = this.results.figures();
    if (figures === null || figures.choice.kind === 'custom') return null;
    const { from, to } = figures.answer.stats.period;
    return from === null || to === null ? null : formatDates({ from, to });
  });
}
