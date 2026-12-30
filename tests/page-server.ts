// Serves a live build as GitHub Pages does: plain files under /poker-logger/ and nothing else.
// The build is the published one to the letter, but for where Google is: Google's addresses in
// it, its policy included, are replaced by the stand-in's (google-server.ts) on the way out.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';

const PATH = '/poker-logger/';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const GOOGLE = /https:\/\/(?:accounts|apis|docs)\.google\.com|https:\/\/sheets\.googleapis\.com/g;

export interface PageServer {
  /** Where the app is, its path included. */
  url: string;
  /** Stops answering, as when the phone has no connection. */
  stop(): Promise<void>;
}

export async function servePage(dir: string, googleUrl: string): Promise<PageServer> {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url!, 'http://localhost');
    const name = pathname === PATH ? 'index.html' : pathname.startsWith(PATH) ? pathname.slice(PATH.length) : '';
    const type = TYPES[extname(name)];
    const file = type === undefined || name.includes('..') ? null : await readFile(join(dir, name)).catch(() => null);
    if (file === null) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    const isText = !type!.startsWith('image/');
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(isText ? file.toString('utf8').replace(GOOGLE, googleUrl) : file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
