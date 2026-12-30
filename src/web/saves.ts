// The forms for adding and editing, the saves that they and the Unsaved Entries start, and
// what the page says once a save has ended. A save belongs here rather than to its form, so
// leaving the form neither cancels it nor loses its outcome.
//
// A form has an address of its own (#add-session, #edit-transfer-3, #unsaved-<id>), so the
// phone's Back button leaves it. A form that is left is forgotten, except an edit's whose
// save is still under way. An add is an Unsaved Entry in Tries from the moment it is sent,
// and leads back to a form from there. A left edit is never kept: saved later, it could
// overwrite a newer correction.
//
// What may be in the sheet though no answer says so is kept in Tries, never here.
import { effect, inject, Injectable, signal } from '@angular/core';
import { ApiError } from './api.ts';
import { Draft, type DraftState } from './draft.ts';
import { entryOf, KINDS, sameEntry, type Entry, type EntryKind, type RowEntry } from './entry-kinds.ts';
import { OnScreen } from './on-screen.ts';
import { todayOnPhone } from './periods.ts';
import { Results } from './results.ts';
import { Tries, type Begun, type Sending, type Sent, type Try, type NotSaved } from './tries.ts';

type Changed = Extract<DraftState, { kind: 'changed' }>;

/** What the page asks before it sends: is it another one than the matching rows, or is it for the sheet on screen? */
export type Question = 'matching' | 'which-sheet';

/** How a save ended. `not-noted`: the phone couldn't store that it was starting, so nothing was sent. */
type Outcome = { kind: 'saved' } | Changed | NotSaved | { kind: 'not-noted' };

/** How a save ended, and what Tries then had on it. */
interface Ended {
  outcome: Outcome;
  now: Try | null;
  /** Whether the page had word of the same try before it was sent. */
  known: boolean;
}

/** What a save's answer said, where Tries has no more to say about it. */
export interface Notice extends Sent {
  outcome: { kind: 'saved' } | Changed | { kind: 'not-noted' };
}

const FORM_ADDRESS = /^#(?:add-(session|transfer)|edit-(session|transfer)-(\d+)|unsaved-([\w-]+))$/;

/** The view behind an address's form, or null when it isn't a form's: for an edit, its list. */
export function viewBehind(address: string): 'figures' | 'sessions' | 'transfers' | null {
  const [form, adding, editing] = FORM_ADDRESS.exec(address) ?? [];
  if (form === undefined) return null;
  const kind = (adding ?? editing) as EntryKind | undefined;
  return kind === undefined ? 'figures' : KINDS[kind].list;
}

@Injectable({ providedIn: 'root' })
export class Saves {
  readonly #results = inject(Results);
  readonly #tries = inject(Tries);
  readonly #onScreen = inject(OnScreen);
  readonly #open = signal<Draft | null>(null);
  readonly #notices = signal<Notice[]>([]);
  /** The edits whose form was left while saving, by address: opened again, it is the same form. */
  readonly #left = new Map<string, Draft>();
  /** The tries this page is sending, so that a second tap finds the first at once. */
  readonly #underWay = signal<ReadonlySet<string>>(new Set());

  /** The form on screen, or null. */
  readonly open = this.#open.asReadonly();
  readonly notices = this.#notices.asReadonly();

  constructor() {
    this.#tries.onSavedElsewhere = () => void this.#results.loadAfterSave();
    // A form is for the sheet the app showed when it was opened, or showed first after that.
    // Not that of an entry saved before then: the player is asked.
    effect(() => {
      const draft = this.#open();
      const madeUp = this.#results.madeUp();
      if (draft === null || madeUp === null) return;
      if (!draft.unsaid) draft.madeUp ??= madeUp;
      // The sheet on screen isn't the one that was searched, or needn't be the one it is for.
      if (draft.seen !== null && draft.madeUp !== madeUp && draft.state().kind === 'matching') {
        draft.state.set({ kind: 'which-sheet', entry: draft.seen });
      }
    });
    // Another page may see to the Unsaved Entry that this one has open.
    effect(() => {
      const draft = this.#open();
      const all = this.#tries.all();
      if (draft === null || draft.seen === null || this.underWay(draft.id)) return;
      const now = all.find((t) => t.id === draft.id);
      if (now === undefined || now.sending || !sameEntry(now.entry, draft.seen)) draft.state.set({ kind: 'gone' });
    });
  }

  /** Whether this page is sending a try. */
  underWay(id: string): boolean {
    return this.#underWay().has(id);
  }

  /** Puts the form at `address` on screen; none when the address isn't a form's. */
  show(address: string): void {
    const before = this.#open();
    const next = before?.address === address ? before : (this.#left.get(address) ?? this.#draftAt(address));
    // An address whose form can't be opened, as after a reload, becomes that of the view
    // behind it. Left as it is, tapping that row in the list would go nowhere.
    const view = viewBehind(address);
    if (next === null && view !== null) history.replaceState(null, '', `#${view}`);
    if (next === before) return;
    if (before?.editing && this.underWay(before.id)) this.#left.set(before.address, before);
    if (next !== null) {
      this.#left.delete(address);
      this.#notices.update((all) => all.filter((n) => n.outcome.kind !== 'saved')); // old news by now
    }
    this.#open.set(next);
  }

  dismiss(notice: Notice): void {
    this.#notices.update((all) => all.filter((n) => n !== notice));
  }

  /** The player changed something in a form, so an answer about its old values no longer holds. */
  changed(draft: Draft): void {
    if (this.#onScreen.drawn === true) draft.overMadeUp = true;
    const { kind } = draft.state();
    if (kind === 'invalid' || kind === 'matching' || kind === 'which-sheet') draft.state.set({ kind: 'typing' });
  }

  /**
   * Saves what a form holds. `yes` is the question of the form that the player says yes to:
   * whether to add it though a row matches, or whether it is for the sheet on screen. Every save
   * but a yes to the first, a second try included, is checked by the sheet from the start. An
   * edit whose row had changed is never sent again: the player opens the entry afresh from the
   * list.
   */
  async save(draft: Draft, yes: Question | null = null): Promise<void> {
    const asked = draft.state();
    if (['saving', 'changed', 'gone'].includes(asked.kind)) return; // a double tap, or done for
    if (yes !== null && yes !== asked.kind) return; // a yes to a question that is gone
    const read = draft.read(todayOnPhone());
    if (!read.ok) {
      draft.state.set({ kind: 'invalid', faults: read.faults });
      return;
    }
    const { entry } = read;
    const { editing, id, seen } = draft;
    const typed = editing === null ? draft.typed() : null;
    if (!draft.unsaid) draft.madeUp ??= this.#results.madeUp();
    const sheet = this.#sheetFor({ madeUp: draft.madeUp, overMadeUp: draft.overMadeUp, said: this.saidOf(draft) }, yes);
    if (sheet === 'ask') {
      if (yes !== 'matching') draft.state.set({ kind: 'which-sheet', entry });
      return;
    }
    if (yes === 'which-sheet') draft.overMadeUp = false;
    draft.madeUp = sheet;
    draft.state.set({ kind: 'saving', entry });
    if (draft.madeUp === null && !draft.unsaid) {
      draft.unsaid = true; // before the wait, so that what loads meanwhile doesn't say it
      if (await this.#results.lastLoadedOwn()) draft.madeUp = false;
    }
    const { madeUp } = draft;
    const what = { id, entry, row: editing?.value.row ?? null, madeUp, typed, seen, addAnyway: yes === 'matching' };
    const ended = await this.#send(what, editing, () => {
      if (editing === null) draft.seen = entry;
    });
    this.#endOf(draft, entry, ended);
  }

  /** Sends an Unsaved Entry again. `yes` is the question of its notice that the player says yes to. */
  async retry(entry: Try, yes: Question | null = null): Promise<void> {
    if (this.underWay(entry.id)) return; // a double tap
    const madeUp = this.#sheetFor({ madeUp: entry.madeUp, said: entry.madeUp, overMadeUp: false }, yes);
    if (madeUp === 'ask') return; // as its notice does, once redrawn
    const ended = await this.#send({ ...entry, madeUp, seen: entry.entry, addAnyway: yes === 'matching' }, null);
    if (ended?.outcome.kind === 'not-noted') this.#notice({ ...entry, outcome: ended.outcome });
  }

  /** Which sheet a form's entry is known to be for, whatever is typed in it: its row's, or what is stored of it. */
  saidOf({ id, editing, madeUp }: Draft): boolean | null {
    return editing === null ? (this.#tries.of(id)?.madeUp ?? null) : madeUp;
  }

  /**
   * The one rule of which sheet something is sent for: the one the player was looking at when
   * they typed it, or when they began the press that says yes. `ask`: nothing may be sent, as
   * only their yes can tell. Null: it is sent without a word of the sheet, as nothing is on
   * screen yet; that reaches made-up data only.
   *
   * What is stored of an entry (`said`) is never changed by a yes. Tries.begin holds to that
   * too, for what another page has stored meanwhile.
   */
  #sheetFor({ madeUp, said, overMadeUp }: Pick<Draft, 'madeUp' | 'overMadeUp'> & { said: boolean | null }, yes: Question | null): boolean | null | 'ask' {
    const shown = this.#results.madeUp();
    if (yes !== null && !this.#onScreen.steady()) return 'ask';
    if (yes === 'which-sheet') return shown !== null && (said ?? shown) === shown ? shown : 'ask';
    if (yes === 'matching') return shown === null || shown === madeUp ? madeUp : 'ask';
    const unsure = madeUp === null ? shown !== null : !madeUp && overMadeUp;
    return unsure ? 'ask' : madeUp;
  }

  /** Leaves the form on screen for the view behind it: after an add, the first screen. */
  close(): void {
    const draft = this.#open();
    // Replaced, so that Back doesn't open the form again.
    if (draft !== null) location.replace(draft.editing === null ? '#figures' : `#${viewBehind(draft.address)}`);
  }

  /** The player was asked about rows that match, and says that it is one of them. */
  dontSave(draft: Draft): void {
    draft.seen = null; // it goes from here, not from another page
    const kept = this.#tries.of(draft.id);
    if (kept !== undefined) void this.#tries.drop(kept);
    this.close();
  }

  /**
   * Stores a try, sends it and notes its answer, holding its lock throughout. Null when the
   * entry isn't as the player saw it any more, so that nothing was sent. A phone that refuses
   * the lock or the storage is an outcome too, with nothing sent. Rejects only at a fault of
   * the page's own.
   */
  async #send(what: Sending, editing: RowEntry | null, begun = () => {}): Promise<Ended | null> {
    const { id, entry, row, madeUp } = what;
    const NOTHING_SENT: Ended = { outcome: { kind: 'not-noted' }, now: null, known: true };
    let locked = false;
    this.#underWay.update((all) => new Set([...all, id]));
    try {
      return await this.#tries.holding(id, async () => {
        locked = true;
        let noted: Begun | null;
        try {
          noted = await this.#tries.begin(what);
        } catch {
          return NOTHING_SENT;
        }
        if (noted === null) return null;
        begun();
        const outcome = await answerFor(noted.now, what.addAnyway, editing).catch((err: unknown) => {
          if (!(err instanceof ApiError)) console.error(err); // a fault of the page's own
          else if (err.status === 403) this.#results.refused();
          else if (err.kind === 'other-sheet') void this.#results.load(); // the page shows the other one
          return failure(err);
        });
        const now = await this.#tries.end(noted, outcome);
        if (outcome.kind === 'saved') {
          this.#notice({ entry, row, madeUp, outcome });
          void this.#results.loadAfterSave();
        } else if (outcome.kind !== 'invalid' && (outcome.kind !== 'failed' || outcome.unknown)) {
          void this.#results.load(); // the sheet holds, or may hold, what the page hasn't loaded
        }
        return { outcome, now, known: noted.known };
      });
    } catch (err) {
      if (locked) throw err; // a fault of the page's own
      console.error(err);
      return NOTHING_SENT;
    } finally {
      this.#underWay.update((all) => new Set([...all].filter((other) => other !== id)));
    }
  }

  /** Shows in its form how a save ended, or closes it when that is told elsewhere. */
  #endOf(draft: Draft, entry: Entry, ended: Ended | null): void {
    const onScreen = this.#open() === draft;
    this.#left.delete(draft.address);
    if (ended === null) {
      draft.state.set({ kind: 'gone' });
      return;
    }
    const { outcome, now, known } = ended;
    switch (outcome.kind) {
      case 'saved': // the form stays as it is, locked, for the moment it takes to close
        draft.seen = null;
        if (onScreen) this.close();
        return;
      case 'not-noted':
        draft.state.set({ kind: 'failed', entry, message: NOT_NOTED, inDoubt: false });
        if (!onScreen) this.#notice({ entry, row: draft.editing?.value.row ?? null, madeUp: draft.madeUp, outcome });
        return;
      case 'matching':
        draft.state.set(outcome);
        return;
      case 'changed':
        draft.state.set(outcome);
        if (!onScreen) this.#notice({ entry, row: draft.editing!.value.row, madeUp: draft.madeUp, outcome });
        return;
      case 'invalid':
      case 'failed':
        // An add is an Unsaved Entry by now, unless the phone wouldn't store it.
        if (draft.editing === null && !this.#tries.unkept().has(draft.id)) {
          if (onScreen) this.close();
          return;
        }
        draft.state.set(outcome.kind === 'failed' ? { kind: 'failed', entry, message: outcome.message, inDoubt: now?.unknown ?? false } : outcome);
        // The form tells of an edit that failed for certain. Once it is left, only word that
        // was there before the edit was sent again still has to be.
        if (onScreen && draft.editing !== null && now?.unknown === false && !known) void this.#tries.drop(now);
    }
  }

  #notice(notice: Notice): void {
    this.#notices.update((all) => [...all, notice]);
  }

  /** A new form for an address, or null when it isn't a form's or what it is for isn't there. */
  #draftAt(address: string): Draft | null {
    const [, adding, editing, row, id] = FORM_ADDRESS.exec(address) ?? [];
    if (adding !== undefined) return new Draft(address, adding as EntryKind, { today: todayOnPhone() });
    if (id !== undefined) {
      const unsaved = this.#tries.of(id);
      if (!unsaved?.typed || unsaved.sending || this.underWay(id)) return null;
      const { entry, typed, madeUp } = unsaved;
      return new Draft(address, entry.kind, { unsaved: { id, entry, typed, madeUp } });
    }
    const loaded = this.#results.lists()?.answer;
    if (editing === undefined || loaded === undefined) return null;
    const kind = editing as EntryKind;
    const value = KINDS[kind].rows(loaded).find((r) => r.row === Number(row));
    return value === undefined
      ? null
      : new Draft(address, kind, { editing: { kind, value } as RowEntry, madeUp: loaded.madeUp });
  }
}

export const NOT_NOTED =
  'This phone could not note that a save was starting, so nothing was sent. The browser may be blocking this site from keeping data: allow that, then save again.';

async function answerFor({ entry, madeUp: known }: Sent, addAnyway: boolean, editing: RowEntry | null): Promise<{ kind: 'saved' } | NotSaved | Changed> {
  const { add, edit } = KINDS[entry.kind];
  const madeUp = known ?? undefined;
  if (editing === null) {
    const outcome = await add({ ...entry.value, addAnyway, madeUp });
    return outcome.kind === 'added'
      ? { kind: 'saved' }
      : { kind: 'matching', matches: outcome.matches.map((value) => entryOf(entry.kind, value)) };
  }
  const { row, ...expected } = editing.value;
  const outcome = await edit(row, { expected, to: entry.value, madeUp });
  return outcome.kind === 'edited'
    ? { kind: 'saved' }
    : { kind: 'changed', entry, now: outcome.now === null ? null : entryOf(entry.kind, outcome.now) };
}

/**
 * A refusal, a sheet that says it wrote nothing, or a request that never left, is certain.
 * Anything else, no answer included, may have come after the write.
 */
function failure(err: unknown): NotSaved {
  if (!(err instanceof ApiError)) return { kind: 'failed', unknown: true, message: 'Something went wrong in the app.' };
  if (err.faults.length > 0) return { kind: 'invalid', faults: err.faults };
  const refused = err.status !== null && err.status >= 400 && err.status < 500;
  return { kind: 'failed', unknown: err.sent && !refused && err.kind !== 'sheet-failed', message: err.message };
}
