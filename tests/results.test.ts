// GET /api/results: what the sheet holds, over the real server and a fake sheet. Tests
// check the fields they are about, not the whole answer, which other tickets add to.
import { describe, expect, it } from 'vitest';
import type { ErrorBody, ResultsAnswer } from '../src/server/answers.ts';
import { startTestServer } from './harness.ts';

const results = '/api/results';

describe('GET /api/results', () => {
  it('gives Sessions in date order, and those on one date in sheet order', async () => {
    const server = await startTestServer({
      sessions: [
        ['2026-02-14', 8, -410],
        ['2025-01-03', 4, 200],
        ['2025-02-10', 6.5, 325],
        ['2025-01-03', 3, -150],
      ],
    });

    const { sessions } = await server.getJson<ResultsAnswer>(results);

    expect(sessions).toEqual([
      { row: 3, date: '2025-01-03', hours: 4, resultCents: 20000 },
      { row: 5, date: '2025-01-03', hours: 3, resultCents: -15000 },
      { row: 4, date: '2025-02-10', hours: 6.5, resultCents: 32500 },
      { row: 2, date: '2026-02-14', hours: 8, resultCents: -41000 },
    ]);
  });

  it('gives every Transfer and the unreadable rows', async () => {
    const server = await startTestServer({
      sessions: [['2025-01-03', null, 200]],
      transfers: [
        ['2025-01-01', 1000],
        ['2025-06-01', -300],
      ],
    });

    const answer = await server.getJson<ResultsAnswer>(results);

    expect(answer.transfers).toEqual([
      { row: 2, date: '2025-01-01', amountCents: 100000 },
      { row: 3, date: '2025-06-01', amountCents: -30000 },
    ]);
    expect(answer.unreadableRows).toEqual([
      { tab: 'Sessions + Summary', row: 2, reason: 'hours is missing' },
    ]);
  });

  it('works out the EWMA with the smoothing rate in the sheet', async () => {
    const seed = { sessions: [['2025-01-03', 4, 200], ['2025-01-04', 5, 100]] };
    const last = async (smoothingRate: number) => {
      const server = await startTestServer({ ...seed, smoothingRate });
      return (await server.getJson<ResultsAnswer>(results)).stats.points.at(-1)!.ewmaCents;
    };
    // (100a + 50(1 − a)) / (5a + (1 − a)), in dollars
    expect(await last(0.5)).toBe(2500);
    expect(await last(0.004)).toBe(4941);
  });

  it('says that the data is made up', async () => {
    const server = await startTestServer();

    const answer = await server.getJson<ResultsAnswer>(results);

    expect(answer.madeUp).toBe(true);
  });

  it('shows a row changed by hand on the next request', async () => {
    const server = await startTestServer({ sessions: [['2025-01-03', 4, 200]] });
    await server.getJson(results);

    server.sheet.changeRow('sessions', 2, ['2025-01-04', 5, -50]);

    const { sessions } = await server.getJson<ResultsAnswer>(results);
    expect(sessions).toEqual([{ row: 2, date: '2025-01-04', hours: 5, resultCents: -5000 }]);
  });

  it('answers 500 with the reason when the sheet cannot be read, and works again after', async () => {
    const server = await startTestServer();
    server.sheet.failNext('did-not-happen');

    const failed = await server.request('GET', results);

    expect(failed.status).toBe(500);
    expect((await failed.json()) as ErrorBody).toEqual({
      kind: 'sheet-failed',
      error: 'The sheet could not be reached.',
      madeUp: true,
    });
    expect((await server.request('GET', results)).status).toBe(200);
  });

  it('is never kept by a browser or proxy', async () => {
    const server = await startTestServer();
    expect((await server.request('GET', results)).headers.get('cache-control')).toBe('no-store');
  });
});
