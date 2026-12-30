// The form that adds or edits a Session or Transfer. What is typed and what became of
// saving it are the Draft's; Saves does the saving.
import { afterNextRender, Component, computed, ElementRef, inject, Injector, input, linkedSignal } from '@angular/core';
import { DateField } from './date-field.ts';
import type { Draft, FormField } from './draft.ts';
import { describeEntry, KINDS } from './entry-kinds.ts';
import { formatMoney, formatTimes } from './format.ts';
import { Results } from './results.ts';
import { Saves, type Question } from './saves.ts';
import { OVERSHADOWED, sheetName, sheetQuestion, Tries, VERDICTS } from './tries.ts';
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
        @if (kind().hasHours) {
          <typed-field name="hours" label="Hours" [(typed)]="draft().hours" [fault]="fault('hours')" />
        }
        @if (kind().hasHours && draft().fromCash()) {
          <typed-field name="buy-in" label="Total buy-in ($)" [(typed)]="draft().buyIn" [fault]="fault('buy-in')" />
          <typed-field name="cash-out" label="Cash-out ($)" [(typed)]="draft().cashOut" [fault]="fault('cash-out')" />
          <p>
            Result:
            <output>{{ workedOut() }}</output>
          </p>
        } @else {
          <div class="signs" role="radiogroup" [attr.aria-label]="kind().amount.sign">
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
            [label]="kind().amount.label"
            [(typed)]="draft().amount"
            [fault]="fault(kind().amount.field)"
          />
        }
        @if (kind().hasHours) {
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
              @if (discarding()) {
                <p>Discard it? It goes from this phone. Your sheet stays as it is.</p>
              } @else {
                <p>Is this another one?</p>
              }
            }
            @case ('changed') {
              <p>Nothing was written now: this row of your sheet has changed since it was loaded.</p>
              <dl>
                <dt>In the sheet now</dt>
                <dd>{{ outcome.now ? describe(outcome.now) : 'No whole ' + noun() }}</dd>
                <dt>You typed</dt>
                <dd>{{ describe(outcome.entry) }}</dd>
              </dl>
              <p>
                To correct it, go back to the list and open the right {{ noun() }} there.
                @if (results.loading()) {
                  The list is being loaded afresh.
                } @else if (results.trouble(results.lists()) !== null) {
                  The list could not be loaded afresh, so tap Try again there first.
                }
              </p>
            }
            @case ('failed') {
              <p>
                <strong>{{ words[verdict()!] }}.</strong>
                {{ describe(outcome.entry) }}. {{ outcome.message }}
                @if (verdict() === 'in doubt') {
                  Saving again checks the sheet first.
                } @else if (verdict() === 'overshadowed') {
                  {{ overshadowed }}
                }
              </p>
            }
            @case ('which-sheet') {
              <p>{{ describe(outcome.entry) }}. {{ askable() ? sheetQuestion(outcome.entry, results.madeUp()!) : otherSheet() }}</p>
            }
            @case ('gone') {
              <p>Nothing was sent from here now: this entry was saved, discarded or changed in another window of the app.</p>
            }
          }
        </div>
      }

      @if (tries.unkept().has(draft().id)) {
        <p class="outcome" role="alert">This phone could not keep the entry. If you close the app before it is saved, it is lost.</p>
      }

      <div class="actions">
        @if (outcome()?.kind === 'matching') {
          @if (discarding()) {
            <button type="button" (click)="saves.dontSave(draft())">Yes, discard it</button>
            <button type="button" (click)="discarding.set(false)">Keep it</button>
          } @else {
            <button type="button" class="main-action" (click)="save('matching')">Save anyway</button>
            <button type="button" (click)="dontSave()">Don’t save</button>
          }
        } @else if (over()) {
          <button type="button" class="main-action" (click)="saves.close()">{{ outcome()?.kind === 'gone' ? 'Back' : 'Back to the list' }}</button>
        } @else {
          @if (outcome()?.kind === 'which-sheet') {
            @if (askable()) {
              <button type="button" class="main-action" (click)="save('which-sheet')">Yes, save it</button>
            }
          } @else {
            <button type="submit" class="main-action" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save' }}</button>
          }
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

  protected readonly results = inject(Results);

  protected readonly kind = computed(() => KINDS[this.draft().kind]);
  protected readonly noun = computed(() => this.kind().noun);
  protected readonly heading = computed(() => `${this.draft().editing === null ? 'Add' : 'Edit'} ${this.noun()}`);
  protected readonly signs = computed(() => {
    const { above, below } = this.kind().amount;
    return [{ value: 1, label: above }, { value: -1, label: below }] as const;
  });
  protected readonly saving = computed(() => this.draft().state().kind === 'saving');
  /** The state, when it is one the player must answer or know about. */
  protected readonly outcome = computed(() => {
    const state = this.draft().state();
    return state.kind === 'typing' || state.kind === 'invalid' || state.kind === 'saving' ? null : state;
  });
  /** Whether the entry can be for the sheet on screen: not when it is known to be for the other. */
  protected readonly askable = computed(() => [null, this.results.madeUp()].includes(this.saves.saidOf(this.draft())));
  protected readonly otherSheet = computed(
    () => `This ${this.noun()} is for ${sheetName(!this.results.madeUp())}, and the app now shows ${sheetName(!!this.results.madeUp())}, so it can’t be sent from here now.`,
  );
  protected readonly verdict = computed(() => {
    const state = this.draft().state();
    if (state.kind !== 'failed') return null;
    // Another page may have dismissed the doubt: what the player reads here doesn't turn into "Not saved".
    if (state.inDoubt && this.tries.of(this.draft().id) === undefined) return 'in doubt';
    return this.tries.verdict(this.draft().id, { entry: state.entry, madeUp: this.draft().madeUp });
  });
  /** Whether the player is asked if the Unsaved Entry may go. Changing the entry takes the question away. */
  protected readonly discarding = linkedSignal({ source: () => this.draft().state(), computation: () => false });
  /** The row, or the Unsaved Entry, isn't what it was, so this form can only be left. */
  protected readonly over = computed(() => ['changed', 'gone'].includes(this.draft().state().kind));
  protected readonly workedOut = computed(() => {
    const cents = this.draft().workedOut();
    return cents === null ? '' : formatMoney(cents);
  });

  protected readonly describe = describeEntry;
  protected readonly times = formatTimes;
  protected readonly words = VERDICTS;
  protected readonly overshadowed = OVERSHADOWED;
  protected readonly sheetQuestion = sheetQuestion;

  protected fault(field: FormField): string | null {
    const state = this.draft().state();
    return state.kind === 'invalid' ? (state.faults.find((f) => f.field === field)?.message ?? null) : null;
  }

  /** An entry that was kept goes only once the player has said so twice; one just typed, at once. */
  protected dontSave(): void {
    if (this.draft().ofUnsaved) this.discarding.set(true);
    else this.saves.dontSave(this.draft());
  }

  protected save(yes: Question | null = null): void {
    void this.saves.save(this.draft(), yes);
    if (this.draft().state().kind === 'invalid') {
      afterNextRender(() => this.#element.querySelector<HTMLElement>('[aria-invalid]')?.focus(), {
        injector: this.#injector,
      });
    }
  }
}
