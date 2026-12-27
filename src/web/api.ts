// The page's client for the HTTP API. Each call throws an ApiError when the server
// refuses, fails or can't be reached, or gives no whole answer in time.
import type { AddBody, EditBody, EntryFault, ErrorBody, ErrorKind, OneSend, ResultsAnswer } from '../server/answers.ts';
import type { AddOutcome, EditOutcome, Session, Transfer } from '../sheet/index.ts';
import type { Period } from '../stats/index.ts';

export type { ResultsAnswer } from '../server/answers.ts';

/** How long the figures may take before the PC counts as unreachable, as when it is asleep. */
const RESULTS_LIMIT_MS = 20_000;
/** The server answers a save within 32 s, its wait behind another save included (src/server/writes.ts). */
const SAVE_LIMIT_MS = 35_000;

/** What Tailscale answers for this PC when the app, or the PC, isn't there. The service worker (public/sw.js) has the same. */
const PC_AWAY = [502, 503, 504];

/** `message` is for the player. */
export class ApiError extends Error {
  /** The HTTP status, or null when no answer came. */
  readonly status: number | null;
  /** The server's word for what went wrong, or null when the answer wasn't the API's own. */
  readonly kind: ErrorKind | null;
  /** Whether the server's data is made up, or null when it didn't say. */
  readonly madeUp: boolean | null;
  /** The fields the server refused, if that is what went wrong. */
  readonly faults: EntryFault[];
  /** Whether the request may have left the phone. */
  readonly sent: boolean;

  constructor(status: number | null, message: string, body: Partial<ErrorBody> = {}, { sent = true } = {}) {
    super(message);
    this.status = status;
    this.sent = sent;
    this.kind = body.kind ?? null;
    this.madeUp = body.madeUp ?? null;
    this.faults = body.faults ?? [];
  }

  /** Whether it came from no server of this app, so the PC is off, asleep or out of reach. */
  get unreachable(): boolean {
    return this.status === null || PC_AWAY.includes(this.status);
  }
}

async function request<T>(path: string, limitMs: number, init: RequestInit = {}): Promise<T> {
  // A timer rather than AbortSignal.timeout, which a test's clock can't move.
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), limitMs);
  const lost = (message: string) => new ApiError(null, limit.signal.aborted ? 'Your PC did not answer in time.' : message);
  try {
    const signal = AbortSignal.any([limit.signal, ...(init.signal ? [init.signal] : [])]);
    const res = await fetch(`/api${path}`, { ...init, signal }).catch(() => {
      throw lost('Your PC could not be reached.');
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as Partial<ErrorBody>;
      throw new ApiError(res.status, body.error ?? `The server answered ${res.status}.`, body);
    }
    return await (res.json() as Promise<T>).catch(() => {
      throw lost('The connection to your PC was lost.');
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Sends an add or edit, each time with a new ID, so that only a repeat the browser makes by itself has an old one. */
async function send<T>(method: 'POST' | 'PUT', path: string, body: OneSend): Promise<T> {
  // Not tried at all, so that it is certain nothing was saved. Afterwards nobody could tell.
  if (!navigator.onLine) throw new ApiError(null, 'Your phone is offline, so nothing was sent.', {}, { sent: false });
  const headers = { 'content-type': 'application/json' };
  return request<T>(path, SAVE_LIMIT_MS, { method, headers, body: JSON.stringify({ ...body, sendId: crypto.randomUUID() }) });
}

export const api = {
  /** Everything the sheet holds, with the figures for `period`. */
  results: ({ from, to }: Period, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (from !== null) query.set('from', from);
    if (to !== null) query.set('to', to);
    return request<ResultsAnswer>(query.size === 0 ? '/results' : `/results?${query}`, RESULTS_LIMIT_MS, { signal });
  },
  addSession: (body: AddBody<Session>) => send<AddOutcome<Session>>('POST', '/sessions', body),
  addTransfer: (body: AddBody<Transfer>) => send<AddOutcome<Transfer>>('POST', '/transfers', body),
  editSession: (row: number, body: EditBody<Session>) =>
    send<EditOutcome<Session>>('PUT', `/sessions/${row}`, body),
  editTransfer: (row: number, body: EditBody<Transfer>) =>
    send<EditOutcome<Transfer>>('PUT', `/transfers/${row}`, body),
};
