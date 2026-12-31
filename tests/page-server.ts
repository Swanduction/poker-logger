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
  /** Serves this text as the file `name`, in place of the build's, as after an update. */
  put(name: string, text: string): void;
  /** Answers 404 for the build's file `name` from now on. */
  takeAway(name: string): void;
  /**
   * From now on, answers for the files whose names `which` accepts (default: all) only after
   * so many milliseconds; never, for Infinity. The page is index.html.
   */
  answerAfter(ms: number, which?: (name: string) => boolean): void;
  /** Stops answering, as when the phone has no connection. */
  stop(): Promise<void>;
}

export async function servePage(dir: string, googleUrl: string): Promise<PageServer> {
  const put = new Map<string, string | null>();
  let delay = (_name: string): number => 0;
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url!, 'http://localhost');
    const name = pathname === PATH ? 'index.html' : pathname.startsWith(PATH) ? pathname.slice(PATH.length) : '';
    const ms = delay(name);
    if (ms === Infinity) return;
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    const type = TYPES[extname(name)];
    const built = () => (type === undefined || name.includes('..') ? null : readFile(join(dir, name)).catch(() => null));
    const file = put.has(name) ? (put.get(name) ?? null) : await built();
    if (file === null) return res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    const isText = !type!.startsWith('image/');
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(isText ? file.toString('utf8').replace(GOOGLE, googleUrl) : file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`,
    put: (name, text) => void put.set(name, text),
    takeAway: (name) => void put.set(name, null),
    answerAfter: (ms, which = () => true) => {
      delay = (name) => (which(name) ? ms : 0);
    },
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
