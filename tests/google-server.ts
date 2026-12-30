// The stand-in for Google as a local server, for the browser tests: Google's sign-in window and
// its script, its file picker and that one's script, and the Sheets API of google-stand-in.ts.
//
// Its scripts have only what the page uses, and answer as Google's reference says and as its
// own scripts were seen to on 2026-12-30: Identity Services' token model
// (developers.google.com/identity/oauth2/web/reference/js-reference) and the picker
// (developers.google.com/workspace/drive/picker/reference). It is stricter than the page needs:
// a file opens only once it was picked with the right project number, and only with a token
// given here. What the real Google does beyond that, only the real one can show.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ACCOUNT, createStandIn, SHEET_ID, type StandIn } from './google-stand-in.ts';
import { MADE_UP_PROJECT } from './page-build.ts';

/** What a sign-in window does: gives a token at once, refuses, or waits for a tap on Continue. */
export type WindowAnswer = 'token' | 'refusal' | 'wait';
export type ScriptName = 'sign-in' | 'picker';

export interface GoogleServer {
  url: string;
  /** What the player's Drive holds, by the name the picker shows. */
  files: Map<string, { id: string; standIn: StandIn }>;
  /** The sheet that is named "Poker", whose ID is SHEET_ID. */
  sheet: StandIn;
  /** What each sign-in window was asked for, oldest first. */
  windows: Record<string, string>[];
  /** What each picker was opened with, oldest first. */
  pickers: Record<string, string>[];
  /** The tokens given, oldest first. */
  tokens: string[];
  /** Every request to the Sheets API, oldest first, by the file's ID. */
  reads: string[];
  /** Every request of any kind, oldest first. */
  requests: { method: string; path: string }[];
  /** What windows do from now on. */
  answerWindows(how: WindowAnswer): void;
  /** No token given so far is accepted any more. */
  withdrawTokens(): void;
  /** A file the player picked is taken from the app again. */
  takeBack(id: string): void;
  /** Makes a script fail, or holds it back until `normally`. */
  scripts(name: ScriptName, how: 'normally' | 'fail' | 'hold'): void;
  /** Holds each answer of the Sheets API back until its release(), oldest first. */
  holdReads(): { release(): void }[];
  answerReadsNormally(): void;
  close(): Promise<void>;
}

const html = (body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${body}`;
const inScript = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

export async function startGoogle(sheet: StandIn = createStandIn()): Promise<GoogleServer> {
  let url = '';
  let windowAnswer: WindowAnswer = 'token';
  const accepted = new Set<string>();
  const opened = new Set<string>();
  const scripts: Record<ScriptName, { how: 'normally' | 'fail' | 'hold'; held: (() => void)[] }> = {
    'sign-in': { how: 'normally', held: [] },
    picker: { how: 'normally', held: [] },
  };
  let heldReads: { release(): void }[] | null = null;

  const google: GoogleServer = {
    url,
    files: new Map([['Poker', { id: SHEET_ID, standIn: sheet }]]),
    sheet,
    windows: [],
    pickers: [],
    tokens: [],
    reads: [],
    requests: [],
    answerWindows: (how) => void (windowAnswer = how),
    withdrawTokens: () => accepted.clear(),
    takeBack: (id) => void opened.delete(id),
    scripts(name, how) {
      scripts[name].how = how;
      if (how !== 'hold') for (const go of scripts[name].held.splice(0)) go();
    },
    holdReads: () => (heldReads = []),
    answerReadsNormally: () => void (heldReads = null),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };

  /** As Google's refusals do, it quotes what must never reach the player. */
  const refusal = (code: number, id: string, token = '') => ({ error: { code, message: `${ACCOUNT} may not open ${id} with ${token}` } });

  async function sheets(req: IncomingMessage, res: ServerResponse, address: URL): Promise<void> {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'content-type': 'application/json' };
    if (req.method === 'OPTIONS') return void res.writeHead(200, cors).end();
    const id = decodeURIComponent(/^\/v4\/spreadsheets\/([^/:]+)/.exec(address.pathname)![1]!);
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    google.reads.push(id);
    if (heldReads !== null) {
      const { promise, resolve } = Promise.withResolvers<void>();
      heldReads.push({ release: resolve });
      await promise;
    }
    const answer = (status: number, body: string) => void res.writeHead(status, cors).end(body);
    if (!accepted.has(token)) return answer(401, JSON.stringify(refusal(401, id, token)));
    const file = [...google.files.values()].find((f) => f.id === id);
    if (file === undefined || !opened.has(id)) return answer(404, JSON.stringify(refusal(404, id, token)));
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      const got = await file.standIn.fetch(`https://sheets.googleapis.com${address.pathname}${address.search}`, {
        method: req.method,
        signal: gone.signal,
      });
      answer(got.status, await got.text());
    } catch {
      res.destroy(); // a lost connection
    }
  }

  function signInWindow(address: URL): string {
    const asked = Object.fromEntries(address.searchParams);
    google.windows.push(asked);
    if (asked.client_id !== MADE_UP_PROJECT.POKER_LOGGER_GOOGLE_CLIENT_ID) return html('<p>Error 401: invalid_client');
    const token = `made-up-token-${google.tokens.length + 1}`;
    const say = (answer: object) => `opener.postMessage(${inScript({ id: asked.id, answer })}, ${inScript(asked.origin)}); window.close();`;
    const given = say({ access_token: token, token_type: 'Bearer', expires_in: 3599, scope: asked.scope });
    const refused = say({ error: 'access_denied', error_description: `${ACCOUNT} has no access` });
    if (windowAnswer === 'refusal') return html(`<script>${refused}</script>`);
    google.tokens.push(token);
    accepted.add(token);
    return html(windowAnswer === 'token' ? `<script>${given}</script>` : `<button onclick='${given}'>Continue</button>`);
  }

  function pickerFrame(address: URL): string {
    const asked = Object.fromEntries(address.searchParams);
    google.pickers.push(asked);
    if (asked.developerKey !== MADE_UP_PROJECT.POKER_LOGGER_GOOGLE_API_KEY) return html('<p>The API developer key is invalid.');
    if (!accepted.has(asked.oauth_token!)) return html('<p>Sign in');
    const names = [...google.files].map(([name, { id }]) => `<button onclick="pick(${inScript(id).replaceAll('"', "'")})">${name}</button>`);
    return html(`<h1>${asked.title}</h1>${names.join('')}<button onclick="say({ action: 'cancel' })">Cancel</button>
      <script>
        const say = (answer) => parent.postMessage({ picker: answer }, ${inScript(asked.origin)});
        async function pick(id) {
          await fetch('/picker/opened?' + new URLSearchParams({ id, appId: ${inScript(asked.appId ?? '')} }), { method: 'POST' });
          say({ action: 'picked', docs: [{ id, name: 'A file', mimeType: 'application/vnd.google-apps.spreadsheet' }] });
        }
        say({ action: 'loaded' });
      </script>`);
  }

  async function script(name: ScriptName, res: ServerResponse): Promise<void> {
    const plan = scripts[name];
    if (plan.how === 'hold') await new Promise<void>((resolve) => plan.held.push(resolve));
    if (plan.how === 'fail') return void res.destroy();
    res.writeHead(200, { 'content-type': 'text/javascript' }).end(`(${name === 'picker' ? pickerCode : signInCode})(${inScript(url)});`);
  }

  const server = createServer(async (req, res) => {
    const address = new URL(req.url!, url);
    const { pathname } = address;
    google.requests.push({ method: req.method!, path: pathname });
    const page = (body: string) => void res.writeHead(200, { 'content-type': 'text/html' }).end(body);
    if (pathname.startsWith('/v4/spreadsheets/')) return sheets(req, res, address);
    if (pathname === '/gsi/client') return script('sign-in', res);
    if (pathname === '/js/api.js') return script('picker', res);
    if (pathname === '/o/oauth2/v2/auth') return page(signInWindow(address));
    if (pathname === '/picker') return page(pickerFrame(address));
    if (pathname === '/picker/opened') {
      // Only the project the token is for gets the file.
      if (address.searchParams.get('appId') === MADE_UP_PROJECT.POKER_LOGGER_GOOGLE_PROJECT_NUMBER) opened.add(address.searchParams.get('id')!);
      return void res.writeHead(204).end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = google.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return google;
}

// The two scripts, as text: they run in the page, not here.

const signInCode = `(google) => {
  const oauth2 = {
    initTokenClient: (config) => ({
      requestAccessToken() {
        const id = 'auth' + Math.random();
        const { client_id, scope, prompt = 'select_account', include_granted_scopes = true } = config;
        const query = new URLSearchParams({ client_id, scope, prompt, include_granted_scopes, id, origin: location.origin });
        const opened = open(google + '/o/oauth2/v2/auth?' + query, 'g_auth_token_window', 'popup,width=500,height=550');
        const failed = (type) => config.error_callback(Object.assign(new Error('Popup trouble'), { type }));
        if (!opened) return failed('popup_failed_to_open');
        // It looks twice a second, and still hears an answer after that.
        const looking = setInterval(() => {
          if (!opened.closed) return;
          clearInterval(looking);
          failed('popup_closed');
        }, 500);
        addEventListener('message', ({ origin, data }) => {
          if (origin !== google || data.id !== id) return;
          clearInterval(looking);
          config.callback(data.answer);
        });
      },
    }),
  };
  window.google = { ...window.google, accounts: { oauth2 } };
}`;

const pickerCode = `(google) => {
  class DocsView {
    constructor(id) { this.id = id; }
    setMode(mode) { this.mode = mode; return this; }
  }
  class PickerBuilder {
    asked = {};
    addView(view) { this.asked.view = view.id + ' ' + view.mode; return this; }
    setAppId(value) { this.asked.appId = value; return this; }
    setDeveloperKey(value) { this.asked.developerKey = value; return this; }
    setOAuthToken(value) { this.asked.oauth_token = value; return this; }
    setOrigin(value) { this.asked.origin = value; return this; }
    setSelectableMimeTypes(value) { this.asked.selectableMimeTypes = value; return this; }
    setTitle(value) { this.asked.title = value; return this; }
    setCallback(callback) { this.callback = callback; return this; }
    build() {
      const { asked, callback } = this;
      // As the real one: a dialog over a layer that covers the page, both above all of its own.
      const layer = document.createElement('div');
      layer.style.cssText = 'position: fixed; inset: 0; z-index: 1000; background: #fff8';
      const frame = document.createElement('iframe');
      const remove = () => { layer.remove(); frame.remove(); };
      return {
        dispose: remove,
        setVisible(visible) {
          if (!visible) return remove();
          frame.title = 'Google picker';
          frame.style.cssText = 'position: fixed; top: 217px; left: 0; width: 100%; height: 482px; z-index: 1001; background: white';
          frame.src = google + '/picker?' + new URLSearchParams(asked);
          const hear = ({ source, data }) => {
            if (source !== frame.contentWindow) return;
            if (data.picker.action !== 'loaded') {
              removeEventListener('message', hear);
              remove();
            }
            callback(data.picker);
          };
          addEventListener('message', hear);
          document.body.append(layer, frame);
        },
      };
    }
  }
  const picker = {
    DocsView, PickerBuilder,
    DocsViewMode: { LIST: 'list' },
    ViewId: { SPREADSHEETS: 'spreadsheets' },
    Action: { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error', LOADED: 'loaded' },
  };
  window.gapi = {
    load(name, { callback }) {
      window.google = { ...window.google, picker };
      setTimeout(callback);
    },
  };
}`;
