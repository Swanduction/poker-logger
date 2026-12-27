// Every try to save that may be in the sheet, for the whole page. Forms and notices ask
// here whether an entry is in doubt, and keep no word of it themselves, so no two places
// can disagree. A try outlives its form, and goes only when an answer settles it or the
// player dismisses it.
import { Injectable, signal } from '@angular/core';
import { sameEntry, type Entry } from './draft.ts';

/** One entry sent to be added, or to be written to a row. The same one sent again is the same try. */
export interface Sent {
  entry: Entry;
  /** The row an edit is for, or null for an add. */
  row: number | null;
}

export interface Try extends Sent {
  /** Whether a request for it is on the way. */
  sending: boolean;
  /** Whether it may be in the sheet: an answer was lost, and nothing has settled it since. */
  unknown: boolean;
}

export const sameTry = (a: Sent, b: Sent): boolean => a.row === b.row && sameEntry(a.entry, b.entry);

@Injectable({ providedIn: 'root' })
export class Tries {
  readonly #all = signal<Try[]>([]);
  readonly all = this.#all.asReadonly();

  /** The tries of these values that may be in the sheet, whichever row they were for. */
  doubts(entry: Entry): Try[] {
    return this.#all().filter((t) => t.unknown && sameEntry(t.entry, entry));
  }

  /** Whether these values are on their way, whichever row they are for. */
  sending(entry: Entry): boolean {
    return this.#all().some((t) => t.sending && sameEntry(t.entry, entry));
  }

  /** Call before sending. */
  send(sent: Sent): void {
    this.#change(sent, { sending: true });
  }

  /** The answer was lost, or didn't say whether it was saved. */
  doubt(sent: Sent): void {
    this.#change(sent, { sending: false, unknown: true });
  }

  /** The answer spoke of this sending only, not of one before it. */
  answered(sent: Sent): void {
    this.#change(sent, { sending: false });
  }

  /** The answer said whether the try is in the sheet. */
  settle(sent: Sent): void {
    this.#change(sent, { sending: false, unknown: false });
  }

  /**
   * A search of the whole sheet settles `doubts` too, except one sent or doubted again since
   * they were asked for: the search is older. One still on its way may yet be written, so it
   * stays. It is out of doubt only if the search found nothing, since a row it `found` may be
   * from an earlier sending of it.
   */
  settleAll(doubts: readonly Try[], found: boolean): void {
    this.#all.update((all) =>
      all.flatMap((t) => {
        if (!doubts.includes(t)) return [t];
        return t.sending ? [{ ...t, unknown: found }] : [];
      }),
    );
  }

  /** The player has seen to a doubt. It can't be done while these values are on their way. */
  dismiss(sent: Sent): void {
    if (!this.sending(sent.entry)) this.settle(sent);
  }

  #change(sent: Sent, to: Partial<Try>): void {
    this.#all.update((all) => {
      const before = all.find((t) => sameTry(t, sent));
      const now = { sending: false, unknown: false, ...before, ...sent, ...to };
      return [...all.filter((t) => t !== before), ...(now.sending || now.unknown ? [now] : [])];
    });
  }
}
