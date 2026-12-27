// The sheet module's interface: the player's Google Sheet, spoken of in Sessions and
// Transfers. Only this folder knows tabs, columns and cells. There are two
// implementations: the in-memory fake (fake.ts) and Google's. Both read a row by the
// rules in rows.ts, and both pass tests/sheet-contract.ts.

/** Whole cents, so sums are exact. Negative is a loss, or money out. */
export type Cents = number;

/** A calendar date, `YYYY-MM-DD`. */
export type CalendarDate = string;

export interface Session {
  date: CalendarDate;
  /** More than zero; may be part hours, such as 4.5. */
  hours: number;
  resultCents: Cents;
}

export interface Transfer {
  date: CalendarDate;
  /** Positive when money goes into the Bankroll, negative when it comes out. */
  amountCents: Cents;
}

/** A Session or Transfer with its row number, as the sheet shows it (the header is row 1). */
export type InRow<T> = T & { row: number };

/** The two tabs the app reads, by the names the player sees. */
export const TABS = {
  sessions: 'Sessions + Summary',
  transfers: 'Withdrawals/Deposits',
} as const;

/** Which of the two tabs. */
export type Tab = keyof typeof TABS;

/** A row that holds something, but not a whole Session or Transfer. */
export interface UnreadableRow {
  /** The tab's name, as the player sees it. */
  tab: (typeof TABS)[Tab];
  row: number;
  /** What is wrong with it, for the player, e.g. `hours is missing`. */
  reason: string;
}

export interface SheetContents {
  /** In sheet order, which need not be date order. */
  sessions: InRow<Session>[];
  /** In sheet order. */
  transfers: InRow<Transfer>[];
  /** The EWMA smoothing rate the player keeps in the sheet. */
  smoothingRate: number;
  /** Rows left out of the lists above. A fully blank row is not one of them. */
  unreadableRows: UnreadableRow[];
}

export interface AddOptions {
  /** Write the row even when a matching one exists. Default: false. */
  addAnyway?: boolean;
}

export type AddOutcome<T> =
  | { kind: 'added'; added: InRow<T> }
  /** Nothing was written: these rows already hold exactly these values. */
  | { kind: 'matching'; matches: InRow<T>[] };

export type EditOutcome<T> =
  | { kind: 'edited'; edited: InRow<T> }
  /**
   * Nothing was written: the row no longer holds the expected values. `now` is what it
   * holds, or null when that isn't a readable Session or Transfer (blank, say).
   */
  | { kind: 'changed'; now: InRow<T> | null };

/**
 * The player's sheet. Every call goes to the sheet afresh: nothing is remembered
 * between calls. Every call rejects with a SheetError when the sheet can't be reached
 * or refuses.
 *
 * Every call settles, whatever the sheet does: the server makes writes wait their turn, so
 * one that never settled would block all the later ones. Google's settle within 16 seconds
 * for all the reading, sign-in included, and 15 more for a write. Only the fake can be held
 * open for longer, by a test.
 */
export interface ResultsSheet {
  /** True when the rows are invented, so the page can say so. */
  readonly madeUp: boolean;
  read(): Promise<SheetContents>;
  /** Adds a row after the last one, whatever its date, unless a matching row exists. */
  addSession(session: Session, options?: AddOptions): Promise<AddOutcome<Session>>;
  addTransfer(transfer: Transfer, options?: AddOptions): Promise<AddOutcome<Transfer>>;
  /** Writes `to` in row `row`, if that row still holds exactly `expected`. */
  editSession(row: number, expected: Session, to: Session): Promise<EditOutcome<Session>>;
  editTransfer(row: number, expected: Transfer, to: Transfer): Promise<EditOutcome<Transfer>>;
}

/**
 * How a call failed. `did-not-happen`: nothing was written, for certain (a failed read
 * is always this). `outcome-unknown`: the write was sent, and may or may not have landed.
 */
export type SheetFailure = 'did-not-happen' | 'outcome-unknown';

export class SheetError extends Error {
  readonly failure: SheetFailure;

  /** `message` says what went wrong, for the player; it never holds a secret. */
  constructor(failure: SheetFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SheetError';
    this.failure = failure;
  }
}
