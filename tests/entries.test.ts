// Adding and editing Sessions and Transfers through the API, over the real server and a
// fake sheet: what reaches the sheet, what is refused, and how writes take turns.
import { describe, expect, it } from 'vitest';
import type { EntryFault, ErrorBody, ResultsAnswer } from '../src/server/answers.ts';
import type { AddOutcome, EditOutcome, Session, Transfer } from '../src/sheet/index.ts';
import { startTestServer, type TestServer } from './harness.ts';

/** The server's clock: noon on 26 December 2026, wherever the test runs. */
const now = () => new Date(2026, 11, 26, 12);

const lost: Session = { date: '2026-12-20', hours: 4.5, resultCents: -15000 };
const moneyIn: Transfer = { date: '2026-12-20', amountCents: 50000 };

/** Sends a write, and gives its status and JSON. */
async function send<T>(server: TestServer, method: string, path: string, body: unknown) {
  const res = await server.request(method, `/api${path}`, { body });
  return { status: res.status, body: (await res.json()) as T };
}
const addSession = (server: TestServer, body: unknown) =>
  send<AddOutcome<Session>>(server, 'POST', '/sessions', body);
const addTransfer = (server: TestServer, body: unknown) =>
  send<AddOutcome<Transfer>>(server, 'POST', '/transfers', body);
const editSession = (server: TestServer, row: number, body: unknown) =>
  send<EditOutcome<Session>>(server, 'PUT', `/sessions/${row}`, body);
const editTransfer = (server: TestServer, row: number, body: unknown) =>
  send<EditOutcome<Transfer>>(server, 'PUT', `/transfers/${row}`, body);

describe('Adding', () => {
  it('writes a Session with part hours, and only its Result', async () => {
    const server = await startTestServer({}, { now });

    // Whatever else is sent, such as how the Result was worked out, goes nowhere.
    const res = await addSession(server, { ...lost, buyInCents: 60000, cashOutCents: 45000 });

    expect(res).toEqual({ status: 200, body: { kind: 'added', added: { row: 2, ...lost } } });
    expect(server.sheet.rows('sessions')).toEqual([['2026-12-20', 4.5, -150]]);
  });

  it('writes a Transfer in and one out', async () => {
    const server = await startTestServer({}, { now });

    await addTransfer(server, moneyIn);
    const out = await addTransfer(server, { date: '2026-12-21', amountCents: -30050 });

    expect(out.body).toEqual({ kind: 'added', added: { row: 3, date: '2026-12-21', amountCents: -30050 } });
    expect(server.sheet.rows('transfers')).toEqual([
      ['2026-12-20', 500],
      ['2026-12-21', -300.5],
    ]);
  });

  it('puts a late Session at the end of the sheet, and in its place by date in the results', async () => {
    const server = await startTestServer(
      { sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]] },
      { now },
    );

    await addSession(server, { date: '2026-02-10', hours: 3, resultCents: 5000 });

    expect(server.sheet.rows('sessions')[2]).toEqual(['2026-02-10', 3, 50]);
    const { sessions } = await server.getJson<ResultsAnswer>('/api/results');
    expect(sessions.map(({ row, date }) => [row, date])).toEqual([
      [2, '2026-01-10'],
      [4, '2026-02-10'],
      [3, '2026-03-10'],
    ]);
  });

  it('allows a Result of $0', async () => {
    const server = await startTestServer({}, { now });
    expect((await addSession(server, { ...lost, resultCents: 0 })).status).toBe(200);
    expect(server.sheet.rows('sessions')).toEqual([['2026-12-20', 4.5, 0]]);
  });
});

/** What makes an entry impossible, and the field and words that say so. */
const badDates: [string, unknown, string][] = [
  ['a missing date', undefined, 'Enter a real date.'],
  ['an empty date', '', 'Enter a real date.'],
  ['a date that does not exist', '2026-02-29', 'That date doesn’t exist.'],
  ['a date with a time', '2026-02-20T10:00', 'That date doesn’t exist.'],
  ['a date that is a number', 46000, 'That date doesn’t exist.'],
  ['a year typed with two digits', '0026-12-20', 'The date is before 1900.'],
  ['a date two days after the server’s', '2026-12-28', 'The date is in the future.'],
];
const badSessions: [string, object, EntryFault][] = [
  ...badDates.map(([name, date, message]): [string, object, EntryFault] => [name, { date }, { field: 'date', message }]),
  ['missing hours', { hours: undefined }, { field: 'hours', message: 'Enter the hours.' }],
  ['hours that are text', { hours: '4' }, { field: 'hours', message: 'The hours must be a number.' }],
  ['zero hours', { hours: 0 }, { field: 'hours', message: 'The hours must be more than zero.' }],
  ['hours below zero', { hours: -4 }, { field: 'hours', message: 'The hours must be more than zero.' }],
  ['a missing Result', { resultCents: null }, { field: 'Result', message: 'Enter the Result.' }],
  ['a Result that is text', { resultCents: '100' }, { field: 'Result', message: 'The Result must be a number.' }],
  ['a Result with fractions of a cent', { resultCents: 1000.5 }, { field: 'Result', message: 'The Result can’t have fractions of a cent.' }],
];
const badTransfers: [string, object, EntryFault][] = [
  ...badDates.map(([name, date, message]): [string, object, EntryFault] => [name, { date }, { field: 'date', message }]),
  ['a missing amount', { amountCents: undefined }, { field: 'amount', message: 'Enter the amount.' }],
  ['an amount with fractions of a cent', { amountCents: 0.5 }, { field: 'amount', message: 'The amount can’t have fractions of a cent.' }],
  ['an amount of $0', { amountCents: 0 }, { field: 'amount', message: 'The amount can’t be zero.' }],
];

describe('Refusing what cannot be, by adding and by editing alike', () => {
  const refusal = (fault: EntryFault) => ({
    status: 400,
    body: { kind: 'invalid-entry', error: fault.message, faults: [fault], madeUp: true },
  });

  it.each(badSessions)('a Session with %s', async (_, change, fault) => {
    const server = await startTestServer({ sessions: [['2026-01-10', 4, 200]] }, { now });
    const expected = { date: '2026-01-10', hours: 4, resultCents: 20000 };

    expect(await addSession(server, { ...lost, ...change })).toEqual(refusal(fault));
    expect(await editSession(server, 2, { expected, to: { ...lost, ...change } })).toEqual(refusal(fault));
    expect(server.sheet.writes).toBe(0);
  });

  it.each(badTransfers)('a Transfer with %s', async (_, change, fault) => {
    const server = await startTestServer({ transfers: [['2026-01-10', 200]] }, { now });
    const expected = { date: '2026-01-10', amountCents: 20000 };

    expect(await addTransfer(server, { ...moneyIn, ...change })).toEqual(refusal(fault));
    expect(await editTransfer(server, 2, { expected, to: { ...moneyIn, ...change } })).toEqual(refusal(fault));
    expect(server.sheet.writes).toBe(0);
  });

  it('names every field that is wrong', async () => {
    const server = await startTestServer({}, { now });
    const res = await send<ErrorBody>(server, 'POST', '/sessions', {});
    expect(res.body.faults?.map(({ field }) => field)).toEqual(['date', 'hours', 'Result']);
  });

  it('but allows a date one day after the server’s own, where the phone may already be', async () => {
    const server = await startTestServer({}, { now: () => new Date(2026, 11, 31, 23, 59) });
    expect((await addSession(server, { ...lost, date: '2027-01-01' })).status).toBe(200);
    expect((await addTransfer(server, { ...moneyIn, date: '2027-01-01' })).status).toBe(200);
    expect((await addSession(server, { ...lost, date: '2027-01-02' })).status).toBe(400);
  });

  it('a request that is not an entry at all', async () => {
    const server = await startTestServer({ sessions: [['2026-01-10', 4, 200]] }, { now });
    for (const body of [undefined, null, 'text', [], 7]) {
      const res = await send<ErrorBody>(server, 'POST', '/sessions', body);
      expect([res.status, res.body.kind], JSON.stringify(body)).toEqual([400, 'bad-request']);
    }
    for (const body of [null, { to: lost }, { expected: lost }]) {
      const res = await send<ErrorBody>(server, 'PUT', '/sessions/2', body);
      expect([res.status, res.body.kind], JSON.stringify(body)).toEqual([400, 'bad-request']);
    }
    expect(server.sheet.writes).toBe(0);
  });
});

describe('Adding what the sheet already holds', () => {
  it('writes no Session and gives the match; saving anyway writes one row', async () => {
    const server = await startTestServer({ sessions: [['2026-12-20', 4.5, -150]] }, { now });

    expect((await addSession(server, lost)).body).toEqual({ kind: 'matching', matches: [{ row: 2, ...lost }] });
    expect(server.sheet.writes).toBe(0);

    expect((await addSession(server, { ...lost, addAnyway: true })).body.kind).toBe('added');
    expect(server.sheet.rows('sessions')).toEqual([
      ['2026-12-20', 4.5, -150],
      ['2026-12-20', 4.5, -150],
    ]);
  });

  it('writes no Transfer and gives the match; saving anyway writes one row', async () => {
    const server = await startTestServer({ transfers: [['2026-12-20', 500]] }, { now });

    expect((await addTransfer(server, moneyIn)).body).toEqual({ kind: 'matching', matches: [{ row: 2, ...moneyIn }] });
    expect(server.sheet.writes).toBe(0);

    expect((await addTransfer(server, { ...moneyIn, addAnyway: true })).body.kind).toBe('added');
    expect(server.sheet.rows('transfers')).toHaveLength(2);
  });

  it('asks about the same date with other values never', async () => {
    const server = await startTestServer({ sessions: [['2026-12-20', 4.5, 150]] }, { now });
    expect((await addSession(server, lost)).body.kind).toBe('added');
  });
});

describe('Editing', () => {
  const session: Session = { date: '2026-01-10', hours: 4, resultCents: 20000 };
  const transfer: Transfer = { date: '2026-01-01', amountCents: 100000 };
  const start = () =>
    startTestServer({ sessions: [['2026-01-10', 4, 200]], transfers: [['2026-01-01', 1000]] }, { now });

  it('changes a Session’s date, hours and Result', async () => {
    const server = await start();
    const res = await editSession(server, 2, { expected: session, to: lost });
    expect(res).toEqual({ status: 200, body: { kind: 'edited', edited: { row: 2, ...lost } } });
    expect(server.sheet.rows('sessions')).toEqual([['2026-12-20', 4.5, -150]]);
  });

  it('changes a Transfer’s date and amount', async () => {
    const server = await start();
    const to = { date: '2026-01-02', amountCents: -5000 };
    const res = await editTransfer(server, 2, { expected: transfer, to });
    expect(res).toEqual({ status: 200, body: { kind: 'edited', edited: { row: 2, ...to } } });
    expect(server.sheet.rows('transfers')).toEqual([['2026-01-02', -50]]);
  });

  it('writes nothing when nothing was changed', async () => {
    const server = await start();
    expect((await editSession(server, 2, { expected: session, to: session })).body.kind).toBe('edited');
    expect((await editTransfer(server, 2, { expected: transfer, to: transfer })).body.kind).toBe('edited');
    expect(server.sheet.writes).toBe(0);
  });

  it('writes nothing over a row that changed since it was loaded, and gives its fresh values', async () => {
    const server = await start();
    server.sheet.changeRow('sessions', 2, ['2026-01-11', 5, 90]);
    server.sheet.changeRow('transfers', 2, ['2026-01-01', 1200]);
    const freshSession = { row: 2, date: '2026-01-11', hours: 5, resultCents: 9000 };

    for (const to of [lost, session]) { // an unchanged edit is checked too
      const res = await editSession(server, 2, { expected: session, to });
      expect(res).toEqual({ status: 200, body: { kind: 'changed', now: freshSession } });
    }
    expect((await editTransfer(server, 2, { expected: transfer, to: moneyIn })).body).toEqual({
      kind: 'changed',
      now: { row: 2, date: '2026-01-01', amountCents: 120000 },
    });
    expect(server.sheet.writes).toBe(0);
  });

  it('gives no fresh values for a row that holds no whole Session any more, or never did', async () => {
    const server = await start();
    server.sheet.changeRow('sessions', 2, [null, null, null]);
    for (const row of [2, 99]) {
      expect((await editSession(server, row, { expected: session, to: lost })).body).toEqual({ kind: 'changed', now: null });
    }
  });

  it('counts as saved when the row already holds the edit', async () => {
    const server = await start();
    server.sheet.changeRow('sessions', 2, ['2026-12-20', 4.5, -150]);
    const res = await editSession(server, 2, { expected: session, to: lost });
    expect(res.body).toEqual({ kind: 'edited', edited: { row: 2, ...lost } });
    expect(server.sheet.writes).toBe(0);
  });
});

describe('Writes that arrive together', () => {
  /** Whether `answer` has come after everything the server can do for now has been done. */
  const answered = async (server: TestServer, answer: Promise<unknown>) => {
    let come = false;
    void answer.then(() => (come = true));
    await server.getJson('/api/results');
    await new Promise((resolve) => setTimeout(resolve, 50));
    return come;
  };

  it('take turns: of two identical adds one is written, and the second is asked about', async () => {
    const server = await startTestServer({}, { now });
    const held = server.sheet.holdNext('write');

    const first = addSession(server, lost);
    await held.reached;
    const second = addSession(server, lost);
    expect(await answered(server, second)).toBe(false);
    held.release();

    expect((await first).body.kind).toBe('added');
    expect((await second).body).toEqual({ kind: 'matching', matches: [{ row: 2, ...lost }] });
    expect(server.sheet.rows('sessions')).toHaveLength(1);
  });

  it('take turns across kinds, and an edit checks its row only when its turn comes', async () => {
    const server = await startTestServer({ sessions: [['2026-01-10', 4, 200]] }, { now });
    const held = server.sheet.holdNext('write');

    const add = addTransfer(server, moneyIn);
    await held.reached;
    const edit = editSession(server, 2, { expected: { date: '2026-01-10', hours: 4, resultCents: 20000 }, to: lost });
    expect(await answered(server, edit)).toBe(false);
    server.sheet.changeRow('sessions', 2, ['2026-01-10', 4, 250]);
    held.release();

    expect((await add).body.kind).toBe('added');
    expect((await edit).body).toEqual({
      kind: 'changed',
      now: { row: 2, date: '2026-01-10', hours: 4, resultCents: 25000 },
    });
    expect(server.sheet.rows('sessions')).toEqual([['2026-01-10', 4, 250]]);
  });

  it('go on after one that failed', async () => {
    const server = await startTestServer({}, { now });
    const held = server.sheet.holdNext('write');
    server.sheet.failNext('did-not-happen', 'write');

    const first = addSession(server, lost);
    await held.reached;
    const second = addSession(server, lost);
    held.release();

    expect((await first).status).toBe(500);
    expect((await second).body.kind).toBe('added');
    expect(server.sheet.rows('sessions')).toHaveLength(1);
  });
});

describe('A request the browser sends again by itself, because the connection died before an answer', () => {
  const session: Session = { date: '2026-01-10', hours: 4, resultCents: 20000 };
  const start = () => startTestServer({ sessions: [['2026-01-10', 4, 200]], transfers: [['2026-12-20', 500]] }, { now });
  const sendId = 'made-up-send-1';

  it.each([
    ['a plain add', 'POST', '/sessions', lost, 'added'],
    ['"Save anyway"', 'POST', '/transfers', { ...moneyIn, addAnyway: true }, 'added'],
    ['an edit', 'PUT', '/sessions/2', { expected: session, to: lost }, 'edited'],
  ])('is written once and gets the first one’s answer, before and after that came: %s', async (_, method, path, body, kind) => {
    const server = await start();
    const held = server.sheet.holdNext('write');
    const sendIt = () => send<{ kind: string }>(server, method, path, { ...body, sendId });

    const first = sendIt();
    await held.reached;
    const whileRunning = sendIt();
    await server.getJson('/api/results'); // by now the server has it too
    held.release();

    expect((await first).body.kind).toBe(kind);
    expect(await whileRunning).toEqual(await first);
    expect(await sendIt()).toEqual(await first);
    expect(server.sheet.writes).toBe(1);
  });

  it('gets the same answer while the first still waits for its turn', async () => {
    const server = await start();
    const held = server.sheet.holdNext('write');
    const before = addSession(server, session);
    const other = addTransfer(server, { ...moneyIn, amountCents: 1 });
    await held.reached;

    const waiting = [1, 2].map(() => addSession(server, { ...lost, addAnyway: true, sendId }));
    await server.getJson('/api/results');
    held.release();

    const [first, second] = await Promise.all(waiting);
    await Promise.all([before, other]);
    expect(first!.body.kind).toBe('added');
    expect(second).toEqual(first);
    expect(server.sheet.rows('sessions').filter(([date]) => date === lost.date)).toHaveLength(1);
  });

  it('gets the same failure, and writes nothing, whatever the sheet would say now', async () => {
    for (const [how, kind] of [['did-not-happen', 'sheet-failed'], ['unknown-and-not-written', 'outcome-unknown']] as const) {
      const server = await start();
      server.sheet.failNext(how, 'write');
      const first = await addSession(server, { ...lost, sendId });
      expect(first).toMatchObject({ status: 500, body: { kind } });
      expect(await addSession(server, { ...lost, sendId })).toEqual(first);
      expect(server.sheet.writes).toBe(0);
    }
  });

  it('is not what the player’s own second try is: that has an ID of its own, and is checked', async () => {
    const server = await start();
    expect((await addSession(server, { ...lost, sendId })).body.kind).toBe('added');
    expect((await addSession(server, { ...lost, sendId: 'made-up-send-2' })).body.kind).toBe('matching');
    expect((await addSession(server, { ...lost, addAnyway: true, sendId: 'made-up-send-3' })).body.kind).toBe('added');
    expect(server.sheet.writes).toBe(2);
  });

  it('never gives one entry another’s answer, even under one ID', async () => {
    const server = await start();
    await addSession(server, { ...lost, sendId });
    const other = { ...lost, hours: 5 };
    expect((await addSession(server, { ...other, sendId })).body).toMatchObject({ kind: 'added', added: other });
    expect((await addTransfer(server, { ...moneyIn, amountCents: 700, sendId })).body.kind).toBe('added');
    expect(server.sheet.writes).toBe(3);
  });
});

describe('When the sheet fails a write', () => {
  const session: Session = { date: '2026-01-10', hours: 4, resultCents: 20000 };
  const start = () => startTestServer({ sessions: [['2026-01-10', 4, 200]] }, { now });

  it('the answer says an add was not saved, and trying again writes it', async () => {
    const server = await start();
    server.sheet.failNext('did-not-happen', 'write');
    const failed = await addSession(server, lost);
    expect(failed).toMatchObject({ status: 500, body: { kind: 'sheet-failed' } });
    expect((await addSession(server, lost)).body.kind).toBe('added');
    expect(server.sheet.rows('sessions')).toHaveLength(2);
  });

  it('the answer says an add may have been saved, and trying again finds the match if it was', async () => {
    for (const [how, retry] of [['unknown-and-written', 'matching'], ['unknown-and-not-written', 'added']] as const) {
      const server = await start();
      server.sheet.failNext(how);
      const failed = await addSession(server, lost);
      expect(failed).toMatchObject({ status: 500, body: { kind: 'outcome-unknown' } });
      expect((await addSession(server, lost)).body.kind).toBe(retry);
      expect(server.sheet.rows('sessions')).toHaveLength(2);
    }
  });

  it('the answer says the same of an edit, and trying again never writes it twice', async () => {
    for (const [how, kind, writes] of [
      ['did-not-happen', 'sheet-failed', 1],
      ['unknown-and-written', 'outcome-unknown', 1],
      ['unknown-and-not-written', 'outcome-unknown', 1],
    ] as const) {
      const server = await start();
      server.sheet.failNext(how, 'write');
      expect(await editSession(server, 2, { expected: session, to: lost })).toMatchObject({ status: 500, body: { kind } });
      expect((await editSession(server, 2, { expected: session, to: lost })).body.kind).toBe('edited');
      expect(server.sheet.rows('sessions')).toEqual([['2026-12-20', 4.5, -150]]);
      expect(server.sheet.writes).toBe(writes);
    }
  });
});

it('The API has no way to delete', async () => {
  const server = await startTestServer({ sessions: [['2026-01-10', 4, 200]], transfers: [['2026-01-01', 1000]] }, { now });
  for (const path of ['/sessions', '/sessions/2', '/transfers', '/transfers/2', '/results']) {
    expect((await server.request('DELETE', `/api${path}`)).status, path).toBe(404);
  }
  expect(server.sheet.rows('sessions')).toHaveLength(1);
  expect(server.sheet.rows('transfers')).toHaveLength(1);
});

describe('Entries for the other sheet', () => {
  const seed = { sessions: [['2026-01-10', 4, 200]], transfers: [['2026-01-10', 200]] } as const;
  const was = { date: '2026-01-10', hours: 4, resultCents: 20000 };
  const wasMoved = { date: '2026-01-10', amountCents: 20000 };

  /** Every way to write, each saying (or not) which kind of sheet it is for. */
  const all = (server: TestServer, says: object) =>
    Promise.all([
      addSession(server, { ...lost, ...says }),
      addSession(server, { ...lost, ...says, addAnyway: true }),
      addTransfer(server, { ...moneyIn, ...says }),
      editSession(server, 2, { expected: was, to: lost, ...says }),
      editTransfer(server, 2, { expected: wasMoved, to: moneyIn, ...says }),
    ]);

  it.each([
    ['made-up entries, by the player’s own sheet', false, { madeUp: true }],
    ['entries that don’t say, by the player’s own sheet', false, {}],
    ['entries that say something else, by the player’s own sheet', false, { madeUp: 'false' }],
    ['the player’s own entries, by made-up data', true, { madeUp: false }],
  ])('are refused with nothing written: %s', async (_, madeUp, says) => {
    const server = await startTestServer(seed, { now, madeUp });
    for (const res of await all(server, says)) {
      expect(res).toMatchObject({ status: 409, body: { kind: 'other-sheet', madeUp } });
      expect((res.body as unknown as ErrorBody).error).toContain('Nothing was written');
    }
    expect(server.sheet.writes).toBe(0);
  });

  it.each([
    ['made-up entries, by made-up data', true, { madeUp: true }],
    ['entries that don’t say, by made-up data', true, {}],
    ['the player’s own entries, by their own sheet', false, { madeUp: false }],
  ])('are not those of the same kind: %s', async (_, madeUp, says) => {
    const server = await startTestServer(seed, { now, madeUp });
    expect((await all(server, says)).map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
  });
});
