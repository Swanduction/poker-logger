// The page's client for the HTTP API. Each call throws an ApiError when the server
// refuses, fails or can't be reached.
import type { AddBody, EditBody, EntryFault, ErrorBody, ErrorKind, ResultsAnswer } from '../server/answers.ts';
import type { AddOutcome, EditOutcome, Session, Transfer } from '../sheet/index.ts';
import type { Period } from '../stats/index.ts';

export type { ResultsAnswer } from '../server/answers.ts';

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

  constructor(status: number | null, message: string, body: Partial<ErrorBody> = {}) {
    super(message);
    this.status = status;
    this.kind = body.kind ?? null;
    this.madeUp = body.madeUp ?? null;
    this.faults = body.faults ?? [];
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(null, 'Your PC could not be reached.');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Partial<ErrorBody>;
    throw new ApiError(res.status, body.error ?? `The server answered ${res.status}.`, body);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(null, 'The connection to your PC was lost.');
  }
}

const send = <T>(method: 'POST' | 'PUT', path: string, body: unknown): Promise<T> =>
  request<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  /** Everything the sheet holds, with the figures for `period`. */
  results: ({ from, to }: Period, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (from !== null) query.set('from', from);
    if (to !== null) query.set('to', to);
    return request<ResultsAnswer>(query.size === 0 ? '/results' : `/results?${query}`, { signal });
  },
  addSession: (body: AddBody<Session>) => send<AddOutcome<Session>>('POST', '/sessions', body),
  addTransfer: (body: AddBody<Transfer>) => send<AddOutcome<Transfer>>('POST', '/transfers', body),
  editSession: (row: number, body: EditBody<Session>) =>
    send<EditOutcome<Session>>('PUT', `/sessions/${row}`, body),
  editTransfer: (row: number, body: EditBody<Transfer>) =>
    send<EditOutcome<Transfer>>('PUT', `/transfers/${row}`, body),
};
