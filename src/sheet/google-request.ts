// One request to Google: its time limit, what may be tried again, and what each failure
// means to the player. Used by google-api.ts, and by a sign-in that asks Google for its token.
//
// The messages are for the player. They never hold the sheet's ID, an account's address or
// Google's own words, which can quote either.
import { SheetError } from './index.ts';

/** Milliseconds for one request, a read or a sign-in; each may be tried once more. */
const READ_LIMIT = 8_000;

/** A failed read that may work when tried again. */
export class Passing extends SheetError {}

/** No whole answer came: too slow, or the connection was lost. */
export class NoAnswer extends Error {}

export interface Answer {
  status: number;
  /** The JSON answered, or null when it wasn't JSON. */
  body: unknown;
}

/** Sends one request, with no limit but `signal`. */
export async function request(send: typeof fetch, url: string, init: RequestInit, signal: AbortSignal): Promise<Answer> {
  signal.throwIfAborted();
  let text: string;
  let status: number;
  try {
    const res = await send(url, { ...init, signal });
    ({ status } = res);
    // A refusal is one whatever becomes of its text.
    text = res.ok ? await res.text() : await res.text().catch(() => '');
  } catch {
    throw new NoAnswer();
  }
  const body = parse(text);
  if (status >= 200 && status < 300 && body === null) throw new NoAnswer();
  return { status, body };
}

/** Sends one request that changes nothing in the sheet; whatever goes wrong but a refusal is Passing. */
export async function readRequest(send: typeof fetch, url: string, init: RequestInit, outer: AbortSignal): Promise<Answer> {
  const answer = await within(READ_LIMIT, outer, (signal) => request(send, url, init, signal)).catch((err: unknown) => {
    if (err instanceof NoAnswer) throw new Passing('did-not-happen', 'Google Sheets could not be reached.');
    if (err instanceof TooSlow) throw new Passing('did-not-happen', 'Google Sheets did not answer in time.');
    throw err;
  });
  if (answer.status >= 500) throw new Passing('did-not-happen', refusal(answer.status));
  return answer;
}

/** The work passed its limit. */
export class TooSlow extends Error {}

/**
 * Runs `work` for at most `ms`, or until `outer` aborts. Then it rejects with TooSlow and
 * aborts the work's signal, without waiting for the work to notice.
 */
export async function within<T>(ms: number, outer: AbortSignal | null, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const own = new AbortController();
  const cutOff = Promise.withResolvers<never>();
  const stop = () => {
    cutOff.reject(new TooSlow());
    own.abort();
  };
  const timer = setTimeout(stop, ms);
  outer?.addEventListener('abort', stop);
  if (outer?.aborted) stop();
  try {
    return await Promise.race([cutOff.promise, work(own.signal)]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}

/** Tries again, once, when the first try failed in a way that may pass. */
export async function twice<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof Passing)) throw err;
    return attempt();
  }
}

/** What to do about an answer that isn't a yes, for the player. */
export function refusal(status: number): string {
  switch (status) {
    case 401:
      return 'Google no longer accepts the sign-in. Try again.';
    case 403:
      return "Google refused access to the sheet. Share it, as Editor, with the service account: its address is client_email in the key file. The Google Sheets API must also be on in the account's Google Cloud project.";
    case 404:
      return 'Google has no sheet with the ID in POKER_LOGGER_SHEET_ID. Check it against the address of the sheet.';
    case 429:
      return "Google's limit on requests per minute is used up. Try again in a minute.";
    default:
      return `Google Sheets answered with an error (${status}).`;
  }
}

/** The JSON in `text`, or null when it isn't any. */
export function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
