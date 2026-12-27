// src/server/main.ts as a process: its settings, what it refuses to start with, and how
// it stops.
import { describe, expect, it } from 'vitest';
import type { ResultsAnswer } from '../src/server/answers.ts';
import { startServer } from '../src/server/server.ts';
import { createFakeSheet } from '../src/sheet/fake.ts';
import { startTestServer } from './harness.ts';
import { runMain } from './main-process.ts';

const LOGIN = 'player@example.com';
/** Settings the server starts with, on a free port. */
const settings = { POKER_LOGGER_PORT: '0', POKER_LOGGER_LOGIN: LOGIN };

/** Expects main.ts to exit 1, and gives what it printed. */
async function refusal(env: Record<string, string>): Promise<string> {
  const { code, output } = await runMain(env).exit;
  expect(code, output).toBe(1);
  return output;
}

describe('Starting', () => {
  it('serves made-up results to the configured login by default', async () => {
    const url = await runMain(settings).url;

    expect(new URL(url).hostname).toBe('127.0.0.1');
    expect((await fetch(`${url}/api/results`)).status).toBe(403);
    const res = await fetch(`${url}/api/results`, { headers: { 'tailscale-user-login': LOGIN } });
    const answer = (await res.json()) as ResultsAnswer;
    expect(answer.madeUp).toBe(true);
    expect(answer.sessions.length).toBeGreaterThan(0);
  });

  it('lets a browser on this PC in without the header when POKER_LOGGER_DEV_LOGIN=1', async () => {
    const url = await runMain({ POKER_LOGGER_PORT: '0', POKER_LOGGER_DEV_LOGIN: '1' }).url;
    expect((await fetch(`${url}/api/results`)).status).toBe(200);
  });
});

describe('With POKER_LOGGER_SHEET=google', () => {
  it('starts, uses that sheet and no other, and says what to fix when the key is missing', async () => {
    const google = { POKER_LOGGER_SHEET: 'google', POKER_LOGGER_SHEET_ID: 'made-up-id', POKER_LOGGER_GOOGLE_KEY_FILE: '/nowhere/key.json' };
    const url = await runMain({ ...settings, ...google }).url;

    const res = await fetch(`${url}/api/results`, { headers: { 'tailscale-user-login': LOGIN } });

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ madeUp: false, error: expect.stringContaining('POKER_LOGGER_GOOGLE_KEY_FILE') });
  });
});

describe('Refusing to start', () => {
  it('without POKER_LOGGER_LOGIN', async () => {
    expect(await refusal({ POKER_LOGGER_PORT: '0' })).toContain('POKER_LOGGER_LOGIN is not set');
    expect(await refusal({ POKER_LOGGER_PORT: '0', POKER_LOGGER_LOGIN: ' ' })).toContain(
      'POKER_LOGGER_LOGIN is not set',
    );
  });

  it('when POKER_LOGGER_DEV_LOGIN is combined with the Google sheet, so it can never open real data', async () => {
    const output = await refusal({
      ...settings,
      POKER_LOGGER_DEV_LOGIN: '1',
      POKER_LOGGER_SHEET: 'google',
    });
    expect(output).toContain('POKER_LOGGER_DEV_LOGIN');
    expect(output).toContain('POKER_LOGGER_SHEET=google');
  });

  it('when POKER_LOGGER_DEV_LOGIN holds anything but 1 or 0', async () => {
    expect(await refusal({ ...settings, POKER_LOGGER_DEV_LOGIN: 'yes' })).toContain('POKER_LOGGER_DEV_LOGIN');
  });

  it('when POKER_LOGGER_SHEET holds an unknown value', async () => {
    const output = await refusal({ ...settings, POKER_LOGGER_SHEET: 'excel' });
    expect(output).toContain('POKER_LOGGER_SHEET');
    expect(output).toContain('excel');
  });

  it('when POKER_LOGGER_SHEET is google without its two settings', async () => {
    const google = { ...settings, POKER_LOGGER_SHEET: 'google' };
    expect(await refusal({ ...google, POKER_LOGGER_GOOGLE_KEY_FILE: '/key.json' })).toContain('needs POKER_LOGGER_SHEET_ID');
    expect(await refusal({ ...google, POKER_LOGGER_SHEET_ID: 'made-up-id' })).toContain('needs POKER_LOGGER_GOOGLE_KEY_FILE');
  });

  it.each(['abc', '-1', '65536', '43.5'])('when POKER_LOGGER_PORT is %s, not a port', async (port) => {
    expect(await refusal({ ...settings, POKER_LOGGER_PORT: port })).toContain('POKER_LOGGER_PORT');
  });

  it('when another program has the port', async () => {
    const { port } = new URL((await startTestServer()).url);
    const output = await refusal({ ...settings, POKER_LOGGER_PORT: port });
    expect(output).toContain(`port ${port} is taken`);
  });
});

describe('Stopping', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('exits 0 on %s and stops answering', async (signal) => {
    const main = runMain(settings);
    const url = await main.url;
    expect((await fetch(url)).status).toBe(403); // leaves a kept-alive connection open

    main.kill(signal);

    expect((await main.exit).code).toBe(0);
    await expect(fetch(url)).rejects.toThrow();
  });

  it('drops a request the sheet never answers once the grace period is over', async () => {
    const sheet = createFakeSheet();
    const server = await startServer({ sheet, access: { devLogin: true }, closeGraceMs: 50 });
    const held = sheet.holdNext('read');
    const dropped = expect(fetch(`${server.url}/api/results`)).rejects.toThrow();
    await held.reached;

    await server.close();

    await dropped;
  });
});
