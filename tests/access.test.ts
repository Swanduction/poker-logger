// Who gets in, and which writes are refused: every request passes these two checks
// before anything else sees it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startServer } from '../src/server/server.ts';
import { createFakeSheet } from '../src/sheet/fake.ts';
import { startTestServer, LOGIN, type TestServer } from './harness.ts';
import { connects } from './main-process.ts';
import { tempDir } from './temp-dir.ts';

/** A server with one Session, and a page and an asset that hold a marker. */
async function serverWithPage(): Promise<TestServer> {
  const pageDir = join(tempDir(), 'page');
  mkdirSync(pageDir);
  writeFileSync(join(pageDir, 'index.html'), '<p>the page</p>');
  writeFileSync(join(pageDir, 'main.js'), '// the page');
  return startTestServer({ sessions: [['2025-01-03', 4, 200]] }, { pageDir });
}

describe('The Tailscale login', () => {
  const paths = ['/api/results', '/', '/main.js', '/api/nothing-here', '/nothing-here'];

  it.each(paths)('refuses %s with 403 and no data when the login is missing or not the player’s', async (path) => {
    const server = await serverWithPage();

    for (const login of [null, 'someone@example.com', `${LOGIN}.evil`, LOGIN.toUpperCase(), '']) {
      const res = await server.request('GET', path, { headers: { 'tailscale-user-login': login } });

      expect(res.status, `login ${login}`).toBe(403);
      const body = await res.text();
      expect(body).not.toContain('2025-01-03');
      expect(body).not.toContain('the page');
    }
  });

  it.each(['/api/results', '/', '/main.js'])('lets the player’s own login in to %s', async (path) => {
    const server = await serverWithPage();
    expect((await server.request('GET', path)).status).toBe(200);
  });

  it.each(['not a host', '[', 'a/b'])('refuses one whose Host is "%s" with 403 too when the login is missing', async (host) => {
    const { port } = new URL((await serverWithPage()).url);
    const status = (headers: Record<string, string>) =>
      new Promise((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: '/', headers: { host, ...headers } }, (res) => resolve(res.resume().statusCode))
          .on('error', reject)
          .end();
      });
    expect(await status({})).toBe(403);
    expect(await status({ 'tailscale-user-login': 'someone@example.com' })).toBe(403);
    expect(await status({ 'tailscale-user-login': LOGIN })).toBe(400);
  });

  it('refuses a write without the login, even from the app’s own page', async () => {
    const server = await serverWithPage();
    const res = await server.request('POST', '/api/nothing-here', {
      headers: { 'tailscale-user-login': null },
    });
    expect(res.status).toBe(403);
  });
});

describe('The development login', () => {
  const start = async (login?: string) => {
    const server = await startServer({
      sheet: createFakeSheet(),
      access: { login, devLogin: true },
      closeGraceMs: 0,
    });
    return server;
  };

  it('lets a request without a login in, but still not another account', async () => {
    const server = await start(LOGIN);
    try {
      const get = async (headers: Record<string, string>) =>
        (await fetch(`${server.url}/api/results`, { headers })).status;
      expect(await get({})).toBe(200);
      expect(await get({ 'tailscale-user-login': LOGIN })).toBe(200);
      expect(await get({ 'tailscale-user-login': 'someone@example.com' })).toBe(403);
    } finally {
      await server.close();
    }
  });
});

describe('A write', () => {
  // The path doesn't exist, so 404 means the request got past the check.
  const path = '/api/nothing-here';

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('by %s is refused from another site’s page, or from no page', async (method) => {
    const server = await startTestServer();
    const { port } = new URL(server.url);

    for (const origin of ['https://evil.example', `http://127.0.0.1:${Number(port) + 1}`, 'null', null]) {
      const res = await server.request(method, path, { headers: { origin } });
      expect(res.status, `Origin ${origin}`).toBe(403);
    }
    expect((await server.request(method, path)).status).toBe(404);
  });

  it('is let through from the Tailscale address, whose Origin and Host agree', async () => {
    const server = await startTestServer();
    const { port } = new URL(server.url);

    // fetch sets Host itself, so this goes through node:http.
    const status = (origin: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const headers = { host: 'pc.tail1234.ts.net', origin, 'tailscale-user-login': LOGIN };
        httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on('error', reject)
          .end();
      });

    expect(await status('https://pc.tail1234.ts.net')).toBe(404);
    expect(await status('https://other.tail1234.ts.net')).toBe(403);
  });

  it('is judged only when it is one: a read needs no Origin', async () => {
    const server = await startTestServer();
    for (const method of ['GET', 'HEAD']) {
      const res = await server.request(method, '/api/results', { headers: { origin: 'https://evil.example' } });
      expect(res.status).toBe(200);
    }
  });
});

describe('The server’s address', () => {
  it('is 127.0.0.1 only: this machine’s other addresses are refused', async () => {
    const server = await startTestServer();
    const { hostname, port } = new URL(server.url);
    const others = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter((a) => a.address !== '127.0.0.1' && !a.address.startsWith('fe80'))
      .map((a) => a.address);

    expect(hostname).toBe('127.0.0.1');
    expect(await connects('127.0.0.1', Number(port))).toBe(true);
    expect(others.length).toBeGreaterThan(0);
    for (const address of others) expect(await connects(address, Number(port)), address).toBe(false);
  });
});
