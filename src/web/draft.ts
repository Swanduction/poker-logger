// One open form: what the player has typed for an entry, and what became of saving it.
// Whether an entry that wasn't saved may be in the sheet all the same is for Tries to say.
import { computed, signal } from '@angular/core';
import {
  centsFault,
  checkSession,
  checkTransfer,
  type Checked,
  type EntryFault,
  type EntryField,
} from '../entries/index.ts';
import type { CalendarDate, InRow, Session, Transfer } from '../sheet/index.ts';
import { rowRules } from '../sheet/rows.ts';
import { readMoney, readNumber, typeMoney } from './typed-numbers.ts';

/** A Session or a Transfer, with which of the two it is. */
export type Entry = { kind: 'session'; value: Session } | { kind: 'transfer'; value: Transfer };
export type EntryKind = Entry['kind'];

/** Whether two entries hold the same values. */
export function sameEntry(a: Entry, b: Entry): boolean {
  if (a.kind === 'session') return b.kind === 'session' && rowRules.sessions.same(a.value, b.value);
  return b.kind === 'transfer' && rowRules.transfers.same(a.value, b.value);
}

/** An entry in the sheet: the row it is in, and what it held when loaded. */
export type RowEntry =
  | { kind: 'session'; value: InRow<Session> }
  | { kind: 'transfer'; value: InRow<Transfer> };

/** The fields a form can show as wrong: the entry's own, and the two a Result is worked out from. */
export type FormField = EntryField | 'buy-in' | 'cash-out';
export type FormFault = Omit<EntryFault, 'field'> & { field: FormField };

export type DraftState =
  | { kind: 'typing' }
  | { kind: 'invalid'; faults: FormFault[] }
  | { kind: 'saving'; entry: Entry }
  /** Not added: these rows hold the same values. */
  | { kind: 'matching'; matches: Entry[] }
  /**
   * `entry` not written: the row now holds `now`, or nothing readable. The form can't save any more,
   * because the row may be about something else by now: rows are known by their position.
   */
  | { kind: 'changed'; entry: Entry; now: Entry | null }
  /** `inDoubt`: it may have been saved all the same, when the answer came. Tries knows what is so since. */
  | { kind: 'failed'; entry: Entry; message: string; inDoubt: boolean }
  /** The Unsaved Entry this form is for was saved, discarded or changed by another page. */
  | { kind: 'gone' };

/** What a form's fields hold, as typed. */
export interface Typed {
  date: CalendarDate | '';
  hours: string;
  /** The Result or amount, without its sign. */
  amount: string;
  /** Won, or money in: 1. Lost, or money out: -1. Null until the player says. */
  sign: 1 | -1 | null;
  /** Whether the Result is worked out from the next two instead. */
  fromCash: boolean;
  buyIn: string;
  cashOut: string;
}

/** Whether something from the phone's storage is a form's fields. */
export function isTyped(value: unknown): value is Typed {
  if (typeof value !== 'object' || value === null) return false;
  const { date, hours, amount, sign, fromCash, buyIn, cashOut } = value as Partial<Record<keyof Typed, unknown>>;
  return (
    [date, hours, amount, buyIn, cashOut].every((text) => typeof text === 'string') &&
    (sign === 1 || sign === -1 || sign === null) &&
    typeof fromCash === 'boolean'
  );
}

/** What a form starts from: nothing but the date, a row of the sheet, or an Unsaved Entry. */
export type DraftStart = { today: CalendarDate } | { editing: RowEntry; madeUp: boolean } | { unsaved: { id: string; entry: Entry; typed: Typed; madeUp: boolean } };

export class Draft {
  /** What Tries knows this form's saves by. */
  readonly id: string;
  /** The Unsaved Entry's values, as this form last had them. Null while there is none. */
  seen: Entry | null = null;
  /**
   * Whether it is for made-up data: what the app showed when the form was opened, or first
   * showed after that. It never changes again, though the app may switch sheets meanwhile.
   */
  madeUp: boolean | null = null;
  /** The address that opens this form: `#add-session`, `#edit-transfer-3`, `#unsaved-<id>`. */
  readonly address: string;
  readonly kind: EntryKind;
  /** The row being edited, or null when adding. */
  readonly editing: RowEntry | null;

  // Each as in Typed.
  readonly date = signal<Typed['date']>('');
  readonly hours = signal('');
  readonly amount = signal('');
  readonly sign = signal<Typed['sign']>(null);
  readonly fromCash = signal(false);
  readonly buyIn = signal('');
  readonly cashOut = signal('');

  readonly state = signal<DraftState>({ kind: 'typing' });
  /** The Result the buy-in and cash-out make, or null while they don't make one. */
  readonly workedOut = computed(() => {
    const [buyIn, cashOut] = [readMoney(this.buyIn()), readMoney(this.cashOut())];
    const usable = this.#cashFaults().length === 0;
    return usable && buyIn !== null && cashOut !== null ? cashOut - buyIn : null;
  });
  readonly #cashFaults = computed((): FormFault[] => [
    ...moneyFaults('buy-in', this.buyIn()),
    ...moneyFaults('cash-out', this.cashOut()),
  ]);

  constructor(address: string, kind: EntryKind, start: DraftStart) {
    this.address = address;
    this.kind = kind;
    this.id = 'unsaved' in start ? start.unsaved.id : crypto.randomUUID();
    this.editing = 'editing' in start ? start.editing : null;
    if ('editing' in start) this.madeUp = start.madeUp;
    if ('today' in start) {
      this.date.set(start.today);
    } else if ('unsaved' in start) {
      const { entry, typed, madeUp } = start.unsaved;
      this.seen = entry;
      this.madeUp = madeUp;
      this.date.set(typed.date);
      this.hours.set(typed.hours);
      this.amount.set(typed.amount);
      this.sign.set(typed.sign);
      this.fromCash.set(typed.fromCash);
      this.buyIn.set(typed.buyIn);
      this.cashOut.set(typed.cashOut);
    } else {
      const { kind: editingKind, value } = start.editing;
      const cents = editingKind === 'session' ? value.resultCents : value.amountCents;
      this.date.set(value.date);
      if (editingKind === 'session') this.hours.set(String(value.hours));
      this.amount.set(typeMoney(cents));
      this.sign.set(cents === 0 ? null : cents > 0 ? 1 : -1);
    }
  }

  typed(): Typed {
    return {
      date: this.date(),
      hours: this.hours(),
      amount: this.amount(),
      sign: this.sign(),
      fromCash: this.fromCash(),
      buyIn: this.buyIn(),
      cashOut: this.cashOut(),
    };
  }

  /** What is typed, as an entry, or every field that is wrong. `today` is the phone's date. */
  read(today: CalendarDate): { ok: true; entry: Entry } | { ok: false; faults: FormFault[] } {
    const date = this.date();
    if (this.kind === 'transfer') {
      const { cents, faults } = this.#signedAmount('amount', 'Choose money in or money out for the amount.');
      const result = checkTransfer({ date, amountCents: cents }, today);
      return this.#withFaults(result, faults, (value) => ({ kind: 'transfer', value }));
    }
    const { cents, faults } = this.fromCash()
      ? { cents: this.workedOut() ?? 0, faults: this.#cashFaults() }
      : this.#signedAmount('Result', 'Choose won or lost for the Result.');
    const result = checkSession({ date, hours: readNumber(this.hours()), resultCents: cents }, today);
    return this.#withFaults(result, faults, (value) => ({ kind: 'session', value }));
  }

  #withFaults<T>(result: Checked<T>, faults: FormFault[], entry: (value: T) => Entry): ReturnType<Draft['read']> {
    if (result.ok && faults.length === 0) return { ok: true, entry: entry(result.value) };
    // A fault found here says more than the entry's own about the same field.
    const own = result.ok ? [] : result.faults.filter(({ field }) => faults.every((f) => f.field !== field));
    return { ok: false, faults: [...own, ...faults] };
  }

  /** The amount with its sign, which the player chooses rather than types. $0 needs none. */
  #signedAmount(field: 'Result' | 'amount', noSign: string): { cents: number | null; faults: FormFault[] } {
    const cents = readMoney(this.amount());
    if (cents !== null && cents < 0) {
      return { cents, faults: [{ field, message: `Enter the ${field} without a minus sign.` }] };
    }
    const sign = this.sign();
    if (cents !== null && cents > 0 && sign === null) return { cents, faults: [{ field, message: noSign }] };
    return { cents: cents === null ? null : cents * (sign ?? 1) + 0, faults: [] };
  }
}

/** What is wrong with an amount that can't be below zero, as a list to join to others. */
function moneyFaults(field: 'buy-in' | 'cash-out', typed: string): FormFault[] {
  const cents = readMoney(typed);
  const message = centsFault(field, cents) ?? (cents! < 0 ? `The ${field} can’t be below zero.` : null);
  return message === null ? [] : [{ field, message }];
}
