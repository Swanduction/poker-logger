// The in-memory fake sheet, on made-up rows: what the app uses in development, and what
// tests seed and control. It answers as the real sheet would, and forgets everything
// when the process ends.
import {
  SheetError,
  TABS,
  type AddOptions,
  type AddOutcome,
  type EditOutcome,
  type Marker,
  type ResultsSheet,
  type Session,
  type SheetContents,
  type Tab,
  type Transfer,
  type WriteOptions,
} from './index.ts';
import { isBlank, readable, rowRules, unreadable, type RawRow, type RowRules } from './rows.ts';

/** What the sheet starts with. Row 1 is the header, so the first row given is row 2. */
export interface FakeSeed {
  /** `[date, hours, Result in dollars]` */
  sessions?: readonly RawRow[];
  /** `[date, amount in dollars]` */
  transfers?: readonly RawRow[];
  smoothingRate?: number;
}

/**
 * How a call fails. An unknown outcome is a write's: the row was written, or wasn't,
 * and the caller can't tell which. By then it is over: nothing lands later (see leaveNextOpen).
 */
export type FakeFailure = 'did-not-happen' | 'unknown-and-written' | 'unknown-and-not-written';

/** Which call a control is aimed at: a read, or a write (an add or edit). */
export type FakeCall = 'read' | 'write';

/** A call held open until the test lets it go. */
export interface HeldCall {
  /** Resolves once a call is being held. */
  reached: Promise<void>;
  /** Lets the call go on. */
  release(): void;
}

export interface FakeSheet extends ResultsSheet {
  /** Writes rows straight after the tab's last row; gives their row numbers. */
  putRows(tab: Tab, rows: readonly RawRow[]): number[];
  /** Overwrites a row behind the app's back. */
  changeRow(tab: Tab, row: number, cells: RawRow): void;
  /** The tab's rows as they stand, from row 2 on. */
  rows(tab: Tab): RawRow[];
  /** How many rows the app has written, by adding or editing. */
  readonly writes: number;
  /**
   * Makes one call fail: the next, or the next `on` that kind. An unknown outcome is
   * always the next write's that gets as far as writing. Several for one kind of call come
   * in the order they were asked for.
   */
  failNext(how: FakeFailure, on?: FakeCall): void;
  /**
   * Leaves the next write that gets as far as writing with no answer: it fails with an unknown
   * outcome and may still land, which it does at `land()`.
   */
  leaveNextOpen(): { land(): void };
  /**
   * Has the last request to write arrive once more, as when the browser repeats one by itself.
   * Nobody hears what becomes of it.
   */
  repeatLastWrite(): void;
  /**
   * Holds one call open: the next, or the next `on` that kind. A read is held with the
   * rows it will answer with already in hand; a write, after its checks and just before
   * it writes (one that writes nothing isn't held).
   */
  holdNext(on?: FakeCall): HeldCall;
}

/** The first row under the header. */
const FIRST_ROW = 2;

/** The smoothing rate a fake holds unless its seed says otherwise. */
const SMOOTHING_RATE = 0.00277;

export function createFakeSheet(seed: FakeSeed = {}): FakeSheet {
  const tabs: Record<Tab, RawRow[]> = {
    sessions: [...(seed.sessions ?? [])],
    transfers: [...(seed.transfers ?? [])],
  };
  const smoothingRate = seed.smoothingRate ?? SMOOTHING_RATE;
  const markers = new Set<Marker>();
  let writes = 0;
  let lastWrite = () => {};
  const failures: { how: FakeFailure; on?: FakeCall }[] = [];
  const leftOpen: { found(arrive: () => void): void; over: Promise<void> }[] = [];
  const holds: { on?: FakeCall; reach(): void; released: Promise<void> }[] = [];

  /** The first control waiting for this kind of call, taken off the list. */
  function take<C extends { on?: FakeCall }>(controls: C[], call: FakeCall): C | undefined {
    const at = controls.findIndex((c) => (c.on ?? call) === call);
    return at < 0 ? undefined : controls.splice(at, 1)[0];
  }

  /** Waits here when a test holds this kind of call. */
  async function holdHere(call: FakeCall): Promise<void> {
    const hold = take(holds, call);
    hold?.reach();
    await hold?.released;
  }

  /** Fails here when the first failure asked for this kind of call is one that did not happen. */
  function failBefore(call: FakeCall): void {
    if (failures.find((f) => (f.on ?? call) === call)?.how === 'did-not-happen') {
      take(failures, call);
      throw new SheetError('did-not-happen', 'The sheet could not be reached.');
    }
  }

  /** Stops here once the caller wants nothing more written. */
  function stopIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new SheetError('did-not-happen', 'The sheet did not answer in time.');
  }

  /**
   * The last step of every add and edit: writes, unless a test says otherwise or the Marker is
   * already there.
   */
  async function write(put: () => void, { signal, marker, forget = [] }: WriteOptions): Promise<void> {
    /** One arrival of the request: all of it, or nothing when its Marker is there. */
    const arrive = () => {
      if (marker !== undefined && markers.has(marker)) return;
      put();
      writes += 1;
      if (marker !== undefined) markers.add(marker);
      for (const each of forget) markers.delete(each);
    };
    await holdHere('write');
    stopIfAborted(signal);
    failBefore('write');
    lastWrite = arrive;
    const open = leftOpen.shift();
    if (open) {
      open.found(arrive);
      throw new SheetError('outcome-unknown', 'The sheet did not answer in time.', { over: open.over, until: performance.now() + 180_000 });
    }
    const unknown = take(failures, 'write');
    if (unknown?.how !== 'unknown-and-not-written') arrive();
    if (unknown) throw new SheetError('outcome-unknown', 'The sheet did not answer in time.');
  }

  /** The index of the first free row after the last one that holds anything. */
  const endOf = (tab: Tab): number => tabs[tab].findLastIndex((cells) => !isBlank(cells)) + 1;

  function putRows(tab: Tab, rows: readonly RawRow[]): number[] {
    const start = endOf(tab);
    return rows.map((cells, i) => {
      tabs[tab][start + i] = [...cells];
      return start + i + FIRST_ROW;
    });
  }

  async function add<T>(
    tab: Tab,
    rules: RowRules<T>,
    value: T,
    { addAnyway = false, ...how }: AddOptions = {},
  ): Promise<AddOutcome<T>> {
    stopIfAborted(how.signal);
    const matches = addAnyway ? [] : readable(rules, tabs[tab], FIRST_ROW).filter((r) => rules.same(r, value));
    if (matches.length > 0) {
      failBefore('write');
      return { kind: 'matching', matches };
    }
    let row = endOf(tab) + FIRST_ROW;
    await write(() => {
      [row] = putRows(tab, [rules.write(value)]) as [number];
    }, how);
    return { kind: 'added', added: { ...value, row } };
  }

  async function edit<T>(
    tab: Tab,
    rules: RowRules<T>,
    row: number,
    expected: T,
    to: T,
    how: WriteOptions = {},
  ): Promise<EditOutcome<T>> {
    stopIfAborted(how.signal);
    const now = readable(rules, tabs[tab], FIRST_ROW).find((r) => r.row === row) ?? null;
    if (now === null || !rules.same(now, expected)) {
      failBefore('write');
      return { kind: 'changed', now };
    }
    // As Google's does, an edit that changes nothing writes nothing.
    if (rules.same(expected, to)) {
      failBefore('write');
      return { kind: 'edited', edited: { ...to, row } };
    }
    await write(() => {
      tabs[tab][row - FIRST_ROW] = rules.write(to);
    }, how);
    return { kind: 'edited', edited: { ...to, row } };
  }

  function contents(): SheetContents {
    return {
      sessions: readable(rowRules.sessions, tabs.sessions, FIRST_ROW),
      transfers: readable(rowRules.transfers, tabs.transfers, FIRST_ROW),
      smoothingRate,
      unreadableRows: (['sessions', 'transfers'] as const).flatMap((tab) => unreadable(tab, tabs[tab], FIRST_ROW)),
    };
  }

  return {
    madeUp: true,
    async read() {
      const asItBegan = contents();
      await holdHere('read');
      failBefore('read');
      return asItBegan;
    },
    async landed(asked) {
      const asItBegan = asked.filter((marker) => markers.has(marker));
      await holdHere('read');
      failBefore('read');
      return asItBegan;
    },
    addSession: (session: Session, options) => add('sessions', rowRules.sessions, session, options),
    addTransfer: (transfer: Transfer, options) => add('transfers', rowRules.transfers, transfer, options),
    editSession: (row, expected, to, how) => edit('sessions', rowRules.sessions, row, expected, to, how),
    editTransfer: (row, expected, to, how) => edit('transfers', rowRules.transfers, row, expected, to, how),

    putRows,
    changeRow(tab, row, cells) {
      const i = row - FIRST_ROW;
      if (!(i in tabs[tab])) throw new Error(`the fake sheet has no row ${row} in ${TABS[tab]}`);
      tabs[tab][i] = [...cells];
    },
    rows: (tab) => tabs[tab].map((cells) => [...cells]),
    get writes() {
      return writes;
    },
    failNext(how, on) {
      failures.push({ how, on: how === 'did-not-happen' ? on : 'write' });
    },
    leaveNextOpen() {
      const over = Promise.withResolvers<void>();
      let arrive = () => {};
      leftOpen.push({ found: (its) => (arrive = its), over: over.promise });
      return {
        land() {
          arrive();
          over.resolve();
        },
      };
    },
    repeatLastWrite: () => lastWrite(),
    holdNext(on) {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      holds.push({ on, reach: reached.resolve, released: released.promise });
      return { reached: reached.promise, release: released.resolve };
    },
  };
}
