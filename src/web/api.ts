// The page's client for the HTTP API. Each call throws an ApiError when the server
// refuses, fails or can't be reached.
import type { ErrorBody, ErrorKind, ResultsAnswer } from '../server/answers.ts';

export type { ResultsAnswer } from '../server/answers.ts';

/** `message` is for the player. */
export class ApiError extends Error {
  /** The HTTP status, or null when no answer came. */
  readonly status: number | null;
  /** The server's word for what went wrong, or null when the answer wasn't the API's own. */
  readonly kind: ErrorKind | null;
  /** Whether the server's data is made up, or null when it didn't say. */
  readonly madeUp: boolean | null;

  constructor(status: number | null, message: string, body: Partial<ErrorBody> = {}) {
    super(message);
    this.status = status;
    this.kind = body.kind ?? null;
    this.madeUp = body.madeUp ?? null;
  }
}

async function get<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`);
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

export const api = {
  results: () => get<ResultsAnswer>('/results'),
};
