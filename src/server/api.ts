// The HTTP API under /api: joins the sheet to the page. It keeps no copy of the sheet;
// every request reads it afresh.
//
// Every error is an ErrorBody. A failing sheet answers 500, never 502, 503 or 504:
// those come only from Tailscale, and mean this PC's server can't be reached.
import { Hono } from 'hono';
import { SheetError, type ResultsSheet } from '../sheet/index.ts';
import { isCalendarDate } from '../sheet/rows.ts';
import { calculateStats, inDateOrder, type Period } from '../stats/index.ts';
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
    if (err instanceof BadRequest) return c.json(errorBody('bad-request', err.message), 400);
    if (err instanceof SheetError) {
      console.error(`poker-logger: ${c.req.method} ${c.req.path}: ${err.message}`);
      return c.json(errorBody('sheet-failed', err.message), 500);
    }
    console.error(err);
    return c.json(errorBody('server-failed', 'Something went wrong in the app’s server.'), 500);
  });

  api.get('/results', async (c) => {
    const period = readPeriod(c.req.query('from'), c.req.query('to'));
    const contents = await sheet.read();
    const sessions = inDateOrder(contents.sessions);
    const answer: ResultsAnswer = {
      ...contents,
      sessions,
      stats: calculateStats({ ...contents, sessions }, period),
      readAt: now().toISOString(),
      madeUp,
    };
    return c.json(answer);
  });

  api.all('*', (c) => c.json(errorBody('not-found', 'There is nothing at this address.'), 404));

  return api;
}

/** A request that makes no sense. `message` is for the player. */
class BadRequest extends Error {}

function readPeriod(from: string | undefined, to: string | undefined): Period {
  for (const date of [from, to]) {
    if (date !== undefined && !isCalendarDate(date)) {
      throw new BadRequest('A period needs real dates, written like 2026-01-31.');
    }
  }
  if (from !== undefined && to !== undefined && to < from) {
    throw new BadRequest('The period ends before it starts.');
  }
  return { from: from ?? null, to: to ?? null };
}
