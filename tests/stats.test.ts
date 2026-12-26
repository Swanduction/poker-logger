// GET /api/results?from=&to=: the figures for a Period, over the real server and a fake
// sheet. The expected figures are the worked example of issue #7, calculated with the
// sheet's own formulas.
import { describe, expect, it } from 'vitest';
import type { ErrorBody, ResultsAnswer } from '../src/server/answers.ts';
import type { FakeSeed } from '../src/sheet/fake.ts';
import { startTestServer } from './harness.ts';

const EXAMPLE: FakeSeed = {
  sessions: [
    ['2026-02-14', 8, -410],
    ['2025-01-03', 4, 200],
    ['2025-01-03', 3, -150],
    ['2025-02-10', 6.5, 325],
    ['2025-03-01', 5, 0],
  ],
  transfers: [
    ['2025-01-01', 1000],
    ['2025-06-01', -300],
  ],
  smoothingRate: 0.00277,
};

const ALL_TIME = '';
const YEAR_2025 = '?from=2025-01-01&to=2025-12-31';
const YEAR_2026 = '?from=2026-01-01&to=2026-12-31';

/** The `stats` part of the answer for one Period. */
async function statsOf(seed: FakeSeed, query: string) {
  const server = await startTestServer(seed);
  return (await server.getJson<ResultsAnswer>(`/api/results${query}`)).stats;
}

describe('The figures of a Period', () => {
  it.each([
    {
      period: 'all time',
      query: ALL_TIME,
      figures: { profitCents: -3500, hours: 26.5, hourlyRateCents: -132, bbPerHour: -0.5 },
      winning: { winningSessions: 2, sessionCount: 5, winningPercentage: 40 },
    },
    {
      period: '2025',
      query: YEAR_2025,
      figures: { profitCents: 37500, hours: 18.5, hourlyRateCents: 2027, bbPerHour: 6.7 },
      winning: { winningSessions: 2, sessionCount: 4, winningPercentage: 50 },
    },
    {
      period: '2026',
      query: YEAR_2026,
      figures: { profitCents: -41000, hours: 8, hourlyRateCents: -5125, bbPerHour: -17.1 },
      winning: { winningSessions: 0, sessionCount: 1, winningPercentage: 0 },
    },
  ])('are the worked example’s for $period, with the all-time Bankroll', async ({ query, figures, winning }) => {
    const stats = await statsOf(EXAMPLE, query);
    expect(stats).toMatchObject({ ...figures, ...winning, bankrollCents: 66500 });
  });

  it('count the Sessions on both of its ends, and take either end alone', async () => {
    expect((await statsOf(EXAMPLE, '?from=2025-02-10&to=2025-03-01')).sessionCount).toBe(2);
    expect((await statsOf(EXAMPLE, '?from=2025-02-10')).sessionCount).toBe(3);
    expect((await statsOf(EXAMPLE, '?to=2025-02-10')).sessionCount).toBe(3);
  });

  it('leave the lists of Sessions and Transfers whole', async () => {
    const server = await startTestServer(EXAMPLE);
    const answer = await server.getJson<ResultsAnswer>(`/api/results${YEAR_2026}`);
    expect(answer.sessions).toHaveLength(5);
    expect(answer.transfers).toHaveLength(2);
  });

  it('add part hours without rounding errors', async () => {
    // $0.90 an hour is exactly 0.3 BB, though 0.1 + 0.2 isn't exactly 0.3 in a computer.
    const stats = await statsOf({ sessions: [['2025-01-03', 0.1, 0.09], ['2025-01-04', 0.2, 0.18]] }, ALL_TIME);
    expect(stats).toMatchObject({ hours: 0.3, hourlyRateCents: 90, bbPerHour: 0.3 });
  });
});

describe('The points of the graphs', () => {
  it('run Profit up from the start of the Period, in date order', async () => {
    const all = await statsOf(EXAMPLE, ALL_TIME);
    expect(all.points.map((p) => [p.row, p.date, p.runningProfitCents])).toEqual([
      [3, '2025-01-03', 20000],
      [4, '2025-01-03', 5000],
      [5, '2025-02-10', 37500],
      [6, '2025-03-01', 37500],
      [2, '2026-02-14', -3500],
    ]);
    const later = await statsOf(EXAMPLE, '?from=2025-02-01&to=2025-12-31');
    expect(later.points.map((p) => p.runningProfitCents)).toEqual([32500, 32500]);
  });

  it('calculate the EWMA from the full history, whatever the Period', async () => {
    const ewma = async (query: string) => (await statsOf(EXAMPLE, query)).points.map((p) => p.ewmaCents);
    expect(await ewma(ALL_TIME)).toEqual([5000, 4917, 4919, 4851, 4635]);
    expect(await ewma(YEAR_2025)).toEqual([5000, 4917, 4919, 4851]);
    expect(await ewma(YEAR_2026)).toEqual([4635]);
  });
});

describe('The last-1,000-hours rate', () => {
  const sessions = [
    ['2025-01-01', 200, 1000],
    ['2025-02-01', 200, -400],
    ['2025-03-01', 200, 600],
    ['2025-04-01', 200, 0],
    ['2025-05-01', 200, 800],
    ['2025-06-01', 200, 200],
  ] as const;

  it('covers the Sessions after the one that ends 1,000 hours back, whatever the Period', async () => {
    expect((await statsOf({ sessions }, ALL_TIME)).lastThousandHoursRateCents).toBe(120);
    expect((await statsOf({ sessions }, '?from=2025-06-01')).lastThousandHoursRateCents).toBe(120);
  });

  it('counts the whole of a Session that straddles the line', async () => {
    const straddling = [['2025-01-01', 600, 600], ['2025-02-01', 600, 1200]] as const;
    expect((await statsOf({ sessions: straddling }, ALL_TIME)).lastThousandHoursRateCents).toBe(150);
  });

  it('is absent at exactly 1,000 hours', async () => {
    expect((await statsOf({ sessions: sessions.slice(1) }, ALL_TIME)).lastThousandHoursRateCents).toBeNull();
  });
});

describe('The monthly table', () => {
  it('has a row for each month with Sessions, newest first', async () => {
    expect((await statsOf(EXAMPLE, ALL_TIME)).months).toEqual([
      { month: '2026-02', profitCents: -41000, hours: 8, hourlyRateCents: -5125 },
      { month: '2025-03', profitCents: 0, hours: 5, hourlyRateCents: 0 },
      { month: '2025-02', profitCents: 32500, hours: 6.5, hourlyRateCents: 5000 },
      { month: '2025-01', profitCents: 5000, hours: 7, hourlyRateCents: 714 },
    ]);
  });

  it('holds only the months of the Period', async () => {
    const { months } = await statsOf(EXAMPLE, '?from=2025-02-01&to=2025-12-31');
    expect(months.map((m) => m.month)).toEqual(['2025-03', '2025-02']);
  });
});

describe('With no Sessions', () => {
  const nothing = {
    sessionCount: 0,
    hourlyRateCents: null,
    bbPerHour: null,
    winningPercentage: null,
    points: [],
    months: [],
  };

  it('a Period has a Bankroll and no rate, percentage or points', async () => {
    expect(await statsOf(EXAMPLE, '?from=2024-01-01&to=2024-12-31')).toMatchObject({ ...nothing, bankrollCents: 66500 });
  });

  it('a whole sheet does too', async () => {
    const stats = await statsOf({ transfers: [['2025-01-01', 1000]] }, ALL_TIME);
    expect(stats).toMatchObject({ ...nothing, bankrollCents: 100000, lastThousandHoursRateCents: null });
  });
});

describe('A Period that makes no sense', () => {
  it.each([
    ['its end before its start', '?from=2025-03-01&to=2025-02-28'],
    ['a date the calendar lacks', '?from=2025-02-29'],
    ['a malformed start', '?from=01/03/2025'],
    ['a malformed end', '?to=2025-3-1'],
    ['an empty date', '?from=&to=2025-02-28'],
  ])('is answered 400: %s', async (_, query) => {
    const server = await startTestServer(EXAMPLE);
    const res = await server.request('GET', `/api/results${query}`);
    expect(res.status).toBe(400);
    expect((await res.json()) as ErrorBody).toMatchObject({ kind: 'bad-request', madeUp: true });
  });

  it('takes a single day', async () => {
    expect((await statsOf(EXAMPLE, '?from=2025-01-03&to=2025-01-03')).sessionCount).toBe(2);
  });
});
