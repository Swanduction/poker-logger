// Starts the HTTP server: the access checks, then the API under /api and the built page
// from dist/web. It listens on 127.0.0.1 only, which the login check depends on
// (access.ts).
import type { AddressInfo } from 'node:net';
import { createServer, type RequestListener, type Server, type ServerOptions as HttpOptions } from 'node:http';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ResultsSheet } from '../sheet/index.ts';
import { requireLogin, requireOwnOrigin, type Access } from './access.ts';
import { createApi } from './api.ts';

const HOST = '127.0.0.1';

/** Where `ng build` puts the page. */
export const BUILT_PAGE_DIR = join(import.meta.dirname, '..', '..', 'dist', 'web');

export interface ServerOptions {
  sheet: ResultsSheet;
  /** Who is let in. */
  access: Access;
  /** 0, the default, picks a free port. */
  port?: number;
  /** The server's clock. Defaults to the real one. */
  now?: () => Date;
  /** The built page's directory. Defaults to dist/web. */
  pageDir?: string;
  /** How long close() lets requests under way finish before it drops them. Default: 5 seconds. */
  closeGraceMs?: number;
  /** Tests only: sees each request the login lets through, before anything else does, and may answer it itself. */
  intercept?: MiddlewareHandler;
}

export interface RunningServer {
  /** e.g. http://127.0.0.1:4300 */
  url: string;
  /** Stops taking requests, and resolves once every connection is closed. */
  close(): Promise<void>;
}

/** Resolves once the server is listening; rejects when it can't (the port is taken, say). */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { sheet, access, port = 0, now = () => new Date(), closeGraceMs = 5000 } = options;
  const app = new Hono();
  if (options.intercept) app.use(options.intercept);
  app.use(requireOwnOrigin);
  app.route('/api', createApi({ sheet, now }));
  app.use(async (c, next) => {
    await next();
    // Checked with the server each time, so an updated app is used at once.
    c.header('cache-control', 'no-cache');
  });
  app.use(serveStatic({ root: options.pageDir ?? BUILT_PAGE_DIR }));
  app.notFound((c) =>
    c.text('Not found. If the page itself is missing, build it: `pnpm build`.', 404),
  );

  const { server, port: actualPort } = await listen(app, access, port);
  return {
    url: `http://${HOST}:${actualPort}`,
    close: () => closeServer(server, closeGraceMs),
  };
}

function listen(app: Hono, access: Access, port: number): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const behindLogin = (options: HttpOptions, listener: RequestListener) => createServer(options, requireLogin(access, listener));
    const server = serve({ fetch: app.fetch, createServer: behindLogin as typeof createServer, hostname: HOST, port }, (info: AddressInfo) => {
      server.off('error', reject);
      resolve({ server, port: info.port });
    }) as Server; // plain HTTP: no other kind is asked for
    server.once('error', reject);
  });
}

function closeServer(server: Server, graceMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const drop = setTimeout(() => server.closeAllConnections(), graceMs);
    server.close((err) => {
      clearTimeout(drop);
      if (err) reject(err);
      else resolve();
    });
  });
}
