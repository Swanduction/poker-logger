// What the server does with the saves that come after one Google never answered, which may
// still land: over the API, the Google sheet and its stand-in, on a clock the test controls.
import { setTimeout as realTime } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../src/server/api.ts';
import type { ErrorBody } from '../src/server/answers.ts';
import { createGoogleSheet } from '../src/sheet/google.ts';
import { createStandIn, madeUpKeyFile, SHEET_ID, type StandIn, type StandInFailure } from './google-stand-in.ts';

const SECOND = 1000;
/** What the phone waits for an answer before it says that a save may have been saved. */
const PHONE_WAITS = 35 * SECOND;
/** Google's limit for one request is 180 seconds. The request may take a while to reach it. */
const SURELY_OVER = 200 * SECOND;

let standIn: StandIn;
let api: ReturnType<typeof createApi>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'], now: new Date(2026, 11, 26, 12) });
  standIn = createStandIn([['2025-01-03', 4, 200]], [['2025-01-01', 1000]]);
  api = createApi({ sheet: createGoogleSheet({ sheetId: SHEET_ID, keyFile: madeUpKeyFile(), fetch: standIn.fetch }), now: () => new Date() });
});
afterEach(() => vi.useRealTimers());

interface Answer {
  status: number;
  body: { kind: string; error?: string } & Partial<ErrorBody>;
}
/** An answer under way, and when it came, in milliseconds after its request. */
interface Asked {
  answer: Promise<Answer>;
  readonly took: number | null;
}

function ask(method: string, path: string, body?: object): Asked {
  const began = Date.now();
  let took: number | null = null;
  const answer = (async () => {
    const res = await api.request(path, { method, body: body && JSON.stringify({ ...body, madeUp: false }) });
    took = Date.now() - began;
    return { status: res.status, body: (await res.json()) as Answer['body'] };
  })();
  return { answer, get took() { return took; } };
}

/** Lets time pass, second by second, with room for what isn't on the clock (the key is read from the disk). */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= SECOND) {
    await realTime(1);
    await vi.advanceTimersByTimeAsync(Math.min(left, SECOND));
  }
  await realTime(1);
}

async function answered(asked: Asked): Promise<Answer> {
  for (let second = 0; second < 60 && asked.took === null; second++) await pass(SECOND);
  expect(asked.took, 'when it was answered').toBeLessThan(PHONE_WAITS);
  return asked.answer;
}

const call = async (method: string, path: string, body?: object) => answered(ask(method, path, body));
const sentTo = (kind: 'read' | 'write') => standIn.sent.filter((s) => s.call === kind).length;
const typed = (tab: number, row: number, columns: number) =>
  Array.from({ length: columns }, (_, i) => {
    const value = standIn.tabs[tab]!.cells[row - 1]?.[i]?.userEnteredValue;
    return value?.formulaValue ?? value?.numberValue ?? null;
  });

const session = { date: '2025-01-05', hours: 4.5, resultCents: -12345 };
const transfer = { date: '2025-01-05', amountCents: -30050 };

/** Each kind of write; what the sheet holds once it was done, and what its second try then says. */
const WRITES = [
  {
    name: 'an add of a Session', method: 'POST', path: '/sessions', body: session, again: 'matching', done: 'added',
    // Whole: the formulas come with the row, however late it lands.
    holds: () => typed(0, 3, 9),
    after: [45662, 4.5, -123.45, '=C3/B3', '=E2*$K$17+D3', '=F2+C3', '=SUM($B$2:B3)', '=SUM($C$2:C3)/G3', '=COUNT($C$2:C3)'],
    next: () => typed(0, 4, 3),
  },
  {
    name: 'an add of a Transfer', method: 'POST', path: '/transfers', body: transfer, again: 'matching', done: 'added',
    holds: () => typed(2, 3, 2), after: [45662, -300.5], next: () => typed(2, 4, 2),
  },
  {
    name: 'an edit of a Session', method: 'PUT', path: '/sessions/2', again: 'edited', done: 'edited',
    body: { expected: { date: '2025-01-03', hours: 4, resultCents: 20000 }, to: session },
    holds: () => typed(0, 2, 3), after: [45662, 4.5, -123.45], next: () => typed(0, 3, 3),
  },
  {
    name: 'an edit of a Transfer', method: 'PUT', path: '/transfers/2', again: 'edited', done: 'edited',
    body: { expected: { date: '2025-01-01', amountCents: 100000 }, to: transfer },
    holds: () => typed(2, 2, 2), after: [45662, -300.5], next: () => typed(2, 3, 2),
  },
] as const;

describe.each(WRITES)('After $name with no answer', ({ method, path, body, again, done, holds, after, next }) => {
  const save = () => call(method, path, body);
  /** The first save: its write fails as told, and the phone hears that nobody knows. */
  async function unanswered(how: StandInFailure): Promise<void> {
    standIn.failNext('write', how);
    expect(await save()).toMatchObject({ status: 500, body: { kind: 'outcome-unknown' } });
  }
  /** The second try is refused for certain, in time, and Google hears nothing of it. */
  async function refused(): Promise<void> {
    const before = standIn.sent.length;
    const { status, body: answer } = await save();
    expect(status).toBe(500);
    expect(answer.kind).toBe('sheet-failed');
    expect(answer.error).toMatch(/^An earlier save may still reach your sheet, so nothing was sent now\. Try again in (a minute|[2-4] minutes)\.$/);
    expect(standIn.sent).toHaveLength(before);
  }

  it.each<[string, StandInFailure]>([
    ['Google never answers', { lands: 60 * SECOND, answer: 'never' }],
    ['the connection is lost', { lands: 60 * SECOND, answer: 'lost' }],
    ['Google says 503', { lands: 60 * SECOND, answer: 503 }],
    ['it lands at the last moment', { lands: 180 * SECOND, answer: 'never' }],
  ])('and that lands late, a second try waits for it, and finds what it did: %s', async (_, how) => {
    await unanswered(how);
    await refused();
    await pass(SURELY_OVER);
    expect(holds()).toEqual(after);

    expect(await save()).toMatchObject({ status: 200, body: { kind: again } });

    expect(sentTo('write')).toBe(1);
    expect(holds()).toEqual(after);
    expect(next().every((value) => value === null)).toBe(true);
  });

  it('and that never lands, a second try is refused until it is sure, and then written', async () => {
    await unanswered('silent');
    await refused();
    await pass(120 * SECOND);
    await refused();
    await pass(SURELY_OVER);

    expect(await save()).toMatchObject({ status: 200, body: { kind: done } });

    expect(sentTo('write')).toBe(2);
    expect(holds()).toEqual(after);
  });

  it('and the PC\'s clock is set back meanwhile, the wait it names is still the real one', async () => {
    await unanswered('silent');
    vi.setSystemTime(Date.now() - 60 * 60 * SECOND);
    await refused();
    await pass(SURELY_OVER);
    expect(await save()).toMatchObject({ status: 200, body: { kind: done } });
  });

  it.each<[string, StandInFailure, string, number]>([
    ['yes', { slow: 22 * SECOND }, again, 1],
    ['no', { slow: 22 * SECOND, status: 400 }, done, 2],
  ])('and Google then says %s, a second try goes on at once', async (_, how, kind, writes) => {
    await unanswered(how);
    const second = ask(method, path, body);

    expect(await answered(second)).toMatchObject({ status: 200, body: { kind } });

    expect(second.took).toBeLessThanOrEqual(8 * SECOND);
    expect(sentTo('write')).toBe(writes);
    expect(holds()).toEqual(after);
  });

  it('the figures still load', async () => {
    await unanswered({ lands: 60 * SECOND, answer: 'never' });
    expect((await call('GET', '/results')).status).toBe(200);
    expect(sentTo('read')).toBe(2);
  });
});

it('An edit after an unanswered edit of the same row never ends with the older values', async () => {
  const was = { date: '2025-01-03', hours: 4, resultCents: 20000 };
  const edit = (hours: number) => call('PUT', '/sessions/2', { expected: was, to: { ...was, hours } });
  standIn.failNext('write', { lands: 100 * SECOND, answer: 'never' });
  expect((await edit(5)).body.kind).toBe('outcome-unknown');

  expect((await edit(9)).body.kind).toBe('sheet-failed');
  await pass(SURELY_OVER);

  expect((await edit(9)).body).toMatchObject({ kind: 'changed', now: { ...was, hours: 5 } });
  expect(typed(0, 2, 2)).toEqual([45660, 5]);
});

it('Every save is answered in time however many wait, and none is sent to Google late', async () => {
  standIn.failNext('write', 'silent');
  const first = ask('POST', '/sessions', session);
  const others = [1, 2, 3].map((hours) => ask('POST', '/sessions', { ...session, hours }));
  await pass(5 * SECOND);
  const later = ask('POST', '/transfers', transfer);

  expect((await answered(first)).body.kind).toBe('outcome-unknown');
  for (const each of [...others, later]) expect((await answered(each)).body.kind).toBe('sheet-failed');
  await pass(SURELY_OVER);

  expect(sentTo('write')).toBe(1);
  expect((await call('POST', '/transfers', transfer)).body.kind).toBe('added');
});

it('A save that waited its turn writes nothing when its reading then takes too long for the phone', async () => {
  standIn.failNext('write', { slow: 12 * SECOND });
  const first = ask('POST', '/sessions', session);
  await vi.waitFor(() => expect(sentTo('write')).toBe(1));
  standIn.failNext('read', { slow: 7 * SECOND });
  const second = ask('POST', '/transfers', transfer);

  expect((await answered(first)).body.kind).toBe('added');
  expect((await answered(second)).body).toMatchObject({ kind: 'sheet-failed', error: 'Google Sheets did not answer in time.' });
  await pass(60 * SECOND);

  expect(sentTo('write')).toBe(1);
});

describe('A request the browser repeats by itself', () => {
  const repeated = { ...session, addAnyway: true, sendId: 'made-up-send-1' };

  it('is refused with the first one, when that was held, and stays refused', async () => {
    standIn.failNext('write', 'silent');
    expect((await call('POST', '/transfers', transfer)).body.kind).toBe('outcome-unknown');
    const held = ask('POST', '/sessions', repeated);
    await pass(3 * SECOND);
    const repeat = ask('POST', '/sessions', repeated);

    const answer = await answered(held);
    expect(answer.body.kind).toBe('sheet-failed');
    expect(await answered(repeat)).toEqual(answer);
    await pass(SURELY_OVER);
    expect(await call('POST', '/sessions', repeated)).toEqual(answer);

    expect(sentTo('write')).toBe(1);
  });

  it('is known for ten minutes after the first was answered', async () => {
    expect((await call('POST', '/sessions', repeated)).body.kind).toBe('added');
    await pass(9 * 60 * SECOND);
    expect((await call('POST', '/sessions', repeated)).body.kind).toBe('added');
    expect(sentTo('write')).toBe(1);
    await pass(60 * SECOND);
    await call('POST', '/sessions', repeated);
    expect(sentTo('write')).toBe(2);
  });
});
