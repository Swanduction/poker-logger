// The form that adds or edits a Session or Transfer. What is typed and what became of
// saving it are the Draft's; Saves does the saving.
import { afterNextRender, Component, computed, ElementRef, inject, Injector, input } from '@angular/core';
import { DateField } from './date-field.ts';
import type { Draft, DraftState, FormField } from './draft.ts';
import { describeEntry, formatMoney, formatTimes } from './format.ts';
import { Saves } from './saves.ts';
import { Tries, VERDICTS } from './tries.ts';
import { TypedField } from './typed-field.ts';

@Component({
  selector: 'entry-form',
  imports: [DateField, TypedField],
  template: `
    <h2 id="form-heading">{{ heading() }}</h2>
    <form aria-labelledby="form-heading" novalidate (submit)="$event.preventDefault(); save()" (input)="saves.changed(draft())">
      <fieldset class="fields" [disabled]="saving() || over()">
        <div>
          <label>
            Date
            <input
              type="date"
              [(typedDate)]="draft().date"
              [attr.aria-invalid]="fault('date') ? true : null"
              [attr.aria-describedby]="fault('date') ? 'date-fault' : null"
            />
          </label>
          @if (fault('date'); as fault) {
            <p class="fault" id="date-fault">{{ fault }}</p>
          }
        </div>
        @if (isSession()) {
          <typed-field name="hours" label="Hours" [(typed)]="draft().hours" [fault]="fault('hours')" />
        }
        @if (isSession() && draft().fromCash()) {
          <typed-field name="buy-in" label="Total buy-in ($)" [(typed)]="draft().buyIn" [fault]="fault('buy-in')" />
          <typed-field name="cash-out" label="Cash-out ($)" [(typed)]="draft().cashOut" [fault]="fault('cash-out')" />
          <p>
            Result:
            <output>{{ workedOut() }}</output>
          </p>
        } @else {
          <div class="signs" role="radiogroup" [attr.aria-label]="isSession() ? 'Won or lost' : 'In or out'">
            @for (sign of signs(); track sign.value) {
              <label>
                <input
                  type="radio"
                  name="sign"
                  [checked]="draft().sign() === sign.value"
                  (change)="draft().sign.set(sign.value)"
                />
                {{ sign.label }}
              </label>
            }
          </div>
          <typed-field
            name="amount"
            [label]="isSession() ? 'Result ($)' : 'Amount ($)'"
            [(typed)]="draft().amount"
            [fault]="fault(isSession() ? 'Result' : 'amount')"
          />
        }
        @if (isSession()) {
          <button type="button" class="quiet" (click)="draft().fromCash.set(!draft().fromCash()); saves.changed(draft())">
            {{ draft().fromCash() ? 'Enter the Result instead' : 'Enter buy-in and cash-out instead' }}
          </button>
        }
      </fieldset>

      @if (outcome(); as outcome) {
        <div class="outcome" role="alert">
          @switch (outcome.kind) {
            @case ('matching') {
              <p>Your sheet already has this {{ noun() }}{{ times(outcome.matches.length) }}, so nothing was added now.</p>
              <ul>
                @for (match of outcome.matches; track $index) {
                  <li>{{ describe(match) }}</li>
                }
              </ul>
              <p>Is this another one?</p>
            }
            @case ('changed') {
              <p>Nothing was written now: this row of your sheet has changed since it was loaded.</p>
              <dl>
                <dt>In the sheet now</dt>
                <dd>{{ outcome.now ? describe(outcome.now) : 'No whole ' + noun() }}</dd>
                <dt>You typed</dt>
                <dd>{{ describe(outcome.entry) }}</dd>
              </dl>
              <p>To correct it, go back to the list, which is loaded afresh, and open the right {{ noun() }} there.</p>
            }
            @case ('failed') {
              <p>
                <strong>{{ words[verdict()!] }}.</strong>
                {{ describe(outcome.entry) }}. {{ outcome.message }}
                @if (verdict() === 'in doubt') {
                  Saving again checks the sheet first.
                } @else if (verdict() === 'overshadowed') {
                  Another try with the same values may be in your sheet.
                }
              </p>
            }
            @case ('gone') {
              <p>Nothing was sent from here: this entry was saved, discarded or changed in another window of the app.</p>
            }
          }
        </div>
      }

      @if (tries.unkept().has(draft().id)) {
        <p class="outcome" role="alert">This phone could not keep the entry. If you close the app before it is saved, it is lost.</p>
      }

      <div class="actions">
        @if (outcome()?.kind === 'matching') {
          <button type="button" class="main-action" (click)="save(true)">Save anyway</button>
          <button type="button" (click)="saves.dontSave(draft())">Don’t save</button>
        } @else if (over()) {
          <button type="button" class="main-action" (click)="saves.close()">{{ outcome()?.kind === 'gone' ? 'Back' : 'Back to the list' }}</button>
        } @else {
          <button type="submit" class="main-action" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save' }}</button>
          <button type="button" (click)="saves.close()">{{ saving() ? 'Close' : 'Cancel' }}</button>
        }
      </div>
    </form>
  `,
})
export class EntryForm {
  readonly draft = input.required<Draft>();
  protected readonly saves = inject(Saves);
  protected readonly tries = inject(Tries);
  readonly #element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly #injector = inject(Injector);

  protected readonly isSession = computed(() => this.draft().kind === 'session');
  protected readonly noun = computed(() => (this.isSession() ? 'Session' : 'Transfer'));
  protected readonly heading = computed(() => `${this.draft().editing === null ? 'Add' : 'Edit'} ${this.noun()}`);
  protected readonly signs = computed(() =>
    this.isSession()
      ? ([{ value: 1, label: 'Won' }, { value: -1, label: 'Lost' }] as const)
      : ([{ value: 1, label: 'Money in' }, { value: -1, label: 'Money out' }] as const),
  );
  protected readonly saving = computed(() => this.draft().state().kind === 'saving');
  /** The state, when it is one the player must answer or know about. */
  protected readonly outcome = computed(() => {
    const state = this.draft().state();
    return ['matching', 'changed', 'failed', 'gone'].includes(state.kind)
      ? (state as Extract<DraftState, { kind: 'matching' | 'changed' | 'failed' | 'gone' }>)
      : null;
  });
  protected readonly verdict = computed(() => {
    const state = this.draft().state();
    if (state.kind !== 'failed') return null;
    // Another page may have dismissed the doubt: what the player reads here doesn't turn into "Not saved".
    if (state.inDoubt && this.tries.of(this.draft().id) === undefined) return 'in doubt';
    return this.tries.verdict(this.draft().id, { entry: state.entry, madeUp: this.draft().madeUp !== false });
  });
  /** The row, or the Unsaved Entry, isn't what it was, so this form can only be left. */
  protected readonly over = computed(() => ['changed', 'gone'].includes(this.draft().state().kind));
  protected readonly workedOut = computed(() => {
    const cents = this.draft().workedOut();
    return cents === null ? '' : formatMoney(cents);
  });

  protected readonly describe = describeEntry;
  protected readonly times = formatTimes;
  protected readonly words = VERDICTS;

  protected fault(field: FormField): string | null {
    const state = this.draft().state();
    return state.kind === 'invalid' ? (state.faults.find((f) => f.field === field)?.message ?? null) : null;
  }

  protected save(confirmed = false): void {
    void this.saves.save(this.draft(), { confirmed });
    if (this.draft().state().kind === 'invalid') {
      afterNextRender(() => this.#element.querySelector<HTMLElement>('[aria-invalid]')?.focus(), {
        injector: this.#injector,
      });
    }
  }
}
