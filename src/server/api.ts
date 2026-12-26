// The HTTP API under /api: joins the sheet to the page. It keeps no copy of the sheet;
// every request reads it afresh.
//
// Every error is an ErrorBody. A failing sheet answers 500, never 502, 503 or 504:
// those come only from Tailscale, and mean this PC's server can't be reached.
import { Hono } from 'hono';
import { SheetError, type ResultsSheet } from '../sheet/index.ts';
import type { ErrorBody, ErrorKind, ResultsAnswer } from './answers.ts';

export interface ApiOptions {
  sheet: ResultsSheet;
  now: () => Date;
}

export function createApi({ sheet, now }: ApiOptions): Hono {
  const api = new Hono();
  const { madeUp } = sheet;
  const errorBody = (kind: ErrorKind, error: string): ErrorBody => ({ kind, error, madeUp });

  api.use(async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
  });

  api.onError((err, c) => {
    if (err instanceof SheetError) {
      console.error(`poker-logger: ${c.req.method} ${c.req.path}: ${err.message}`);
      return c.json(errorBody('sheet-failed', err.message), 500);
    }
    console.error(err);
    return c.json(errorBody('server-failed', 'Something went wrong in the app’s server.'), 500);
  });

  api.get('/results', async (c) => {
    const contents = await sheet.read();
    const answer: ResultsAnswer = {
      ...contents,
      sessions: contents.sessions.toSorted((a, b) => compareText(a.date, b.date)), // a stable sort
      readAt: now().toISOString(),
      madeUp,
    };
    return c.json(answer);
  });

  api.all('*', (c) => c.json(errorBody('not-found', 'There is nothing at this address.'), 404));

  return api;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
