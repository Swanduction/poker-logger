// The forms for adding and editing, and the saves they start. A save belongs here rather
// than to its form, so leaving the form neither cancels it nor loses its outcome: that is
// shown as a notice on whatever screen is open.
//
// A form has an address of its own (#add-session, #edit-transfer-3), so the phone's Back
// button leaves it. A form that is left is forgotten, unless its save is still under way,
// or it is an add whose save ended badly meanwhile. A left edit is never kept: saved
// later, it could overwrite a newer correction.
//
// What may be in the sheet though no answer says so is kept in Tries, never in a form.
import { inject, Injectable, signal } from '@angular/core';
import type { AddOutcome, EditOutcome, InRow, Session, Transfer } from '../sheet/index.ts';
import { api, ApiError } from './api.ts';
import { Draft, type DraftState, type Entry, type EntryKind, type RowEntry } from './draft.ts';
import { todayOnPhone } from './periods.ts';
import { Results } from './results.ts';
import { sameTry, Tries, type Sent, type Try } from './tries.ts';

/** How a save ended: `saved`, or the state its form then shows. */
type Outcome = { kind: 'saved' } | Extract<DraftState, { kind: 'invalid' | 'matching' | 'changed' | 'failed' }>;

/** How a save ended, for the player, once its form isn't there to say so. */
export interface Notice extends Sent {
  outcome: Outcome;
  /** The form to go back to, for an add that wasn't saved. */
  draft: Draft | null;
}

/** Whether an outcome is told as "Not saved", or as "It may have been saved" while its entry is in doubt. */
export const saysNotSaved = ({ kind }: Outcome): boolean => kind === 'failed' || kind === 'invalid';

const FORM_ADDRESS = /^#(?:add-(session|transfer)|edit-(session|transfer)-(\d+))$/;

/** The view that lists what an address's form is about, or null when it isn't a form's. */
export function listBehind(address: string): 'sessions' | 'transfers' | null {
  const [, adding, editing] = FORM_ADDRESS.exec(address) ?? [];
  const kind = adding ?? editing;
  return kind === undefined ? null : kind === 'session' ? 'sessions' : 'transfers';
}

@Injectable({ providedIn: 'root' })
export class Saves {
  readonly #results = inject(Results);
  readonly #tries = inject(Tries);
  readonly #open = signal<Draft | null>(null);
  readonly #notices = signal<Notice[]>([]);
  /** The forms that are open, saving, or waiting for the player to come back, by address. */
  readonly #drafts = new Map<string, Draft>();

  /** The form on screen, or null. */
  readonly open = this.#open.asReadonly();
  readonly notices = this.#notices.asReadonly();

  /** Puts the form at `address` on screen; none when the address isn't a form's. */
  show(address: string): void {
    const before = this.#open();
    const next = this.#drafts.get(address) ?? this.#draftAt(address);
    // An address whose form can't be opened, as after a reload, becomes its list's. Left as
    // it is, tapping that row in the list would go nowhere.
    const list = listBehind(address);
    if (next === null && list !== null) history.replaceState(null, '', `#${list}`);
    if (next === before) return;
    if (before !== null && before.state().kind !== 'saving') this.#drafts.delete(before.address);
    if (next !== null) {
      this.#drafts.set(address, next);
      // The form itself says how its save went, and "Saved" is old news by now.
      this.#notices.update((all) => all.filter((n) => n.draft !== next && n.outcome.kind !== 'saved'));
    }
    this.#open.set(next);
  }

  /** The player has seen a notice. An unsaved add goes with it, and the doubt it spoke of. */
  dismiss(notice: Notice): void {
    this.#notices.update((all) => all.filter((n) => n !== notice));
    if (notice.draft !== null) this.#drafts.delete(notice.draft.address);
    if (saysNotSaved(notice.outcome)) this.#tries.dismiss(notice);
  }

  /** The player changed something in a form, so an answer about its old values no longer holds. */
  changed(draft: Draft): void {
    const { kind } = draft.state();
    if (kind === 'invalid' || kind === 'matching') draft.state.set({ kind: 'typing' });
  }

  /**
   * Saves what a form holds. `confirmed` is the player's answer when the form asks whether
   * to add it though a row matches. Every other save, a second try included, is checked by
   * the sheet from the start. An edit whose row had changed is never sent again: the player
   * opens the entry afresh from the list.
   */
  async save(draft: Draft, { confirmed = false } = {}): Promise<void> {
    const asked = draft.state();
    if (asked.kind === 'saving' || asked.kind === 'changed') return; // a double tap, or done for
    const read = draft.read(todayOnPhone());
    if (!read.ok) {
      draft.state.set({ kind: 'invalid', faults: read.faults });
      return;
    }
    const { entry } = read;
    const sent = { entry, row: draft.editing?.value.row ?? null };
    const doubts = this.#tries.doubts(entry);
    const addAnyway = confirmed && asked.kind === 'matching';
    this.#tries.send(sent);
    // What a notice says of its last answer no longer holds: this one may be saved.
    this.#notices.update((all) => all.filter((n) => !sameTry(n, sent)));
    draft.state.set({ kind: 'saving', entry });
    let ended: Outcome;
    try {
      ended =
        draft.editing === null
          ? added(entry.kind, await sendAdd(entry, addAnyway))
          : edited(entry, await sendEdit(draft.editing, entry));
    } catch (err) {
      ended = failure(err, entry);
      if (!(err instanceof ApiError)) console.error(err); // a fault of the page's own
    }
    this.#settle(sent, ended, { doubts, addAnyway });
    this.#end(draft, sent, ended);
  }

  /**
   * Tells Tries what an answer says of what was sent, and of `doubts`, those there were of
   * the same values when it was sent. Only these answers settle any:
   * - added: the whole sheet was searched and held no such row, so none of them was there;
   * - matching: the whole sheet was searched, and the player is shown every such row, but
   *   not which try wrote it, so one being sent again stays in doubt;
   * - edited: the row holds these values now, so there is no "may" about that edit. Its
   *   check reads one position, so it says nothing of the others.
   * Added by "Save anyway" skips the search, so it says nothing of any before it. Rows
   * move, so `changed` settles nothing. A refusal or a failure didn't check the sheet.
   */
  #settle(sent: Sent, outcome: Outcome, { doubts, addAnyway }: { doubts: Try[]; addAnyway: boolean }): void {
    const saved = outcome.kind === 'saved';
    const isAdd = sent.row === null;
    if (outcome.kind === 'matching' || (saved && isAdd && !addAnyway)) {
      this.#tries.settle(sent);
      this.#tries.settleAll(doubts, outcome.kind === 'matching');
      // A notice that one of them may have been saved has had its answer. Left there, it would say "Not saved".
      const still = this.#tries.doubts(sent.entry);
      const settled = doubts.filter((d) => !still.some((t) => sameTry(t, d)));
      this.#notices.update((all) =>
        all.filter((n) => !saysNotSaved(n.outcome) || !settled.some((d) => sameTry(d, n))),
      );
    } else if (saved && !isAdd) this.#tries.settle(sent);
    else if (outcome.kind === 'failed' && outcome.unknown) this.#tries.doubt(sent);
    else this.#tries.answered(sent);
  }

  #end(draft: Draft, sent: Sent, outcome: Outcome): void {
    const onScreen = this.#open() === draft;
    const saved = outcome.kind === 'saved';
    // A saved form stays as it is, locked, for the moment it takes to close.
    if (!saved) draft.state.set(outcome);
    if (saved || !onScreen) {
      const back = saved || draft.editing !== null ? null : draft;
      const notice = { ...sent, outcome, draft: back };
      this.#notices.update((all) => [...all, notice]);
      if (back === null) this.#drafts.delete(draft.address);
    }
    if (saved && onScreen) this.close();

    if (saved) void this.#results.loadAfterSave();
    // The sheet holds, or may hold, what the page hasn't loaded.
    else if (outcome.kind === 'matching' || outcome.kind === 'changed' || (outcome.kind === 'failed' && outcome.unknown)) {
      void this.#results.load();
    }
  }

  /** Leaves the form on screen for the list it belongs to, or the first screen after an add. */
  close(): void {
    const draft = this.#open();
    if (draft === null) return;
    // Replaced, so that Back doesn't open the form again.
    location.replace(draft.editing === null ? '#figures' : `#${listBehind(draft.address)}`);
  }

  /** A new form for an address, or null when it isn't a form's or its row isn't loaded. */
  #draftAt(address: string): Draft | null {
    const [, adding, editing, row] = FORM_ADDRESS.exec(address) ?? [];
    if (adding !== undefined) return new Draft(address, adding as EntryKind, { today: todayOnPhone() });
    const loaded = this.#results.answer();
    if (editing === undefined || loaded === null) return null;
    const inRow = (rows: InRow<Session | Transfer>[]) => rows.find((r) => r.row === Number(row));
    const value = inRow(editing === 'session' ? loaded.sessions : loaded.transfers);
    return value === undefined
      ? null
      : new Draft(address, editing as EntryKind, { editing: { kind: editing, value } as RowEntry });
  }
}

const sendAdd = (entry: Entry, addAnyway: boolean): Promise<AddOutcome<Session | Transfer>> =>
  entry.kind === 'session'
    ? api.addSession({ ...entry.value, addAnyway })
    : api.addTransfer({ ...entry.value, addAnyway });

function sendEdit(editing: RowEntry, to: Entry): Promise<EditOutcome<Session | Transfer>> {
  const { row, ...expected } = editing.value;
  return to.kind === 'session'
    ? api.editSession(row, { expected: expected as Session, to: to.value })
    : api.editTransfer(row, { expected: expected as Transfer, to: to.value });
}

const added = (kind: EntryKind, outcome: AddOutcome<Session | Transfer>): Outcome =>
  outcome.kind === 'added'
    ? { kind: 'saved' }
    : { kind: 'matching', matches: outcome.matches.map((value) => ({ kind, value }) as Entry) };

const edited = (entry: Entry, outcome: EditOutcome<Session | Transfer>): Outcome =>
  outcome.kind === 'edited'
    ? { kind: 'saved' }
    : { kind: 'changed', entry, now: outcome.now === null ? null : ({ kind: entry.kind, value: outcome.now } as Entry) };

/**
 * A refusal, or a sheet that says it wrote nothing, is certain. Anything else, no answer
 * included, may have come after the write.
 */
function failure(err: unknown, entry: Entry): Outcome {
  if (!(err instanceof ApiError)) {
    return { kind: 'failed', entry, unknown: true, message: 'Something went wrong in the app.' };
  }
  if (err.faults.length > 0) return { kind: 'invalid', faults: err.faults };
  const refused = err.status !== null && err.status >= 400 && err.status < 500;
  return { kind: 'failed', entry, unknown: !refused && err.kind !== 'sheet-failed', message: err.message };
}
