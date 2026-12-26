// Chooses the Period: a button for each named one, a form for custom dates, and Refresh.
import { Component, computed, inject, signal } from '@angular/core';
import { DateField } from './date-field.ts';
import { NAMED_PERIODS } from './periods.ts';
import { Results } from './results.ts';

@Component({
  selector: 'period-picker',
  imports: [DateField],
  template: `
    <div class="choices" role="group" aria-label="Period">
      @for (named of namedPeriods; track named.kind) {
        <button
          type="button"
          [attr.aria-pressed]="results.chosen().kind === named.kind"
          (click)="customOpen.set(false); results.choose({ kind: named.kind })"
        >
          {{ named.label }}
        </button>
      }
      <button
        type="button"
        [attr.aria-pressed]="results.chosen().kind === 'custom'"
        [attr.aria-expanded]="customOpen()"
        (click)="customOpen.set(!customOpen())"
      >
        Custom…
      </button>
      <button type="button" class="refresh" (click)="results.load()" [disabled]="results.loading()">Refresh</button>
    </div>
    @if (customOpen()) {
      <form class="custom-period" aria-label="Custom period" (submit)="$event.preventDefault(); apply()">
        <label>From <input type="date" [(typedDate)]="from" /></label>
        <label>To <input type="date" [(typedDate)]="to" /></label>
        <button type="submit" [disabled]="!valid()">Apply</button>
        @if (backwards()) {
          <p role="status">The end is before the start.</p>
        }
      </form>
    }
  `,
})
export class PeriodPicker {
  protected readonly results = inject(Results);
  protected readonly namedPeriods = NAMED_PERIODS;

  protected readonly customOpen = signal(false);
  /** A real date, or empty while what is typed isn't one. */
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly backwards = computed(() => this.bothTyped() && this.to() < this.from());
  protected readonly valid = computed(() => this.bothTyped() && !this.backwards());
  private readonly bothTyped = computed(() => this.from() !== '' && this.to() !== '');

  protected apply(): void {
    if (!this.valid()) return;
    this.customOpen.set(false);
    void this.results.choose({ kind: 'custom', from: this.from(), to: this.to() });
  }
}
