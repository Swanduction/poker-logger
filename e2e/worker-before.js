// The service worker as phones had it before #35, to the letter, for the tests in which a newer one takes over from it.
// The service worker: opens the app's own page from the phone when the PC can't be reached.
// It keeps the page and the files that page names, and nothing else. It never touches
// /api, nor any other site: figures come from the sheet, or from the page's own copies with
// their date, and Google's scripts are always asked of Google.
//
// The page is always asked of the server first, so an update of the live app is used the
// next time it is opened. A page and its files are kept as one: the page is stored last,
// once every file it names is there, so what is kept can always start.

const CACHE = 'poker-logger-app';
/** The page's path, whatever folder the app is published in. */
const PAGE = new URL('./', location.href).pathname;
/** How long the server may take to answer for the page before the kept one opens. */
const PAGE_LIMIT_MS = 5000;
/** How long a new page's files may then take, on a bad signal, before the kept one opens instead. */
const FILES_LIMIT_MS = 15_000;
/** What Tailscale answers when the app, or the PC, isn't there. The page (api.ts) has the same. */
const PC_AWAY = [502, 503, 504];
/** The build names these after their contents, so a kept one is never out of date. */
const NAMED_BY_CONTENTS = /-[A-Z0-9]{8}\.(js|css)$/;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch(PAGE, { cache: 'no-cache' }).then((page) => (isPage(page) ? keep(page) : undefined)));
});

// The page that is open already is served from here on, the first one included.
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== 'GET' || origin !== location.origin || pathname.startsWith(`${PAGE}api`)) return;
  if (request.mode === 'navigate') {
    if (pathname === PAGE) event.respondWith(openPage(event));
  } else {
    event.respondWith(file(request));
  }
});

async function openPage(event) {
  const kept = await keptFor(PAGE);
  const asked = fetch(event.request);
  const stored = asked.then((page) => (isPage(page) ? keep(page.clone()) : undefined));
  event.waitUntil(stored.catch(() => {})); // goes on after a kept page was opened, for the next time
  if (kept === undefined) return asked;

  const page = await within(PAGE_LIMIT_MS, asked);
  if (page === undefined || PC_AWAY.includes(page.status)) return kept;
  if (!isPage(page)) return page; // a refusal, say, which is no reason to open the app
  return (await within(FILES_LIMIT_MS, stored.then(() => true))) ? page : kept;
}

/** What is kept for a request, or undefined, also when the phone's storage fails: then the server is asked. */
async function keptFor(request) {
  try {
    return await caches.match(request, { cacheName: CACHE });
  } catch (err) {
    console.error(err);
    return undefined;
  }
}

/** What `promise` gives, or undefined when it fails or takes longer. */
const within = (ms, promise) =>
  Promise.race([promise.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms))]);

const isPage = (response) => response.ok && (response.headers.get('content-type') ?? '').includes('text/html');

let keeping = Promise.resolve();

/**
 * Keeps a page and the files it names. Those of the page before stay for one more version: it
 * may be opening right now. Older ones go. One at a time.
 * Rejects when a file can't be fetched, so that the page couldn't start now either.
 */
function keep(page) {
  const mine = keeping.then(async () => {
    const html = await page.clone().text();
    const wanted = filesIn(html);
    const fetched = await Promise.all(wanted.map(async (path) => [path, await freshFile(path)]));
    try {
      const cache = await caches.open(CACHE);
      const before = await (await cache.match(PAGE))?.text();
      for (const [path, response] of fetched) if (response !== null) await cache.put(path, response);
      await cache.put(PAGE, page);
      if (before === undefined || before === html) return;
      const stay = [PAGE, ...wanted, ...filesIn(before)];
      for (const { url } of await cache.keys()) {
        if (!stay.includes(new URL(url).pathname)) await cache.delete(url);
      }
    } catch (err) {
      console.error(err); // no room, say: the page before stays kept, and this one can start all the same
    }
  });
  keeping = mine.catch(() => {});
  return mine;
}

/** The app's own files that a page names, by path. */
function filesIn(html) {
  const paths = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map(([, address]) => new URL(address, location.href))
    .filter(({ origin, pathname }) => origin === location.origin && pathname !== PAGE)
    .map(({ pathname }) => pathname);
  return [...new Set(paths)];
}

/** A file from the server, whole, or null when the kept one is sure to be the same. */
async function freshFile(path) {
  if (NAMED_BY_CONTENTS.test(path) && (await keptFor(path))) return null;
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Response(await response.blob(), { headers: response.headers });
}

/** One of the page's files, from the phone when it is sure to be the right one. */
async function file(request) {
  const kept = await keptFor(request);
  if (kept && NAMED_BY_CONTENTS.test(new URL(request.url).pathname)) return kept;
  if (kept === undefined) return fetch(request);
  return fetch(request).then((response) => (PC_AWAY.includes(response.status) ? kept : response), () => kept);
}
