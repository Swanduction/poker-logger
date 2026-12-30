// Google's Sheets API over HTTP for one spreadsheet, signed in as a service account: the
// sign-in, the time limits, what may be tried again, and what each failure means. It
// knows nothing of tabs or columns (google.ts does).
//
// Every call here settles within its limits, whatever Google, the network or the disk
// does: a limit rejects by itself, and doesn't wait for the work it cuts off. A write isn't
// cut off: Google may apply it all the same, so its request is left open, to hear when
// it is over.
//
// Its messages are for the player. They never hold the key, the account's address, the
// sheet's ID or Google's own words, which can quote any of them.
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SheetError, type MayLand } from './index.ts';

/** Milliseconds for one request, a read or a sign-in; each may be tried once more. */
const READ_LIMIT = 8_000;
/** Milliseconds for all the reading of one operation: every read, sign-in and retry. */
const READING_LIMIT = 16_000;
/** Milliseconds for a write, which is never tried again. */
const WRITE_LIMIT = 15_000;
/**
 * Milliseconds after which a write with no answer can't land any more. Google gives up on a
 * request it has processed for 180 seconds (Sheets API, "Usage limits"); the rest is for
 * its way there. So this isn't certain when a request takes over 20 seconds to reach Google
 * (the connection stops just after sending) and Google is then as slow as it may be. A
 * longer wait would be paid at every save with no answer.
 */
const LANDS_WITHIN = 200_000;

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
/** A sign-in is renewed this long before it runs out, so that it outlasts an operation. */
const RENEW_EARLY = 5 * 60_000;

export interface GoogleApiOptions {
  sheetId: string;
  /** The service account's JSON key file. */
  keyFile: string;
  /** Sends the requests. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** GETs the spreadsheet with this query. */
export type Get = (query: URLSearchParams) => Promise<unknown>;

export interface GoogleApi {
  /**
   * Runs all the reading of one operation within READING_LIMIT. Any failure is
   * `did-not-happen`. A request the work makes after the limit isn't sent. `signal` ends it sooner.
   */
  reading<T>(work: (get: Get) => Promise<T>, signal?: AbortSignal): Promise<T>;
  /**
   * POSTs one batchUpdate, which Google applies whole or not at all. It comes after a
   * reading(), whose sign-in it uses. Only Google's own yes or refusal (4xx) says that it is
   * over. After a lost connection, a 5xx or no answer in time it may still land.
   */
  write(body: object, query?: URLSearchParams): Promise<unknown>;
}

/** Google refused a read; `status` and `reason` say how. `reason` is Google's: never show it. */
export class ReadRefused extends SheetError {
  readonly status: number;
  readonly reason: string;

  constructor(answer: Answer) {
    super('did-not-happen', refusal(answer.status));
    this.status = answer.status;
    this.reason = reasonIn(answer.body);
  }
}

/** A failed read that may work when tried again. */
class Passing extends SheetError {}

/** No whole answer came: too slow, or the connection was lost. */
class NoAnswer extends Error {}

interface Answer {
  status: number;
  /** The JSON answered, or null when it wasn't JSON. */
  body: unknown;
}

export function createGoogleApi({ sheetId, keyFile, fetch: send = fetch }: GoogleApiOptions): GoogleApi {
  const address = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}`;
  let signedIn: { token: string; renewAt: number } | null = null;

  async function request(url: string, init: RequestInit, signal: AbortSignal): Promise<Answer> {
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

  /** One read request; whatever goes wrong but a refusal is Passing. */
  async function readRequest(url: string, init: RequestInit, outer: AbortSignal): Promise<Answer> {
    const answer = await within(READ_LIMIT, outer, (signal) => request(url, init, signal)).catch((err: unknown) => {
      if (err instanceof NoAnswer) throw new Passing('did-not-happen', 'Google Sheets could not be reached.');
      if (err instanceof TooSlow) throw new Passing('did-not-happen', 'Google Sheets did not answer in time.');
      throw err;
    });
    if (answer.status >= 500) throw new Passing('did-not-happen', refusal(answer.status));
    return answer;
  }

  /** The sign-in's token, from Google when there is none that will last. */
  async function signIn(signal: AbortSignal): Promise<string> {
    if (signedIn && Date.now() < signedIn.renewAt) return signedIn.token;
    const assertion = signedClaim(await readKey(keyFile));
    const { status, body } = await twice(() =>
      readRequest(
        TOKEN_URL,
        {
          method: 'POST',
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
        },
        signal,
      ),
    );
    const { access_token: token, expires_in: seconds } = (body ?? {}) as { access_token?: unknown; expires_in?: unknown };
    if (status === 429) throw new SheetError('did-not-happen', refusal(status));
    if (status !== 200 || typeof token !== 'string') {
      throw new SheetError(
        'did-not-happen',
        "Google refused the sign-in. Check that the key in POKER_LOGGER_GOOGLE_KEY_FILE hasn't been deleted in Google Cloud, and that this PC's clock is right.",
      );
    }
    signedIn = { token, renewAt: Date.now() + (typeof seconds === 'number' ? seconds * 1000 : 0) - RENEW_EARLY };
    return token;
  }

  async function get(query: URLSearchParams, signal: AbortSignal): Promise<unknown> {
    // The sign-in has its own second try. Were it inside this one's, it could be sent 4 times.
    let token: string | null = await signIn(signal);
    const answer = await twice(async () => {
      token ??= await signIn(signal);
      const got = await readRequest(`${address}?${query}`, { headers: { authorization: `Bearer ${token}` } }, signal);
      if (got.status === 401) {
        // The sign-in ran out early or was withdrawn: sign in afresh.
        signedIn = null;
        token = null;
        throw new Passing('did-not-happen', refusal(got.status));
      }
      return got;
    });
    if (answer.status !== 200) throw new ReadRefused(answer);
    return answer.body;
  }

  return {
    async reading(work, stop) {
      try {
        return await within(READING_LIMIT, stop ?? null, (signal) => work((query) => get(query, signal)));
      } catch (err) {
        if (err instanceof TooSlow) throw new SheetError('did-not-happen', 'Google Sheets did not answer in time.');
        throw err;
      }
    },
    async write(body, query = new URLSearchParams()) {
      if (!signedIn) throw new SheetError('did-not-happen', refusal(401));
      const init = {
        method: 'POST',
        headers: { authorization: `Bearer ${signedIn.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      };
      const tooLong = new AbortController();
      const asked = request(`${address}:batchUpdate?${query}`, init, tooLong.signal);
      const mayLand = landing(asked, () => tooLong.abort());
      const answer = await within(WRITE_LIMIT, null, () => asked).catch((err: unknown) => {
        if (err instanceof TooSlow) throw new SheetError('outcome-unknown', 'Google Sheets did not answer in time.', mayLand);
        if (err instanceof NoAnswer) throw new SheetError('outcome-unknown', 'The connection to Google Sheets was lost.', mayLand);
        throw err;
      });
      if (answer.status === 200) return answer.body;
      if (answer.status === 401) signedIn = null;
      if (isRefusal(answer)) throw new SheetError('did-not-happen', refusal(answer.status));
      throw new SheetError('outcome-unknown', refusal(answer.status), mayLand);
    },
  };
}

const isRefusal = ({ status }: Answer): boolean => status >= 400 && status < 500;

/** When the write just `asked` for is over: at Google's own word, or else after LANDS_WITHIN, when it calls `giveUp`. */
function landing(asked: Promise<Answer>, giveUp: () => void): MayLand {
  const over = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    over.resolve();
    giveUp();
  }, LANDS_WITHIN);
  timer.unref(); // the app may stop meanwhile
  asked.then(
    (answer) => {
      if (answer.status !== 200 && !isRefusal(answer)) return;
      clearTimeout(timer);
      over.resolve();
    },
    () => {}, // a lost connection says nothing of what became of it
  );
  return { over: over.promise, until: performance.now() + LANDS_WITHIN };
}

/** The work passed its limit. */
class TooSlow extends Error {}

/**
 * Runs `work` for at most `ms`, or until `outer` aborts. Then it rejects with TooSlow and
 * aborts the work's signal, without waiting for the work to notice.
 */
async function within<T>(ms: number, outer: AbortSignal | null, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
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
async function twice<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof Passing)) throw err;
    return attempt();
  }
}

/** What to do about an answer that isn't a yes, for the player. */
function refusal(status: number): string {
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

function reasonIn(body: unknown): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === 'string' ? message : '';
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

interface Key {
  client_email: string;
  private_key: string;
}

async function readKey(file: string): Promise<Key> {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new SheetError(
      'did-not-happen',
      "The Google key file can't be read. Check that POKER_LOGGER_GOOGLE_KEY_FILE names it and that you may read it.",
    );
  });
  const key = parse(text) as Partial<Key> | null;
  if (typeof key?.client_email !== 'string' || typeof key.private_key !== 'string') throw notAKey();
  return key as Key;
}

const notAKey = () =>
  new SheetError(
    'did-not-happen',
    "The file POKER_LOGGER_GOOGLE_KEY_FILE names isn't a service account's JSON key. Download a new key from Google Cloud.",
  );

/** The signed claim a service account trades for a token (Google's OAuth 2.0 for service accounts). */
function signedClaim(key: Key): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const claim = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  try {
    return `${claim}.${createSign('RSA-SHA256').update(claim).sign(key.private_key, 'base64url')}`;
  } catch {
    throw notAKey();
  }
}
