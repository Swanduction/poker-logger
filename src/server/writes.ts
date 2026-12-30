// When an add or edit is done: once, however often its request arrives, one at a time, and
// never while an earlier one may still reach the sheet. The page gives up on a save after
// 35 seconds (src/web/api.ts), so each is answered within 32: 17 at most before its write
// is sent, and the 15 that may take (src/sheet/index.ts).
import { SheetError } from '../sheet/index.ts';

/** How long an answer is kept for a repeat. The browser sends one as soon as the connection dies. */
const KEPT_MS = 10 * 60_000;
/** The latest a write may begin after it was asked for: what is left is enough for a usual read of the sheet. */
const BEGIN_WITHIN_MS = 14_000;
/** The latest anything of it may be sent to be written. */
const SEND_WITHIN_MS = 17_000;

/**
 * Gives a function that does `work` the first time it is handed a key, and gives every
 * repeat of that key the same promise: while the work waits or runs, and for KEPT_MS after,
 * a failure included.
 *
 * Chrome sends a POST again by itself when a connection it has used before dies before any
 * answer, and the page can't tell. A restarted server has forgotten the keys. Then a
 * repeated add is still checked against the sheet, but a repeated "Save anyway" has said to
 * skip that check, and could write a second row.
 */
export function eachOnce(): <R>(key: string, work: () => Promise<R>) => Promise<R> {
  const begun = new Map<string, Promise<unknown>>();
  return <R>(key: string, work: () => Promise<R>) => {
    const before = begun.get(key) as Promise<R> | undefined;
    if (before !== undefined) return before;
    const mine = work();
    begun.set(key, mine);
    const forgetLater = () => void setTimeout(() => begun.delete(key), KEPT_MS).unref();
    mine.then(forgetLater, forgetLater);
    return mine;
  };
}

/**
 * Gives a function that does each write it is handed in turn: once those before it have
 * ended and none of them can land any more. So the sheet module's own checks (a matching
 * row, a changed row) see everything written before. A write whose turn doesn't come in
 * time is refused, with nothing sent: it says when to try again. `write` must pass its
 * signal on to the sheet, which then sends nothing too late to be answered in time.
 *
 * A restarted server has forgotten which writes may still land: docs/running-live.md tells
 * the player when to wait before saving again.
 */
export function inTurn(): <R>(write: (signal: AbortSignal) => Promise<R>) => Promise<R> {
  /** Resolves once the last write handed over, and all before it, can't land any more. */
  let allOver: Promise<void> = Promise.resolve();
  /** When the write that holds up the others is sure to be over, as performance.now() counts; null while none has been left unanswered. */
  let heldUntil: number | null = null;

  return async (write) => {
    const before = allOver;
    const mine = Promise.withResolvers<void>();
    allOver = before.then(() => mine.promise);

    const tooLate = Promise.withResolvers<never>();
    const signal = new AbortController();
    const timers = [
      setTimeout(() => tooLate.reject(notYet(heldUntil)), BEGIN_WITHIN_MS),
      setTimeout(() => signal.abort(), SEND_WITHIN_MS),
    ];
    try {
      await Promise.race([before, tooLate.promise]);
      const done = await write(signal.signal);
      mine.resolve();
      return done;
    } catch (err) {
      const mayLand = err instanceof SheetError ? err.mayLand : null;
      if (mayLand === null) {
        mine.resolve();
      } else {
        heldUntil = mayLand.until;
        void mayLand.over.then(() => {
          heldUntil = null;
          mine.resolve();
        });
      }
      throw err;
    } finally {
      timers.forEach(clearTimeout);
    }
  };
}

/** The refusal of a write whose turn didn't come. */
function notYet(heldUntil: number | null): SheetError {
  if (heldUntil === null) {
    return new SheetError('did-not-happen', 'Another save is still under way, so nothing was sent now. Try again in a minute.');
  }
  const minutes = Math.max(1, Math.ceil((heldUntil - performance.now()) / 60_000));
  return new SheetError(
    'did-not-happen',
    `An earlier save may still reach your sheet, so nothing was sent now. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`,
  );
}
