// The service worker: opens the app's own page from the phone when the server can't be reached.
// It keeps the page and the files that page names, and nothing else. It never touches
// /api, nor any other site: figures come from the sheet, or from the page's own copies with
// their date, and Google's scripts are always asked of Google.
//
// The page is always asked of the server first, so an update of the live app is used the
// next time it is opened. A page and its files are kept as one: the page is stored last,
// once every file it names is there, so what is kept can always start.
//
// Neither the server nor the phone's cache is sure to answer, so both are asked, and neither is
// waited for alone while the other may still help. "Kept" below means that the cache gave it whole.

const CACHE = 'poker-logger-app';
/** The page's path, whatever folder the app is published in. */
const PAGE = new URL('./', location.href).pathname;
/** How long the server may take to answer for the page before the kept one opens. */
const PAGE_LIMIT_MS = 5000;
/** How long a new page's files may then take, on a bad signal, before the kept one opens instead. */
const FILES_LIMIT_MS = 15_000;
/** How long the cache may take to give a file before the server is asked for it as well. */
const CACHE_LIMIT_MS = 500;
/** How long the cache may take once there is nothing else to wait for, and how long to store a page. */
const LAST_LIMIT_MS = 15_000;
/** What Tailscale answers when the app, or the PC, isn't there. The page (api.ts) has the same. */
const PC_AWAY = [502, 503, 504];
/** The build names these after their contents, so a kept one is never out of date. */
const NAMED_BY_CONTENTS = /-[A-Z0-9]{8}\.(js|css)$/;

// This one takes over only once this ends, perhaps from a worker that is stuck: a cache that doesn't
// answer holds it up no longer than `store` allows. What the worker before kept stays until it is replaced.
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch(PAGE, { cache: 'no-cache' }).then((page) => (isPage(page) ? gather(page).then(store) : undefined)));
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
    event.respondWith(NAMED_BY_CONTENTS.test(pathname) ? lastingFile(pathname) : changingFile(request));
  }
});

async function openPage(event) {
  const kept = keptFor(PAGE);
  const asked = fetch(event.request);
  const gathered = asked.then((page) => (isPage(page) ? gather(page.clone()) : undefined));
  // Goes on after a kept page was opened, for the next time.
  event.waitUntil(gathered.then((all) => all && store(all)).catch(() => {}));

  // The server's answer once it can be opened: a page with its files, or a refusal, say, which
  // is no reason to open the app. Undefined when it can't be.
  const ready = asked
    .then((page) => (PC_AWAY.includes(page.status) ? undefined : gathered.then(() => page)))
    .catch(() => undefined);
  const inTime = within(PAGE_LIMIT_MS, asked).then((page) => page && within(FILES_LIMIT_MS, ready));
  // With nothing kept there is only the server's answer to wait for, however long it takes.
  const page = await Promise.race([inTime, kept.then((page) => (page === undefined ? asked : inTime))]);
  return page ?? (await eitherOf(kept, ready, asked)) ?? asked;
}

/** A file named by its contents, whole: the same wherever it comes from. Rejects when it can't be had. */
async function lastingFile(path) {
  const inHand = opening.get(path);
  if (inHand) return inHand.clone();
  const kept = keptFor(path);
  const soon = await within(CACHE_LIMIT_MS, kept);
  if (soon) return soon;
  const asked = freshFile(path);
  return (await eitherOf(kept, asked, asked)) ?? asked;
}

/** A file that may have changed: the server's, or else the kept one. */
async function changingFile(request) {
  const kept = keptFor(request);
  const asked = fetch(request);
  const ready = asked.then((response) => (PC_AWAY.includes(response.status) ? undefined : response));
  return (await within(PAGE_LIMIT_MS, ready)) ?? (await eitherOf(kept, ready, asked)) ?? asked;
}

/**
 * What is kept for a request, its body included, or undefined, also when the phone's storage
 * fails. Never settles when the cache doesn't answer.
 */
async function keptFor(request) {
  try {
    const kept = await caches.match(request, { cacheName: CACHE });
    await kept?.clone().blob();
    return kept;
  } catch (err) {
    console.error(err);
    return undefined;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What `promise` gives, or undefined when it fails or takes longer. */
const within = (ms, promise) => Promise.race([promise.catch(() => undefined), wait(ms)]);

/**
 * What is kept or what the server has ready, whichever comes first. Undefined when neither
 * comes; the cache is given up on only some time after the server's part, `asked`, has ended.
 */
function eitherOf(kept, ready, asked) {
  const something = async (promise) => {
    const given = await promise;
    if (given === undefined) throw new Error('nothing');
    return given;
  };
  const givenUp = asked.catch(() => {}).then(() => wait(LAST_LIMIT_MS));
  return Promise.race([Promise.any([something(kept), something(ready)]).catch(() => undefined), givenUp]);
}

const isPage = (response) => response.ok && (response.headers.get('content-type') ?? '').includes('text/html');

/** The files of the page gathered last, by path: it opens with these, stored or not. */
let opening = new Map();

/**
 * A page of the server's with every file it names, whole. Rejects when one can't be had, so
 * that the page couldn't start now either.
 */
async function gather(page) {
  const html = await page.clone().text();
  const files = new Map(
    await Promise.all(
      filesIn(html).map(async (path) => [path, await (NAMED_BY_CONTENTS.test(path) ? lastingFile(path) : freshFile(path))]),
    ),
  );
  opening = files;
  return { page, html, files };
}

let storing = Promise.resolve();

/**
 * Stores a page and its files. Those of the page before stay for one more version: it may be
 * opening right now. Older ones go. One at a time. Ends in time, though a stuck cache doesn't.
 */
function store({ page, html, files }) {
  storing = storing.then(async () => {
    try {
      const cache = await caches.open(CACHE);
      const before = await (await within(CACHE_LIMIT_MS, keptFor(PAGE)))?.text();
      for (const [path, response] of files) {
        const isKept = NAMED_BY_CONTENTS.test(path) && (await within(CACHE_LIMIT_MS, keptFor(path)));
        if (!isKept) await cache.put(path, response.clone());
      }
      await cache.put(PAGE, page);
      if (before === undefined || before === html) return;
      const stay = [PAGE, ...files.keys(), ...filesIn(before)];
      for (const { url } of await cache.keys()) {
        if (!stay.includes(new URL(url).pathname)) await cache.delete(url);
      }
    } catch (err) {
      console.error(err); // no room, say: the page before stays kept, and this one can start all the same
    }
  });
  return within(LAST_LIMIT_MS, storing);
}

/** The app's own files that a page names, by path. */
function filesIn(html) {
  const paths = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map(([, address]) => new URL(address, location.href))
    .filter(({ origin, pathname }) => origin === location.origin && pathname !== PAGE)
    .map(({ pathname }) => pathname);
  return [...new Set(paths)];
}

/** A file from the server, whole. */
async function freshFile(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Response(await response.blob(), { headers: response.headers });
}
