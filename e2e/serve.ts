// The fixture every browser test uses: `import { expect, test } from './serve.ts'`. Each
// test gets its own real server, serving the built page over a fake sheet, as `app`.
// `page.goto('/')` opens it. `test.use({ seed: { sessions: [...] } })` seeds the sheet.
//
// The server lets the browser in by the development login, because the header Playwright
// can add doesn't reach the request that registers a service worker. Trouble (a refusal,
// a 502, no answer or a late one, a stopped server) is made by the server too, not by Playwright's
// request routing, which a service worker bypasses.
import { test as base } from '@playwright/test';
import type { HonoRequest, MiddlewareHandler } from 'hono';
import { startServer, type RunningServer } from '../src/server/server.ts';
import { createFakeSheet, type FakeSeed, type FakeSheet } from '../src/sheet/fake.ts';

/**
 * Which requests: those whose path starts with this ('/api' for the API's, '/' for all),
 * or that this accepts.
 */
export type Which = string | ((request: Request) => boolean);

export interface App {
  /** e.g. http://127.0.0.1:41234; the same after a stop and start. */
  url: string;
  /** The sheet behind the server, to seed, change, fail or hold. It outlives a stop. */
  sheet: FakeSheet;
  /** Every request that reached the server, oldest first. */
  requests: { method: string; path: string }[];
  /** Refuses access from now on, as to someone else's account. */
  refuseAccess(): void;
  /** Answers these requests (default: all) with 502 from now on, as Tailscale does when the app is down. */
  answer502(which?: Which): void;
  /** The same with any status Tailscale gives when the app, or the PC, isn't there. */
  answerAway(status: 502 | 503 | 504, which?: Which): void;
  /** Leaves these requests (default: all) unanswered from now on, as when the PC is asleep. */
  leaveUnanswered(which?: Which): void;
  /**
   * Does what these requests (default: all) ask from now on, but holds each answer back
   * until its `release()`, as on a slow connection. Gives the held answers, oldest first.
   */
  holdAnswers(which?: Which): { release(): void }[];
  /** Ends whichever of the five above is on. A request already left unanswered or held stays so. */
  answerNormally(): void;
  /** Stops the server, dropping its connections. */
  stop(): Promise<void>;
  /** Starts it again on the same port, serving `pageDir`'s build if given, else the same one. */
  start(options?: { pageDir?: string }): Promise<void>;
}

const picks = (which: Which, { path, raw }: HonoRequest): boolean =>
  typeof which === 'string' ? path.startsWith(which) : which(raw);

export const test = base.extend<{ app: App; seed: FakeSeed }>({
  seed: [{}, { option: true }],

  app: async ({ seed }, use) => {
    const sheet = createFakeSheet(seed);
    const requests: App['requests'] = [];
    let trouble: MiddlewareHandler | null = null;
    const intercept: MiddlewareHandler = async (c, next) => {
      requests.push({ method: c.req.method, path: c.req.path });
      return trouble === null ? next() : trouble(c, next);
    };

    /** Answers the requests `which` names with `answer`, and the rest as usual. */
    const troubleFor = (which: Which, answer: () => Promise<Response>) => {
      trouble = async (c, next) => {
        return picks(which, c.req) ? answer() : next();
      };
    };

    let pageDir: string | undefined;
    const launch = (port: number) =>
      startServer({ sheet, access: { devLogin: true }, port, pageDir, closeGraceMs: 0, intercept });
    let server: RunningServer | null = await launch(0);
    const { url } = server;

    const stop = async () => {
      await server?.close();
      server = null;
    };
    const answerAway: App['answerAway'] = (status, which = '/') =>
      troubleFor(which, async () => new Response('Not from the app', { status }));
    await use({
      url,
      sheet,
      requests,
      refuseAccess: () => {
        trouble = async (c) => c.text('Access refused', 403);
      },
      answer502: (which) => answerAway(502, which),
      answerAway,
      leaveUnanswered: (which = '/') => troubleFor(which, () => new Promise(() => {})),
      holdAnswers: (which = '/') => {
        const held: { release(): void }[] = [];
        trouble = async (c, next) => {
          await next();
          if (!picks(which, c.req)) return;
          const released = Promise.withResolvers<void>();
          held.push({ release: released.resolve });
          await released.promise;
        };
        return held;
      },
      answerNormally: () => {
        trouble = null;
      },
      stop,
      start: async (options = {}) => {
        if (server !== null) throw new Error('the server is already running: stop() it first');
        pageDir = options.pageDir ?? pageDir;
        server = await launch(Number(new URL(url).port));
      },
    });
    await stop();
  },

  baseURL: async ({ app }, use) => use(app.url),
});

export { expect } from '@playwright/test';
