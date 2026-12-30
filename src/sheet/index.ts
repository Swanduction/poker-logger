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

/**
 * An invisible note that a write leaves in the sheet together with its row: a whole number from
 * 1 to 2,147,483,647, drawn afresh for each save (newMarker). The sheet takes each one only
 * once, so a request that arrives twice is written once. It outlives its row.
 */
export type Marker = number;

/** A Marker at random. Beside a thousand in the sheet, one in about two million is taken already. */
export const newMarker = (): Marker => (crypto.getRandomValues(new Uint32Array(1))[0]! & 0x7fff_ffff) || 1;

export interface WriteOptions {
  /**
   * The Marker to leave with the row, for this one call only: a second call with it writes
   * nothing and is told as done, for an add with the row it would have had. Without one, a request that arrives twice can write twice, and
   * a refusal is taken at its word.
   */
  marker?: Marker;
  /** Markers to delete in the same write; one that isn't there is no matter. A call that writes nothing deletes none. */
  forget?: readonly Marker[];
  /**
   * Once it aborts, nothing more is sent to be written, and a call that hasn't sent its write
   * rejects with `did-not-happen`. One that has goes on.
   */
  signal?: AbortSignal;
}

export interface AddOptions extends WriteOptions {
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
 * for all the reading, sign-in included, and 15 more for a write and any question about its
 * Marker. Only the fake can be held open for longer, by a test.
 *
 * A write can still land after its call has settled: the SheetError says so (`mayLand`).
 * Until that is over, no other add or edit may be asked for: its check would miss what the
 * first is about to write, or it would be overwritten by it. Reading is fine. The sheet
 * doesn't guard this itself, and nothing remembers it once the process has ended.
 */
export interface ResultsSheet {
  /** True when the rows are invented, so the page can say so. */
  readonly madeUp: boolean;
  read(): Promise<SheetContents>;
  /** Those of `markers` that are in the sheet: the writes that landed, whatever became of their rows. */
  landed(markers: readonly Marker[]): Promise<Marker[]>;
  /** Adds a row after the last one, whatever its date, unless a matching row exists. */
  addSession(session: Session, options?: AddOptions): Promise<AddOutcome<Session>>;
  addTransfer(transfer: Transfer, options?: AddOptions): Promise<AddOutcome<Transfer>>;
  /** Writes `to` in row `row`, if that row still holds exactly `expected`. */
  editSession(row: number, expected: Session, to: Session, options?: WriteOptions): Promise<EditOutcome<Session>>;
  editTransfer(row: number, expected: Transfer, to: Transfer, options?: WriteOptions): Promise<EditOutcome<Transfer>>;
}

/**
 * How a call failed. `did-not-happen`: nothing was written, for certain (a failed read
 * is always this). `outcome-unknown`: the write was sent, and may or may not have landed.
 */
export type SheetFailure = 'did-not-happen' | 'outcome-unknown';

/** A write that nobody has word of, and that the sheet may still apply. */
export interface MayLand {
  /** Resolves, and never rejects, once it has landed or can't any more. */
  over: Promise<void>;
  /** The latest that will be, in milliseconds as performance.now() gives them: setting the PC's clock doesn't move it. */
  until: number;
}

export class SheetError extends Error {
  readonly failure: SheetFailure;
  /** Set when the outcome isn't only unknown but still open; null when nothing more can happen. */
  readonly mayLand: MayLand | null;
  /** Whether the fault is the sheet's own, so that opening another one, or being let in again, may help. */
  readonly ofSheet: boolean;

  /** `message` says what went wrong, for the player; it never holds a secret. */
  constructor(failure: SheetFailure, message: string, mayLand: MayLand | null = null, { ofSheet = false } = {}) {
    super(message);
    this.name = 'SheetError';
    this.failure = failure;
    this.mayLand = mayLand;
    this.ofSheet = ofSheet;
  }
}
