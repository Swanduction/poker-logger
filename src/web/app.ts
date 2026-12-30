// The page's frame: the header with Refresh, which view is open, the ways to add an Entry,
// what to do when loading fails, and the heading that says which Period the figures are
// for. What the results look like is each view's own.
//
// The open view or form is in the address (#sessions, #add-session), so the phone's Back
// button works.
import { Component, computed, inject, signal } from '@angular/core';
import { AddBar } from './add-bar.ts';
import { EntryForm } from './entry-form.ts';
import { FiguresView } from './figures-view.ts';
import { formatMoment } from './format.ts';
import { MonthTable } from './month-table.ts';
import { PeriodPicker } from './period-picker.ts';
import { choiceLabel, formatDates } from './periods.ts';
import { Results } from './results.ts';
import { SaveNotices } from './save-notices.ts';
import { Saves, viewBehind } from './saves.ts';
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

/** A form's address gives the view behind it, for when that form can't be opened. */
const viewInAddress = () => {
  const id = viewBehind(location.hash) ?? location.hash.slice(1);
  return VIEWS.find((view) => view.id === id) ?? VIEWS[0];
};

@Component({
  selector: 'app-root',
  imports: [AddBar, EntryForm, FiguresView, MonthTable, PeriodPicker, SaveNotices, SessionList, TransferList, TrendsView],
  host: { '(window:hashchange)': 'openViewInAddress()' },
  template: `
    <header class="page-header">
      <h1>Poker Logger</h1>
      @if (results.madeUp()) {
        <p class="made-up">Made-up data</p>
      }
      @if (saves.open() === null) {
        <button type="button" class="refresh" aria-label="Refresh" (click)="refresh()" [attr.aria-disabled]="results.loading() || null">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.7" />
            <path d="M20 3.7v5h-5" />
          </svg>
        </button>
      }
    </header>
    <nav aria-label="Views">
      @for (each of views; track each.id) {
        <a [href]="'#' + each.id" [attr.aria-current]="saves.open() === null && each.id === view().id ? 'page' : null">{{ each.label }}</a>
      }
    </nav>
    <main>
      <save-notices />
      @if (saves.open(); as draft) {
        <entry-form [draft]="draft" />
      } @else {
        <div class="controls">
          @if (view().followsPeriod) {
            <period-picker />
          }
          <p class="add-links">
            <a href="#add-session" class="main-action">Add Session</a>
            <a href="#add-transfer">Add Transfer</a>
          </p>
        </div>
        @if (error(); as error) {
          <div class="load-error" role="alert">
            <p>{{ error }}</p>
            <button type="button" (click)="results.load()" [disabled]="results.loading()">Try again</button>
          </div>
        }
        @if (checking(); as checking) {
          <p class="muted" role="status">{{ checking }}</p>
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
        } @else if (results.lists()?.answer; as answer) {
          @if (view().id === 'sessions') {
            <session-list [sessions]="answer.sessions" />
          } @else {
            <transfer-list [transfers]="answer.transfers" />
          }
        } @else if (results.loading()) {
          <p class="muted" role="status">Loading…</p>
        }
      }
    </main>
  `,
})
export class App {
  protected readonly results = inject(Results);
  protected readonly saves = inject(Saves);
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
    const { from, to } = figures.answer.stats.period;
    return from === null || to === null ? null : formatDates({ from, to });
  });

  /** The answer that what is on screen comes from. */
  readonly #shown = computed(() => (this.view().followsPeriod ? this.results.figures() : this.results.lists()));
  /** What went wrong with the last load, said of what is on screen. */
  protected readonly error = computed(() => this.results.trouble(this.#shown()));
  /** Said of what is on screen while a load takes long, unless `error` says how old it is. */
  protected readonly checking = computed(() => {
    const shown = this.#shown();
    if (shown === null || !this.results.slow() || this.error() !== null) return null;
    return `Checking your sheet for changes. What is shown was loaded on ${formatMoment(shown.loadedAt)}.`;
  });

  constructor() {
    this.saves.show(location.hash);
    void this.results.load();
    // The app may have been in the background for days.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.results.load();
    });
  }

  /** Its button isn't `disabled` during a load, only said to be: that would take the keyboard's focus off it. */
  protected refresh(): void {
    if (!this.results.loading()) void this.results.load();
  }

  protected openViewInAddress(): void {
    this.saves.show(location.hash);
    this.view.set(viewInAddress());
    scrollTo(0, 0);
  }
}
