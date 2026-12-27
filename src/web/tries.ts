// Every try to save that isn't known to have ended well, for the whole page and for every
// page the app is open in. It is the one source of truth on what may be in the sheet: forms
// and notices ask here, and keep no word of it themselves, but for what a form's own failed save
// was told (`inDoubt` in draft.ts). It lives in the phone's storage, so a try outlives its form
// and the page.
//
// An add's try is the Unsaved Entry, kept until it is saved or discarded. An edit's try is
// only a word about it: it can't be sent from here, because sent later it could overwrite a
// newer correction.
//
// Every change is one transaction on the storage, which other pages wait for. A page holds a
// lock while its request is on the way. The browser drops the lock with the page, so a try
// marked as sending whose lock is free lost its answer, and may be in the sheet. A page that the
// phone has frozen keeps its lock: other pages say "Still saving" of its try until it runs again
// or is closed.
import { Injectable, signal } from '@angular/core';
import { isForMadeUp } from '../entries/index.ts';
import { answerTo, inStore } from './database.ts';
import { isTyped, type FormFault, type Typed } from './draft.ts';
import { KINDS, sameEntry, type Entry } from './entry-kinds.ts';

/** One entry sent to be added, or to be written to a row. */
export interface Sent {
  entry: Entry;
  /** The row an edit is for, or null for an add. */
  row: number | null;
  /**
   * Whether it is for made-up data rather than the player's own sheet. The server refuses it at
   * the other. Null when it was saved before the app showed either, unless this phone last
   * showed the player's own: it is sent without a word of it, which reaches made-up data only,
   * until the player says.
   */
  madeUp: boolean | null;
}

/** Values, and which sheet they are for: a try at one says nothing about the other. */
type Values = Pick<Sent, 'entry' | 'madeUp'>;

/** An answer that left the entry unsaved. */
export type NotSaved =
  /** `unknown`: it may have been saved all the same. */
  | { kind: 'failed'; message: string; unknown: boolean }
  | { kind: 'invalid'; faults: FormFault[] }
  /** Not added: these rows hold the same values. */
  | { kind: 'matching'; matches: Entry[] };

export interface Try extends Sent {
  id: string;
  /** Orders the tries: a later one's is higher. */
  at: number;
  /** For an Unsaved Entry, what was typed in its form. Null for an edit, and for values since replaced. */
  typed: Typed | null;
  /** Whether a request for it is on the way. */
  sending: boolean;
  /** Whether it may be in the sheet: an answer was lost, and nothing has settled it since. */
  unknown: boolean;
  /** What the last answer said, or null when there was none. */
  last: NotSaved | null;
  /** New with every change, so that a try can be told from what it was. */
  mark: string;
}

/** What is to be sent, and what the player saw of it. */
export interface Sending extends Sent {
  id: string;
  typed: Typed | null;
  /** The values the entry had when the player tapped, or null when it isn't kept yet. */
  seen: Entry | null;
  /** Whether to add it though rows match. */
  addAnyway: boolean;
}

export interface Begun {
  now: Try;
  addAnyway: boolean;
  /** Whether the page had word of this try already, before it was sent now. */
  known: boolean;
  /** The other tries of the same values that were in doubt when this was sent, by mark. */
  doubts: string[];
}

/** How an answer leaves a try. `changed`: an edit's row held something else, so nothing was written. */
export type Answer = NotSaved | { kind: 'saved' } | { kind: 'changed' };

/** What the page may say of a try that isn't known to be saved. */
export type Verdict = 'unsaved' | 'in doubt' | 'overshadowed' | 'sending';

/** The words for each, everywhere on the page. */
export const VERDICTS: Record<Verdict, string> = {
  /** For certain, and no equal try may be in the sheet or still land. */
  unsaved: 'Not saved',
  'in doubt': 'It may have been saved',
  /** This one failed for certain, but an equal one may be in the sheet, or may still land. */
  overshadowed: 'Didn’t go through',
  sending: 'Still saving',
};

/** What the player is told besides, of a try that is `overshadowed`. */
export const OVERSHADOWED = 'Another try with the same values may be in your sheet.';

/** What the player is asked of an entry that doesn't say which sheet it is for, given what the app shows. */
export const sheetQuestion = ({ kind }: Entry, madeUp: boolean): string =>
  `The app now shows ${sheetName(madeUp)}. Is this ${KINDS[kind].noun} for it?`;

export const sheetName = (madeUp: boolean): string => (madeUp ? 'made-up data' : 'your own sheet');

/** Something kept that can't be read as a try, as text. */
export interface Damaged {
  key: IDBValidKey;
  text: string;
}

const sameValues = (a: Values, b: Values): boolean =>
  isForMadeUp(a.madeUp) === isForMadeUp(b.madeUp) && sameEntry(a.entry, b.entry);
const sameTry = (a: Sent, b: Sent): boolean => a.row === b.row && sameValues(a, b);

const lockOf = (id: string) => `poker-logger: saving ${id}`;
const NOT_THERE: NotSaved = { kind: 'failed', unknown: false, message: 'Your sheet was searched since, and did not have it.' };

/** Gives the tries as they should be, and something to tell the caller. */
type Change<R> = (all: readonly Try[]) => { next: Try[]; result: R };

@Injectable({ providedIn: 'root' })
export class Tries {
  readonly #all = signal<Try[]>([]);
  readonly #damaged = signal<Damaged[]>([]);
  readonly #unreadable = signal(false);
  readonly #unkept = signal<ReadonlySet<string>>(new Set());

  /** Oldest first. */
  readonly all = this.#all.asReadonly();
  readonly damaged = this.#damaged.asReadonly();
  /** Whether the phone's storage can't be read at all. */
  readonly unreadable = this.#unreadable.asReadonly();
  /** The IDs of the tries the phone refused to store: they go when the app is closed. */
  readonly unkept = this.#unkept.asReadonly();

  /** What the storage held when last read. */
  #stored: Try[] = [];
  /**
   * What it refused to take, by ID: a try, or null for one that is gone. `over` is the mark of the
   * stored one it should have replaced. Once another page has changed that, theirs holds.
   */
  readonly #refused = new Map<string, { now: Try | null; over: string | null }>();
  /** The last thing asked of the storage: they go one at a time, so a page never steps back. */
  #turn: Promise<unknown> = Promise.resolve();
  /** The tries this page is sending, or is waiting for another page to have sent. */
  readonly #watched = new Set<string>();
  /** Told of every change to the storage (null), and of every save that landed (`saved`). */
  readonly #otherPages = new BroadcastChannel('poker-logger: tries');
  /** Called when another page has saved something. */
  onSavedElsewhere: () => void = () => {};

  constructor() {
    this.#otherPages.onmessage = ({ data }) => {
      void this.refresh();
      if (data === 'saved') this.onSavedElsewhere();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.refresh();
    });
    void this.refresh();
  }

  of(id: string): Try | undefined {
    return this.#all().find((t) => t.id === id);
  }

  /** Whether these values are on their way, whichever row they are for. */
  sending(values: Values): boolean {
    return this.#all().some((t) => t.sending && sameValues(t, values));
  }

  /** What may be said of values sent as the try `id`, given that they aren't known to be saved. */
  verdict(id: string, values: Values): Verdict {
    const equal = this.#all().filter((t) => sameValues(t, values));
    const own = equal.find((t) => t.id === id);
    if (own?.unknown) return 'in doubt';
    if (own?.sending) return 'sending';
    return equal.some((t) => t.id !== id && (t.unknown || t.sending)) ? 'overshadowed' : 'unsaved';
  }

  /** Reads the storage again, and finds the tries whose page closed before their answer. */
  async refresh(): Promise<void> {
    await this.#inTurn(async () => {
      try {
        await inStore('tries', 'readonly', async (store) => this.#read(await contentsOf(store)));
        this.#show();
      } catch {
        this.#unreadable.set(true);
      }
    });
    const sending = this.#stored.filter((t) => t.sending);
    if (sending.length === 0) return;
    // A page takes its lock before it marks its try, and lets go after the answer is noted.
    // So these marks are read first: one that is still the same with its lock free is lost.
    // Where the phone refuses locks, no page can have begun a save.
    const { held = [] } = await navigator.locks.query().catch(() => ({ held: [] as LockInfo[] }));
    const locks = new Set(held.map(({ name }) => name));
    const lost = new Set(sending.filter((t) => !locks.has(lockOf(t.id))).map((t) => t.mark));
    if (lost.size > 0) {
      await this.#change((all) => ({
        next: all.map((t) => (lost.has(t.mark) ? marked({ ...t, sending: false, unknown: true }) : t)),
        result: null,
      }));
    }
    for (const { id, mark } of sending) if (!lost.has(mark)) this.#watch(id);
  }

  /**
   * Runs `save` while holding the lock that tells other pages this try is on its way.
   * Rejects, without running it, when the phone refuses the lock.
   */
  async holding<R>(id: string, save: () => Promise<R>): Promise<R> {
    this.#watched.add(id);
    try {
      return await navigator.locks.request(lockOf(id), save);
    } finally {
      this.#watched.delete(id);
    }
  }

  /**
   * Stores a try before it is sent. Null, and nothing may be sent, when the entry is no longer
   * as the player saw it: saved, discarded, changed or being sent by another page, or said there
   * to be for another sheet than the one given here.
   *
   * Values the phone refuses are kept by this page alone (`unkept`). Rejects, though, when it
   * is a stored entry whose new try can't be noted: opened again, the app would say of it what
   * was true before.
   */
  begin({ id, entry, row, madeUp, typed, seen, addAnyway }: Sending): Promise<Begun | null> {
    const change: Change<Begun | null> = (all) => {
      const before = all.find((t) => t.id === id);
      const asSeen =
        seen === null ||
        (before !== undefined &&
          !before.sending &&
          sameEntry(before.entry, seen) &&
          (before.madeUp === null || before.madeUp === madeUp) &&
          (!addAnyway || before.last?.kind === 'matching'));
      if (!asSeen) return { next: [...all], result: null };

      const unchanged = before !== undefined && sameEntry(before.entry, entry);
      // The same edit from an earlier form, or an entry's values given up since and typed again.
      const earlier = all.filter((t) => t !== before && t.typed === null && !t.sending && sameTry(t, { entry, row, madeUp }));
      const now = marked({
        id,
        entry,
        row,
        madeUp,
        typed,
        at: before?.at ?? Math.max(Date.now(), ...all.map((t) => t.at + 1)),
        sending: true,
        unknown: (unchanged && before.unknown) || earlier.some((t) => t.unknown),
        last: null,
      });
      const others = all.filter((t) => t !== before && !earlier.includes(t));
      // The values it had may be in the sheet, whatever becomes of the new ones.
      const givenUp = before?.unknown && !unchanged ? [marked({ ...before, id: crypto.randomUUID(), typed: null })] : [];
      const doubts = others.filter((t) => t.unknown && sameValues(t, { entry, madeUp })).map((t) => t.mark);
      return { next: [...others, ...givenUp, now], result: { now, addAnyway, known: before !== undefined || earlier.length > 0, doubts } };
    };
    void navigator.storage?.persist?.().catch(() => {}); // so that the browser doesn't clear it to make room
    return this.#change(change, () => this.#stored.some((t) => t.id === id));
  }

  /**
   * Notes what an answer says of what was sent, and of the others in doubt when it was sent.
   * Gives the try as it now is, or null when it is gone. Only these answers settle any:
   * - added: the whole sheet was searched and held no such row, so none of them was there;
   * - matching: the whole sheet was searched, and the player is shown every such row, though
   *   not which try wrote it. An edit's doubt ends there. An Unsaved Entry stays in doubt,
   *   since a row may be its own; so does an edit being sent again;
   * - edited: the row holds these values now. Its check reads one position, so it says
   *   nothing of the others.
   * Added by "Save anyway" skips the search, so it says nothing of any before it. Rows move,
   * so `changed` settles nothing, and neither does a failure or a refusal.
   *
   * A try sent or doubted again since has a new mark, and is left alone: the search is older.
   */
  async end({ now, addAnyway, doubts }: Begun, answer: Answer): Promise<Try | null> {
    const foundNone = answer.kind === 'saved' && now.row === null && !addAnyway;

    const settled = (t: Try): Try[] => {
      if (!doubts.includes(t.mark)) return [t];
      const givenUp = t.typed === null && t.row === null;
      if (foundNone) return givenUp ? [] : [marked({ ...t, unknown: false, last: NOT_THERE })];
      return answer.kind === 'matching' && t.typed === null && !t.sending ? [] : [t];
    };
    const after = (was: Try): Try | null => {
      switch (answer.kind) {
        case 'saved':
          return null;
        case 'changed':
          return was.unknown ? marked({ ...was, sending: false }) : null;
        case 'matching':
          return marked({ ...was, sending: false, unknown: false, last: answer });
        case 'invalid':
          return marked({ ...was, sending: false, last: answer });
        case 'failed':
          return marked({ ...was, sending: false, unknown: was.unknown || answer.unknown, last: answer });
      }
    };

    const left = await this.#change((all) => {
      // It isn't in the storage if the site's data was cleared meanwhile: then it is put back.
      const was = all.find((t) => t.id === now.id) ?? now;
      const result = after(was);
      const others = all.filter((t) => t !== was).flatMap(settled);
      return { next: result === null ? others : [...others, result], result };
    });
    if (answer.kind === 'saved') this.#otherPages.postMessage('saved');
    return left;
  }

  /**
   * The player has seen to a try: it is discarded, or the word about it dismissed. Not when it
   * has changed since they saw it: it may have been sent again.
   */
  async drop({ mark }: Try): Promise<void> {
    await this.#change((all) => ({ next: all.filter((t) => t.mark !== mark), result: null }));
  }

  async dropDamaged({ key }: Damaged): Promise<void> {
    await inStore('tries', 'readwrite', (store) => answerTo(store.delete(key))).catch(() => {}); // then it is still shown
    this.#otherPages.postMessage(null);
    await this.refresh();
  }

  /** Reads the storage again once the page that is sending this try is done with it. */
  #watch(id: string): void {
    if (this.#watched.has(id)) return;
    this.#watched.add(id);
    void navigator.locks
      .request(lockOf(id), { mode: 'shared' }, () => {})
      .then(() => {
        this.#watched.delete(id);
        return this.refresh();
      });
  }

  #inTurn<R>(work: () => Promise<R>): Promise<R> {
    const mine = this.#turn.then(work);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  /**
   * Changes the stored tries, or, when the phone refuses, this page's own view of them. It
   * rejects instead when `mustStore`. `change` may run twice, so it only works out its answer.
   */
  #change<R>(change: Change<R>, mustStore = () => false): Promise<R> {
    return this.#inTurn(async () => {
      try {
        const { next, result } = await inStore('tries', 'readwrite', async (store) => {
          this.#read(await contentsOf(store));
          const changed = change(this.#now());
          const { put, gone } = this.#toStore(changed.next);
          await Promise.all([
            ...put.map((t) => answerTo(store.put(t, t.id))),
            ...gone.map((t) => answerTo(store.delete(t.id))),
          ]);
          return changed;
        });
        this.#stored = next;
        this.#refused.clear();
        this.#otherPages.postMessage(null);
        this.#show();
        return result;
      } catch (err) {
        if (mustStore()) throw err;
        const { next, result } = change(this.#now());
        const { put, gone } = this.#toStore(next);
        this.#refused.clear();
        for (const { id, mark } of gone) this.#refused.set(id, { now: null, over: mark });
        for (const t of put) this.#refused.set(t.id, { now: t, over: this.#storedMark(t.id) });
        this.#show();
        return result;
      }
    });
  }

  /** What to write for the storage to hold `next`. */
  #toStore(next: readonly Try[]): { put: Try[]; gone: Try[] } {
    return {
      put: next.filter((t) => !this.#stored.includes(t)),
      gone: this.#stored.filter(({ id }) => next.every((t) => t.id !== id)),
    };
  }

  #read([keys, values]: [IDBValidKey[], unknown[]]): void {
    const damaged: Damaged[] = [];
    this.#stored = values.flatMap((value, i) => {
      // One from an older app may not say which sheet it is for. The player isn't asked: it counts as made-up.
      if (isTry(value) && value.id === keys[i]) return [{ ...value, madeUp: value.madeUp === null ? null : isForMadeUp(value.madeUp) }];
      damaged.push({ key: keys[i]!, text: textOf(value) });
      return [];
    });
    for (const [id, { over }] of this.#refused) if (this.#storedMark(id) !== over) this.#refused.delete(id);
    this.#damaged.set(damaged);
    this.#unreadable.set(false);
  }

  #storedMark(id: string): string | null {
    return this.#stored.find((t) => t.id === id)?.mark ?? null;
  }

  /** The tries as they are: the stored ones, and over them what the storage refused. */
  #now(): Try[] {
    const refused = [...this.#refused.values()].flatMap(({ now }) => now ?? []);
    return [...this.#stored.filter((t) => !this.#refused.has(t.id)), ...refused];
  }

  #show(): void {
    this.#all.set(this.#now().toSorted((a, b) => a.at - b.at));
    this.#unkept.set(new Set([...this.#refused].flatMap(([id, { now }]) => (now === null ? [] : [id]))));
  }
}

const marked = (t: Omit<Try, 'mark'>): Try => ({ ...t, mark: crypto.randomUUID() });

const contentsOf = (store: IDBObjectStore): Promise<[IDBValidKey[], unknown[]]> =>
  Promise.all([answerTo(store.getAllKeys()), answerTo<unknown[]>(store.getAll())]);

function textOf(value: unknown): string {
  try {
    return (JSON.stringify(value) ?? String(value)).slice(0, 500);
  } catch {
    return String(value);
  }
}

// What is kept may come from another version of the app, or be damaged.
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function isTry(value: unknown): value is Try {
  if (!isObject(value)) return false;
  const { id, at, entry, row, typed, sending, unknown, last, mark } = value;
  return (
    typeof id === 'string' &&
    typeof at === 'number' &&
    typeof mark === 'string' &&
    typeof sending === 'boolean' &&
    typeof unknown === 'boolean' &&
    isEntry(entry) &&
    (row === null || Number.isInteger(row)) &&
    (typed === null || isTyped(typed)) &&
    (last === null || isNotSaved(last))
  );
}

/** Any date will do here: the phone's clock may have been wrong. */
const LAST_DATE = '9999-12-31';

function isEntry(value: unknown): value is Entry {
  if (!isObject(value) || !isObject(value.value)) return false;
  return (value.kind === 'session' || value.kind === 'transfer') && KINDS[value.kind].check(value.value, LAST_DATE).ok;
}

function isNotSaved(value: unknown): value is NotSaved {
  if (!isObject(value)) return false;
  const { kind, message, unknown, faults, matches } = value;
  if (kind === 'failed') return typeof message === 'string' && typeof unknown === 'boolean';
  if (kind === 'invalid') return Array.isArray(faults) && faults.every((f) => isObject(f) && typeof f.message === 'string');
  return kind === 'matching' && Array.isArray(matches) && matches.every(isEntry);
}
