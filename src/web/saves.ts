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
import type { AddOutcome, EditOutcome, InRow, Session, Transfer } from '../sheet/index.ts';
import { api, ApiError } from './api.ts';
import { Draft, sameEntry, type DraftState, type Entry, type EntryKind, type RowEntry } from './draft.ts';
import { todayOnPhone } from './periods.ts';
import { Results } from './results.ts';
import { Tries, type Begun, type Sending, type Sent, type Try, type Unsaved } from './tries.ts';

type Changed = Extract<DraftState, { kind: 'changed' }>;

/** How a save ended. `not-noted`: the phone couldn't store that it was starting, so nothing was sent. */
type Outcome = { kind: 'saved' } | Changed | Unsaved | { kind: 'not-noted' };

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
  const kind = adding ?? editing;
  return kind === undefined ? 'figures' : kind === 'session' ? 'sessions' : 'transfers';
}

@Injectable({ providedIn: 'root' })
export class Saves {
  readonly #results = inject(Results);
  readonly #tries = inject(Tries);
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
    effect(() => {
      const draft = this.#open();
      const madeUp = this.#results.madeUp();
      if (draft !== null) draft.madeUp ??= madeUp;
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
    if (['saving', 'changed', 'gone'].includes(asked.kind)) return; // a double tap, or done for
    const read = draft.read(todayOnPhone());
    if (!read.ok) {
      draft.state.set({ kind: 'invalid', faults: read.faults });
      return;
    }
    const { entry } = read;
    const { editing, id, seen } = draft;
    const addAnyway = confirmed && asked.kind === 'matching';
    const typed = editing === null ? draft.typed() : null;
    draft.state.set({ kind: 'saving', entry });
    // With nothing loaded yet, it is for the sheet this phone last showed, if any.
    const madeUp = (draft.madeUp ??= (await this.#results.wasMadeUp()) ?? true);
    const ended = await this.#send({ id, entry, row: editing?.value.row ?? null, madeUp, typed, seen, addAnyway }, editing, () => {
      if (editing === null) draft.seen = entry;
    });
    this.#endOf(draft, entry, ended);
  }

  /** Sends an Unsaved Entry again. `addAnyway` is the player's answer when it is asked about rows that match. */
  async retry(entry: Try, { addAnyway = false } = {}): Promise<void> {
    if (this.underWay(entry.id)) return; // a double tap
    const ended = await this.#send({ ...entry, seen: entry.entry, addAnyway }, null);
    if (ended?.outcome.kind === 'not-noted') this.#notice({ ...entry, outcome: ended.outcome });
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
   * entry isn't as the player saw it any more, so that nothing was sent. Never rejects: a
   * phone that refuses the lock or the storage is an outcome too, with nothing sent.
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
        if (!onScreen) this.#notice({ entry, row: draft.editing?.value.row ?? null, madeUp: draft.madeUp !== false, outcome });
        return;
      case 'matching':
        draft.state.set(outcome);
        return;
      case 'changed':
        draft.state.set(outcome);
        if (!onScreen) this.#notice({ entry, row: draft.editing!.value.row, madeUp: draft.madeUp !== false, outcome });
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
    const inRow = (rows: InRow<Session | Transfer>[]) => rows.find((r) => r.row === Number(row));
    const value = inRow(editing === 'session' ? loaded.sessions : loaded.transfers);
    return value === undefined
      ? null
      : new Draft(address, editing as EntryKind, { editing: { kind: editing, value } as RowEntry, madeUp: loaded.madeUp });
  }
}

export const NOT_NOTED =
  'This phone could not note that a save was starting, so nothing was sent. The browser may be blocking this site from keeping data: allow that, then save again.';

const answerFor = async ({ entry, madeUp }: Sent, addAnyway: boolean, editing: RowEntry | null) =>
  editing === null
    ? added(entry.kind, await sendAdd(entry, { addAnyway, madeUp }))
    : edited(entry, await sendEdit(editing, entry, madeUp));

const sendAdd = (entry: Entry, how: { addAnyway: boolean; madeUp: boolean }): Promise<AddOutcome<Session | Transfer>> =>
  entry.kind === 'session'
    ? api.addSession({ ...entry.value, ...how })
    : api.addTransfer({ ...entry.value, ...how });

function sendEdit(editing: RowEntry, to: Entry, madeUp: boolean): Promise<EditOutcome<Session | Transfer>> {
  const { row, ...expected } = editing.value;
  return to.kind === 'session'
    ? api.editSession(row, { expected: expected as Session, to: to.value, madeUp })
    : api.editTransfer(row, { expected: expected as Transfer, to: to.value, madeUp });
}

const added = (kind: EntryKind, outcome: AddOutcome<Session | Transfer>): { kind: 'saved' } | Unsaved =>
  outcome.kind === 'added'
    ? { kind: 'saved' }
    : { kind: 'matching', matches: outcome.matches.map((value) => ({ kind, value }) as Entry) };

const edited = (entry: Entry, outcome: EditOutcome<Session | Transfer>): { kind: 'saved' } | Changed =>
  outcome.kind === 'edited'
    ? { kind: 'saved' }
    : { kind: 'changed', entry, now: outcome.now === null ? null : ({ kind: entry.kind, value: outcome.now } as Entry) };

/**
 * A refusal, a sheet that says it wrote nothing, or a request that never left, is certain.
 * Anything else, no answer included, may have come after the write.
 */
function failure(err: unknown): Unsaved {
  if (!(err instanceof ApiError)) return { kind: 'failed', unknown: true, message: 'Something went wrong in the app.' };
  if (err.faults.length > 0) return { kind: 'invalid', faults: err.faults };
  const refused = err.status !== null && err.status >= 400 && err.status < 500;
  return { kind: 'failed', unknown: err.sent && !refused && err.kind !== 'sheet-failed', message: err.message };
}
