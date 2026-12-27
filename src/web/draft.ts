// One open form: what the player has typed for an entry, and what became of saving it.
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
  /** `unknown`: this try of `entry` may have been saved. Whether any may: Tries. */
  | { kind: 'failed'; entry: Entry; unknown: boolean; message: string };

export class Draft {
  /** The address that opens this form: `#add-session`, `#edit-transfer-3`. */
  readonly address: string;
  readonly kind: EntryKind;
  /** The row being edited, or null when adding. */
  readonly editing: RowEntry | null;

  readonly date = signal<CalendarDate | ''>('');
  readonly hours = signal('');
  /** The Result or amount, without its sign. */
  readonly amount = signal('');
  /** Won, or money in: 1. Lost, or money out: -1. Null until the player says. */
  readonly sign = signal<1 | -1 | null>(null);
  /** Whether the Result is worked out from the next two instead. */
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

  constructor(address: string, kind: EntryKind, start: { editing: RowEntry } | { today: CalendarDate }) {
    this.address = address;
    this.kind = kind;
    if ('today' in start) {
      this.editing = null;
      this.date.set(start.today);
      return;
    }
    this.editing = start.editing;
    const { kind: editingKind, value } = start.editing;
    const cents = editingKind === 'session' ? value.resultCents : value.amountCents;
    this.date.set(value.date);
    if (editingKind === 'session') this.hours.set(String(value.hours));
    this.amount.set(typeMoney(cents));
    this.sign.set(cents === 0 ? null : cents > 0 ? 1 : -1);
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
