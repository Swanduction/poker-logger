// The page's frame: the header with Refresh, which view is open, the ways to add an Entry,
// and what to do when loading fails. What the results look like is results-view.ts's.
//
// The open view or form is in the address (#sessions, #add-session), so the phone's Back
// button works.
import { Component, computed, inject, signal } from '@angular/core';
import { AddBar } from './add-bar.ts';
import { EntryForm } from './entry-form.ts';
import { formatMoment } from './format.ts';
import { PeriodPicker } from './period-picker.ts';
import { ResultsView } from './results-view.ts';
import { Results } from './results.ts';
import { SaveNotices } from './save-notices.ts';
import { Saves, viewBehind } from './saves.ts';
import { VIEWS, viewOf } from './views.ts';

/** A form's address gives the view behind it, for when that form can't be opened. */
const viewInAddress = () => viewOf(viewBehind(location.hash) ?? location.hash.slice(1));

@Component({
  selector: 'app-root',
  imports: [AddBar, EntryForm, PeriodPicker, ResultsView, SaveNotices],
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
        <results-view [view]="view()" />
      }
    </main>
  `,
})
export class App {
  protected readonly results = inject(Results);
  protected readonly saves = inject(Saves);
  protected readonly views = VIEWS;
  protected readonly view = signal(viewInAddress());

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
