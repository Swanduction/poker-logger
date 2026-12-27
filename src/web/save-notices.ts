// What the player should know whatever screen is open: tries that may be in the sheet, and
// how saves ended whose form is no longer on screen.
import { Component, computed, inject } from '@angular/core';
import { sameEntry } from './draft.ts';
import { describeEntry } from './format.ts';
import { Saves, saysNotSaved, type Notice } from './saves.ts';
import { Tries, type Sent } from './tries.ts';

@Component({
  selector: 'save-notices',
  template: `
    @for (each of elsewhere(); track each) {
      @if (!each.unknown) {
        <div class="notice" role="status" [attr.data-row]="each.row">
          <p><strong>Still saving:</strong> {{ describe(each) }}</p>
        </div>
      } @else {
        <div class="notice unsaved" role="alert" [attr.data-row]="each.row">
          <p><strong>It may have been saved:</strong> {{ describe(each) }}</p>
          <p>Look for it in the list before you enter it again.</p>
          <div class="actions">
            <button type="button" [disabled]="tries.sending(each.entry)" (click)="tries.dismiss(each)">Dismiss</button>
          </div>
        </div>
      }
    }
    @for (notice of saves.notices(); track notice) {
      <div class="notice" [attr.data-row]="notice.row" [class.unsaved]="notice.outcome.kind !== 'saved'" [attr.role]="notice.outcome.kind === 'saved' ? 'status' : 'alert'">
        <p>
          <strong>{{ headline(notice) }}</strong> {{ describe(notice) }}
        </p>
        @if (reason(notice); as reason) {
          <p>{{ reason }}</p>
        }
        <div class="actions">
          @if (notice.draft; as draft) {
            <a [href]="draft.address">Open the form</a>
          }
          <button type="button" [disabled]="tries.sending(notice.entry)" (click)="saves.dismiss(notice)">Dismiss</button>
        </div>
      </div>
    }
  `,
})
export class SaveNotices {
  protected readonly saves = inject(Saves);
  protected readonly tries = inject(Tries);

  /** The tries that neither the open form nor a notice below is speaking of. */
  protected readonly elsewhere = computed(() => {
    const form = this.saves.open()?.state();
    const told = this.saves.notices().filter((n) => saysNotSaved(n.outcome));
    return this.tries.all().filter(({ entry, unknown }) => {
      const byForm = form?.kind === (unknown ? 'failed' : 'saving') && sameEntry(form.entry, entry);
      return !byForm && !(unknown && told.some((n) => sameEntry(n.entry, entry)));
    });
  });

  /** Says which are edits: an add and an edit of the same values can end differently. */
  protected describe({ entry, row }: Sent): string {
    return describeEntry(entry) + (row === null ? '' : ' (edit)');
  }

  protected headline({ entry, outcome }: Notice): string {
    switch (outcome.kind) {
      case 'saved':
        return 'Saved:';
      case 'matching':
        return 'Not added now:';
      case 'changed':
        return 'Not written now:';
      case 'invalid':
      case 'failed':
        return this.tries.doubts(entry).length > 0 ? 'It may have been saved:' : 'Not saved:';
    }
  }

  protected reason({ outcome, entry }: Notice): string | null {
    switch (outcome.kind) {
      case 'saved':
        return null;
      case 'invalid':
        return outcome.faults.map(({ message }) => message).join(' ');
      case 'matching':
        return `Your sheet already has this ${entry.kind === 'session' ? 'Session' : 'Transfer'}.`;
      case 'changed': {
        const now = outcome.now === null ? 'nothing the app can read' : describeEntry(outcome.now);
        return `The row has changed in your sheet since it was loaded. It now holds ${now}.`;
      }
      case 'failed':
        return outcome.message;
    }
  }
}
