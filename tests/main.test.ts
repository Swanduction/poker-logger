// src/server/main.ts as a process: its settings, what it refuses to start with, and how
// it stops.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { ResultsAnswer } from '../src/server/answers.ts';
import { startServer } from '../src/server/server.ts';
import { createFakeSheet } from '../src/sheet/fake.ts';
import { LOGIN, startTestServer } from './harness.ts';
import { connects, runMain } from './main-process.ts';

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

  it.each(['~/.config/poker-logger/live-key.json', 'live-key.json', './live-key.json'])(
    'when POKER_LOGGER_GOOGLE_KEY_FILE is %s, which no part of the app would find',
    async (keyFile) => {
      const google = { POKER_LOGGER_SHEET: 'google', POKER_LOGGER_SHEET_ID: 'made-up-id', POKER_LOGGER_GOOGLE_KEY_FILE: keyFile };
      const output = await refusal({ ...settings, ...google });
      expect(output).toContain("POKER_LOGGER_GOOGLE_KEY_FILE must be the key file's whole path, starting with /");
      expect(output).not.toContain('made-up-id');
    },
  );

  it.each(['abc', '-1', '65536', '43.5'])('when POKER_LOGGER_PORT is %s, not a port', async (port) => {
    expect(await refusal({ ...settings, POKER_LOGGER_PORT: port })).toContain('POKER_LOGGER_PORT');
  });

  // Ports from here up are open to anyone.
  const open = Number(readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8'));
  it.runIf(open > 81 && process.getuid!() !== 0)('when this account may not open the port', async () => {
    const output = await refusal({ ...settings, POKER_LOGGER_PORT: '81' });
    expect(output).toContain('may not open port 81. Set POKER_LOGGER_PORT');
  });

  it('when another program has the port', async () => {
    const { port } = new URL((await startTestServer()).url);
    const output = await refusal({ ...settings, POKER_LOGGER_PORT: port });
    expect(output).toContain(`port ${port} is taken`);
  });
});

describe('Stopping', () => {
  it('exits 0 though a second Ctrl+C comes while it waits for a request to finish', { timeout: 15_000 }, async () => {
    const main = runMain(settings);
    const { origin, host, hostname, port } = new URL(await main.url);
    const halfSent = createConnection(Number(port), hostname);
    // A connection dropped with bytes unread ends in a reset, not a plain close. Both are a drop.
    const dropped = new Promise<string>((resolve) => {
      halfSent.once('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message));
      halfSent.once('close', () => resolve('closed'));
    });
    const headers = [`Host: ${host}`, `Origin: ${origin}`, `Tailscale-User-Login: ${LOGIN}`, 'Content-Length: 2', 'Expect: 100-continue'];
    halfSent.write(`POST /api/sessions HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`); // and never its body
    // The server has the request by now. Stopped sooner, it may drop the connection as idle, with nothing to wait for.
    const answer = await Promise.race([once(halfSent, 'data').then(String), dropped]);
    expect(answer).toBe('HTTP/1.1 100 Continue\r\n\r\n');

    main.kill('SIGINT');
    await expect.poll(() => connects(hostname, Number(port))).toBe(false); // it is closing
    expect(halfSent.closed, 'the server still waits for the request').toBe(false);
    main.kill('SIGINT');

    expect((await main.exit).code).toBe(0);
    expect(await dropped).toMatch(/^(closed|ECONNRESET)$/);
  });

  it.each(['SIGINT', 'SIGTERM'] as const)('exits 0 on %s and stops answering', async (signal) => {
    const main = runMain(settings);
    const url = await main.url;
    expect((await fetch(url)).status).toBe(403); // leaves a kept-alive connection open

    main.kill(signal);

    expect((await main.exit).code).toBe(0);
    await expect(fetch(url)).rejects.toThrow();
  });

  it.each(['SIGINT', 'SIGTERM'] as const)('exits 0 on %s before it listens, once it could', async (signal) => {
    // Holds the server back for a second, and says so once main.ts has got as far as waiting for it.
    const slowToListen = `
      import { Server } from 'node:net';
      const { listen } = Server.prototype;
      Server.prototype.listen = function (...args) {
        setTimeout(() => console.log('about to listen'));
        setTimeout(() => { console.log('listens'); listen.apply(this, args); }, 1000);
        return this;
      };`;
    const main = runMain({ ...settings, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(slowToListen)}` });
    await main.printed('about to listen');

    main.kill(signal);

    const { code, output } = await main.exit;
    expect(code, output).toBe(0);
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
