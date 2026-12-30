// The frame of the page that has no server: the way to the player's Google sheet (signing in,
// picking it, renewing), Refresh, which view is open, and what to do when loading fails. It
// only shows; adding and editing come with #23.
//
// The open view is in the address (#sessions), so the phone's Back button works.
import { afterNextRender, Component, computed, inject, signal } from '@angular/core';
import { formatMoment } from './format.ts';
import { PeriodPicker } from './period-picker.ts';
import { choiceLabel } from './periods.ts';
import { ResultsView } from './results-view.ts';
import { Results } from './results.ts';
import { SheetResults } from './sheet-results.ts';
import { SignIn } from './sign-in.ts';
import { VIEWS, viewOf } from './views.ts';

/** How long the page may show only its name. */
const MOMENT_MS = 500;

const viewInAddress = () => viewOf(location.hash.slice(1));

@Component({
  selector: 'app-root',
  imports: [PeriodPicker, ResultsView],
  host: { '(window:hashchange)': 'openViewInAddress()', '(document:visibilitychange)': 'comeBack()' },
  template: `
    <header class="page-header">
      <h1>Poker Logger</h1>
      @if (signIn.usable() && signIn.sheet() !== null) {
        <button type="button" class="refresh" aria-label="Refresh" (click)="refresh()" [attr.aria-disabled]="results.loading() || null">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.7" />
            <path d="M20 3.7v5h-5" />
          </svg>
        </button>
      }
    </header>
    @if (signIn.sheet() !== null) {
      <nav aria-label="Views">
        @for (each of views; track each.id) {
          <a [href]="'#' + each.id" [attr.aria-current]="each.id === view().id ? 'page' : null">{{ each.label }}</a>
        }
      </nav>
    }
    <main>
      @if (error(); as error) {
        <div class="load-error" role="alert">
          <p>{{ error }}</p>
          <button type="button" (click)="results.load()" [disabled]="results.loading()">Try again</button>
        </div>
      }
      @if (toDo(); as toDo) {
        <div class="at-google">
          @if (toDo.why) {
            <p role="status">{{ toDo.why }}</p>
          }
          <button type="button" class="main-action" (click)="goOn()" [disabled]="signIn.picking()">{{ toDo.label }}</button>
          @if (signIn.message(); as message) {
            <p role="alert">{{ message }}</p>
          }
        </div>
      }
      @if (!signIn.known() && longWait()) {
        <p class="muted" role="status">Looking for your sign-in on this phone…</p>
      }
      @if (signIn.unkept()) {
        <p class="muted" role="status">
          This phone’s storage isn’t working, so it may not keep your sign-in or your sheet. The app works until you close it, and asks again the next time.
        </p>
      }
      @if (signIn.sheet() !== null) {
        @if (view().followsPeriod) {
          <div class="controls"><period-picker /></div>
        }
        @if (checking(); as checking) {
          <p class="muted" role="status">{{ checking }}</p>
        }
        <results-view [view]="view()" [editable]="false" />
      }
    </main>
    @if (signIn.picking()) {
      <!-- Above Google's picker: one that doesn't load gives no way out of its own. -->
      <div class="picker-way-out">
        <span>Picker empty, or an error?</span>
        <button type="button" (click)="signIn.closePicker()">Close the picker</button>
      </div>
    }
  `,
})
export class LiveApp {
  protected readonly results = inject(Results);
  protected readonly signIn = inject(SignIn);
  readonly #source = inject(SheetResults);
  protected readonly views = VIEWS;
  protected readonly view = signal(viewInAddress());

  /** The answer that what is on screen comes from. */
  readonly #shown = computed(() => (this.view().followsPeriod ? this.results.figures() : this.results.lists()));
  /** What went wrong with the last load, said of what is on screen. Without a sign-in, `toDo` says it all. */
  protected readonly error = computed(() => (this.#source.ready() ? this.results.trouble(this.#shown()) : null));
  /** Said while a load takes long, or from its start over figures of an earlier time. */
  protected readonly checking = computed(() => {
    const shown = this.#shown();
    if (shown === null || !this.results.loading() || this.error() !== null) return null;
    if (!this.results.slow() && !shown.kept) return null;
    return `Checking your sheet for changes. What is shown was loaded on ${formatMoment(shown.loadedAt)}.`;
  });

  /** The one thing to do at Google before figures can load, or null. */
  protected readonly toDo = computed((): { label: string; why?: string } | null => {
    if (!this.signIn.known()) return null;
    const picked = this.signIn.sheet() !== null;
    if (!this.signIn.usable()) return picked ? { label: 'Renew sign-in', why: this.#ranOut() } : { label: 'Sign in with Google' };
    if (!picked) return { label: 'Pick your sheet', why: 'The app can open only the sheet you pick.' };
    return this.error() !== null && this.#source.sheetAtFault() ? { label: 'Pick your sheet' } : null;
  });
  readonly #ranOut = computed(() => {
    const shown = this.#shown();
    const RAN_OUT = 'Your Google sign-in has run out.';
    if (shown !== null) return `${RAN_OUT} What is shown was loaded on ${formatMoment(shown.loadedAt)} and may be out of date.`;
    const label = this.view().followsPeriod ? choiceLabel(this.results.chosen()) : this.view().label;
    return this.results.askingPhone()
      ? `${RAN_OUT} This phone hasn’t given what it kept of ${label} yet.`
      : `${RAN_OUT} ${label} was never loaded on this phone, so there is nothing to show for it.`;
  });
  /** Whether the page has been open for a moment, so that a wait needs a word. */
  protected readonly longWait = signal(false);

  constructor() {
    this.signIn.onChanged = () => this.#loadIfPicked();
    void this.signIn.refresh().then(() => this.#loadIfPicked());
    setTimeout(() => this.longWait.set(true), MOMENT_MS);
    afterNextRender(() => this.signIn.loadScripts());
  }

  /** Does what `toDo` says, on to the next step where there is one. The window opens within the tap. */
  protected async goOn(): Promise<void> {
    if (!this.signIn.usable()) {
      if (!(await this.signIn.renew())) return;
      if (this.signIn.sheet() !== null) return this.results.load();
    }
    if (await this.signIn.pick()) await this.results.load();
  }

  /** Its button isn't `disabled` during a load, only said to be: that would take the keyboard's focus off it. */
  protected refresh(): void {
    if (!this.results.loading()) void this.results.load();
  }

  /** The app may have been in the background for days, or only behind Google's window. */
  protected async comeBack(): Promise<void> {
    if (document.visibilityState !== 'visible') return;
    await this.signIn.refresh();
    if (!this.signIn.picking() && !this.results.loading()) this.#loadIfPicked();
  }

  protected openViewInAddress(): void {
    this.view.set(viewInAddress());
    scrollTo(0, 0);
  }

  #loadIfPicked(): void {
    if (this.signIn.sheet() !== null) void this.results.load();
  }
}
