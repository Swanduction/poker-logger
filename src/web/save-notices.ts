// What the player should know whatever screen is open: what is kept on this phone because
// the sheet isn't known to hold it, and how saves ended whose form is no longer on screen.
// While a form is open, the Unsaved Entries are a line each, with nothing to tap.
//
// Each notice's data-row, the row it is about or `add`, is there for e2e/doubts.spec.ts alone.
import { Component, computed, inject, signal } from '@angular/core';
import type { Draft } from './draft.ts';
import { describeEntry, KINDS } from './entry-kinds.ts';
import { formatTimes } from './format.ts';
import { Results } from './results.ts';
import { NOT_NOTED, Saves, type Notice } from './saves.ts';
import { OVERSHADOWED, sheetQuestion, Tries, VERDICTS, type Sent, type Try } from './tries.ts';

@Component({
  selector: 'save-notices',
  template: `
    @if (tries.unreadable()) {
      <div class="notice unsaved" role="alert">
        <p><strong>This phone’s storage could not be read.</strong> If any entries were kept on it, they are not shown here.</p>
        <div class="actions"><button type="button" (click)="tries.refresh()">Look again</button></div>
      </div>
    }
    @for (bad of tries.damaged(); track bad.key) {
      <div class="notice unsaved" role="alert">
        <p><strong>An entry kept on this phone can’t be read.</strong> It may or may not be in your sheet. This is what is left of it:</p>
        <p><code>{{ bad.text }}</code></p>
        <div class="actions">
          @if (discarding() === bad.key) {
            <button type="button" (click)="tries.dropDamaged(bad)">Yes, discard it</button>
            <button type="button" (click)="discarding.set(null)">Keep it</button>
          } @else {
            <button type="button" (click)="discarding.set(bad.key)">Discard</button>
          }
        </div>
      </div>
    }
    @if (unsaved().length > 0) {
      <section aria-labelledby="unsaved-heading">
        <h2 id="unsaved-heading">Kept on this phone</h2>
        @if (saves.open() === null) {
          <p class="muted">The figures and lists leave these out. Nothing is sent until you tap.</p>
        }
        @for (each of unsaved(); track each.id) {
          <div class="notice unsaved" role="alert" data-row="add">
            <p><strong>{{ headline(each) }}:</strong> {{ describe(each) }}</p>
            @if (saves.open() === null) {
              @if (each.sending) {
                @if (each.unknown) {
                  <p>Saving it again…</p>
                }
              } @else if (saysMatching(each)) {
                <p>Your sheet already has this {{ noun(each) }}{{ times(matches(each)) }}. Is this another one?</p>
              } @else {
                @if (reason(each); as reason) {
                  <p>{{ reason }}</p>
                }
                @if (asksSheet(each)) {
                  <p>{{ sheetQuestion(each.entry, results.madeUp()!) }}</p>
                } @else if (each.unknown) {
                  <p>Retry checks the sheet first.</p>
                }
              }
              @if (tries.unkept().has(each.id)) {
                <p>This phone could not keep it: if you close the app before it is saved, it is lost.</p>
              }
              @if (discarding() === each.id && !busy(each)) {
                <p>Discard it? It goes from this phone. Your sheet stays as it is.</p>
                <div class="actions">
                  <button type="button" [disabled]="tries.sending(each)" (click)="tries.drop(each)">Yes, discard it</button>
                  <button type="button" (click)="discarding.set(null)">Keep it</button>
                </div>
              } @else {
                <div class="actions">
                  @if (saysMatching(each)) {
                    <button type="button" [disabled]="busy(each)" (click)="saves.retry(each, 'matching')">Save anyway</button>
                  } @else if (asksSheet(each)) {
                    <button type="button" [disabled]="busy(each)" (click)="saves.retry(each, 'which-sheet')">Yes, save it</button>
                  } @else {
                    <button type="button" [disabled]="busy(each)" (click)="saves.retry(each)">Retry</button>
                  }
                  <button type="button" [disabled]="busy(each)" (click)="edit(each)">Edit</button>
                  <button type="button" [disabled]="busy(each) || tries.sending(each)" (click)="discarding.set(each.id)">Discard</button>
                </div>
              }
            }
          </div>
        }
      </section>
    }
    @for (each of words(); track each.id) {
      @if (each.sending && !each.unknown) {
        <div class="notice" role="status" [attr.data-row]="each.row">
          <p><strong>{{ headline(each) }}:</strong> {{ describe(each) }}</p>
        </div>
      } @else {
        <div class="notice unsaved" role="alert" [attr.data-row]="each.row ?? 'add'">
          <p><strong>{{ headline(each) }}:</strong> {{ describe(each) }}</p>
          @if (reason(each); as reason) {
            <p>{{ reason }}</p>
          }
          @if (each.unknown) {
            <p>Look for it in the list before you enter it again.</p>
          }
          <div class="actions">
            <button type="button" [disabled]="tries.sending(each)" (click)="tries.drop(each)">Dismiss</button>
          </div>
        </div>
      }
    }
    @for (notice of saves.notices(); track notice) {
      <div class="notice" [attr.data-row]="notice.row ?? 'add'" [class.unsaved]="notice.outcome.kind !== 'saved'" [attr.role]="notice.outcome.kind === 'saved' ? 'status' : 'alert'">
        <p>
          <strong>{{ outcomeWords(notice) }}:</strong> {{ describe(notice) }}
        </p>
        @if (outcomeReason(notice); as reason) {
          <p>{{ reason }}</p>
        }
        <div class="actions">
          <button type="button" (click)="saves.dismiss(notice)">Dismiss</button>
        </div>
      </div>
    }
  `,
})
export class SaveNotices {
  protected readonly saves = inject(Saves);
  protected readonly tries = inject(Tries);
  protected readonly results = inject(Results);
  /** What the player is asked about discarding: a try's ID, or a damaged entry's key. */
  protected readonly discarding = signal<IDBValidKey | null>(null);

  readonly #shown = computed(() => {
    const form = this.saves.open();
    return this.tries.all().filter((t) => form === null || !tellsOf(form, t));
  });
  protected readonly unsaved = computed(() => this.#shown().filter((t) => t.typed !== null));
  /** The word about edits, and about values an Unsaved Entry had before it was edited. */
  protected readonly words = computed(() => this.#shown().filter((t) => t.typed === null));

  /** Whether an entry can't be touched: a request for it is on the way, from here or another page. */
  protected busy({ id, sending }: Try): boolean {
    return sending || this.saves.underWay(id);
  }

  /**
   * Whether to say that the sheet has rows that match: not while another than the one searched is
   * on screen, nor of an entry that doesn't say which sheet it is for.
   */
  protected saysMatching({ last, madeUp }: Try): boolean {
    return last?.kind === 'matching' && madeUp !== null && (this.results.madeUp() ?? madeUp) === madeUp;
  }

  /** Whether to ask if an entry is for the sheet the app shows: nobody knew which that was when it was saved. */
  protected asksSheet({ madeUp }: Try): boolean {
    return madeUp === null && this.results.madeUp() !== null;
  }

  protected edit({ id }: Try): void {
    location.hash = `#unsaved-${id}`;
  }

  /** Says which are edits: an add and an edit of the same values can end differently. */
  protected describe({ entry, row }: Sent): string {
    return describeEntry(entry) + (row === null ? '' : ' (edit)');
  }

  protected noun({ entry }: Sent): string {
    return KINDS[entry.kind].noun;
  }

  protected matches({ last }: Try): number {
    return last?.kind === 'matching' ? last.matches.length : 0;
  }

  protected headline(each: Try): string {
    const { id, last, unknown, sending } = each;
    return last?.kind === 'matching' && !unknown && !sending ? 'Not added now' : VERDICTS[this.tries.verdict(id, each)];
  }

  /** What the last answer said, and what makes this one's words uncertain. */
  protected reason(each: Try): string {
    const { id, last } = each;
    const said =
      last?.kind === 'failed' ? last.message
      : last?.kind === 'invalid' ? last.faults.map(({ message }) => message).join(' ')
      : last?.kind === 'matching' ? this.#matchedElsewhere(each)
      : '';
    const other = this.tries.verdict(id, each) === 'overshadowed' ? OVERSHADOWED : '';
    return [said, other].filter((text) => text !== '').join(' ');
  }

  /** Of rows that match in a sheet that isn't, or needn't be, the one on screen. Without a word of its sheet, an entry reaches made-up data only. */
  #matchedElsewhere(each: Try): string {
    const found = `${each.madeUp === false ? 'Your own sheet' : 'The app’s made-up data'} already had this ${this.noun(each)} when it was sent.`;
    return each.madeUp === null && this.results.madeUp() === null ? `${found} Once the app has loaded, it asks which sheet this one is for.` : found;
  }

  protected outcomeWords({ outcome }: Notice): string {
    return { saved: 'Saved', changed: 'Not written now', 'not-noted': 'Not sent' }[outcome.kind];
  }

  protected outcomeReason({ outcome }: Notice): string | null {
    if (outcome.kind === 'saved') return null;
    if (outcome.kind === 'not-noted') return NOT_NOTED;
    const now = outcome.now === null ? 'nothing the app can read' : describeEntry(outcome.now);
    return `The row has changed in your sheet since it was loaded. It now holds ${now}.`;
  }

  protected readonly times = formatTimes;
  protected readonly sheetQuestion = sheetQuestion;
}

/** Whether an open form says itself what there is to say of a try. While it saves, it says nothing of a doubt. */
function tellsOf(form: Draft, { id, unknown }: Try): boolean {
  const { kind } = form.state();
  return form.id === id && (kind === 'saving' ? !unknown : kind === 'matching' || kind === 'failed');
}
