// Starts the real server on 127.0.0.1 and a free port, over a fake sheet the test seeds
// and controls, and stops it when the test ends. Requests carry the allowed login, and
// writes this server's own Origin, unless a test says otherwise.
import { onTestFinished } from 'vitest';
import { startServer } from '../src/server/server.ts';
import { createFakeSheet, type FakeSeed, type FakeSheet } from '../src/sheet/fake.ts';
import type { ResultsSheet } from '../src/sheet/index.ts';
import { tempDir } from './temp-dir.ts';

/** The account the test server lets in. */
export const LOGIN = 'player@example.com';

export interface RequestOptions {
  /** Sent as JSON. */
  body?: unknown;
  /** Added to the default headers; null leaves a default one out. */
  headers?: Record<string, string | null>;
}

/** The real server on a free port, over any sheet. */
export interface ServedSheet {
  /** e.g. http://127.0.0.1:41234 */
  url: string;
  request(method: string, path: string, options?: RequestOptions): Promise<Response>;
  /** GETs `path` and returns its JSON, failing unless the answer is 200. */
  getJson<T>(path: string): Promise<T>;
}

export interface TestServer extends ServedSheet {
  /** The sheet behind the server. */
  sheet: FakeSheet;
}

export interface TestServerOptions {
  /** The server's clock. Defaults to the real one. */
  now?: () => Date;
  /** The built page's directory. Defaults to an empty one. */
  pageDir?: string;
  /** Whether the sheet says its rows are made up. Default: true. */
  madeUp?: boolean;
}

export async function startTestServer(
  seed: FakeSeed = {},
  options: TestServerOptions = {},
): Promise<TestServer> {
  const sheet = Object.assign(createFakeSheet(seed), { madeUp: options.madeUp ?? true });
  return { ...(await serve(sheet, options)), sheet };
}

/** Serves `sheet` until the test ends. */
export async function serve(sheet: ResultsSheet, options: Omit<TestServerOptions, 'madeUp'> = {}): Promise<ServedSheet> {
  const server = await startServer({
    sheet,
    access: { login: LOGIN },
    now: options.now,
    pageDir: options.pageDir ?? tempDir(),
    closeGraceMs: 0,
  });
  onTestFinished(() => server.close());

  const request = (method: string, path: string, { body, headers = {} }: RequestOptions = {}) => {
    const all: Record<string, string | null> = {
      'tailscale-user-login': LOGIN,
      ...(method === 'GET' || method === 'HEAD' ? {} : { origin: server.url }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    };
    const sent = Object.entries(all).filter((h): h is [string, string] => h[1] !== null);
    return fetch(server.url + path, {
      method,
      headers: sent,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };

  return {
    url: server.url,
    request,
    async getJson<T>(path: string) {
      const res = await request('GET', path);
      if (res.status !== 200) {
        throw new Error(`GET ${path}: expected 200, got ${res.status} ${await res.text()}`);
      }
      return (await res.json()) as T;
    },
  };
}
