// One open form: what the player has typed for an entry, and what became of saving it.
// Whether an entry that wasn't saved may be in the sheet all the same is for Tries to say. The
// one word of it kept here is `inDoubt` of a failed save: what its answer said, for when
// another page has dismissed the try since.
import { computed, signal } from '@angular/core';
import { centsFault, type Checked, type EntryFault, type EntryField } from '../entries/index.ts';
import type { CalendarDate } from '../sheet/index.ts';
import { entryOf, KINDS, type Entry, type EntryKind, type RowEntry } from './entry-kinds.ts';
import { readMoney, readNumber, typeMoney } from './typed-numbers.ts';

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
  /** Not sent: which sheet `entry` is for is the player's to say (`#sheetFor` in saves.ts). */
  | { kind: 'which-sheet'; entry: Entry }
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
export type DraftStart =
  | { today: CalendarDate }
  | { editing: RowEntry; madeUp: boolean }
  | { unsaved: { id: string; entry: Entry; typed: Typed; madeUp: boolean | null } };

export class Draft {
  /** What Tries knows this form's saves by. */
  readonly id: string;
  /** The Unsaved Entry's values, as this form last had them. Null while there is none. */
  seen: Entry | null = null;
  /** Whether it was opened from an Unsaved Entry. */
  readonly ofUnsaved: boolean;
  /**
   * Whether it is for made-up data: what the app showed when the form was opened, or first
   * showed after that. When `unsaid`, it is what the player answered; or the player's own sheet
   * without asking, for a form saved before the app showed any sheet on a phone that last loaded
   * that one (Saves.save). Null until one of these says. The app may show the other sheet
   * meanwhile: only the player's answer changes it then.
   */
  madeUp: boolean | null = null;
  /**
   * Whether it was saved before the app showed any sheet, in this form or before it was opened, so
   * that what the app shows later doesn't say which sheet it is for. While `madeUp` is null too,
   * only the player can.
   */
  unsaid = false;
  /** Whether any of it was typed while the page showed made-up data, since the player last said which sheet it is for. */
  overMadeUp = false;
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
    this.ofUnsaved = 'unsaved' in start;
    this.editing = 'editing' in start ? start.editing : null;
    if ('editing' in start) this.madeUp = start.madeUp;
    if ('today' in start) {
      this.date.set(start.today);
    } else if ('unsaved' in start) {
      const { entry, typed, madeUp } = start.unsaved;
      this.seen = entry;
      this.madeUp = madeUp;
      this.unsaid = madeUp === null;
      this.date.set(typed.date);
      this.hours.set(typed.hours);
      this.amount.set(typed.amount);
      this.sign.set(typed.sign);
      this.fromCash.set(typed.fromCash);
      this.buyIn.set(typed.buyIn);
      this.cashOut.set(typed.cashOut);
    } else {
      const { value } = start.editing;
      const cents = KINDS[kind].cents(value);
      this.date.set(value.date);
      if ('hours' in value) this.hours.set(String(value.hours));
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
    const { given, check } = KINDS[this.kind];
    const { cents, faults } = this.fromCash()
      ? { cents: this.workedOut() ?? 0, faults: this.#cashFaults() }
      : this.#signedAmount();
    const result = check(given({ date: this.date(), hours: readNumber(this.hours()), cents }), today);
    return this.#withFaults(result, faults, (value) => entryOf(this.kind, value));
  }

  #withFaults<T>(result: Checked<T>, faults: FormFault[], entry: (value: T) => Entry): ReturnType<Draft['read']> {
    if (result.ok && faults.length === 0) return { ok: true, entry: entry(result.value) };
    // A fault found here says more than the entry's own about the same field.
    const own = result.ok ? [] : result.faults.filter(({ field }) => faults.every((f) => f.field !== field));
    return { ok: false, faults: [...own, ...faults] };
  }

  /** The amount with its sign, which the player chooses rather than types. $0 needs none. */
  #signedAmount(): { cents: number | null; faults: FormFault[] } {
    const { field, noSign } = KINDS[this.kind].amount;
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
