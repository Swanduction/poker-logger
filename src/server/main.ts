// The entry point `pnpm start` runs after building the page: reads the settings, opens
// the sheet they name and starts the server. This is the only file that reads the
// environment. A setting it can't honour stops it, exit 1, with a message naming the
// setting. SIGINT (Ctrl+C) or SIGTERM closes the server and exits 0.
//
// Its one argument, --live, is how the live service starts it (scripts/live/install). It
// is an argument so that nothing in the live settings file can turn it off.
import { isAbsolute } from 'node:path';
import { createFakeSheet } from '../sheet/fake.ts';
import { createGoogleSheet } from '../sheet/google.ts';
import type { ResultsSheet } from '../sheet/index.ts';
import { MADE_UP } from '../sheet/made-up.ts';
import type { Access } from './access.ts';
import { startServer, type RunningServer } from './server.ts';
import { createServiceAccount } from './service-account.ts';

const DEFAULT_PORT = 4300;

/** Why the app can't start, for the person starting it. */
class CannotStart extends Error {}

type Environment = Record<string, string | undefined>;
type SheetKind = 'fake' | 'google';

/** A setting's value, or undefined when it is unset or blank. */
const setting = (env: Environment, name: string): string | undefined => env[name]?.trim() || undefined;

/** POKER_LOGGER_PORT: the port on 127.0.0.1; 0 picks a free one. */
function readPort(env: Environment): number {
  const text = setting(env, 'POKER_LOGGER_PORT');
  if (text === undefined) return DEFAULT_PORT;
  if (!/^\d+$/.test(text) || Number(text) > 65535) {
    throw new CannotStart(`POKER_LOGGER_PORT is ${text}, which is not a port (0 to 65535).`);
  }
  return Number(text);
}

/** POKER_LOGGER_SHEET: which sheet to use. */
function readSheetKind(env: Environment): SheetKind {
  const kind = setting(env, 'POKER_LOGGER_SHEET') ?? 'fake';
  if (kind !== 'fake' && kind !== 'google') {
    throw new CannotStart(`POKER_LOGGER_SHEET is ${kind}; it can be fake or google.`);
  }
  return kind;
}

/** Whether this is the live app: --live is given. */
function readLive(args: string[]): boolean {
  const unknown = args.find((arg) => arg !== '--live');
  if (unknown !== undefined) throw new CannotStart(`${unknown} is not an argument it knows; the only one is --live.`);
  return args.length > 0;
}

/**
 * POKER_LOGGER_LOGIN: the one Tailscale account let in. POKER_LOGGER_DEV_LOGIN=1: also
 * lets a browser on this PC in with no login, for made-up data only and never in the live
 * app.
 */
function readAccess(env: Environment, sheetKind: SheetKind, live: boolean): Access {
  const login = setting(env, 'POKER_LOGGER_LOGIN');
  const devLogin = setting(env, 'POKER_LOGGER_DEV_LOGIN') ?? '0';
  if (devLogin !== '0' && devLogin !== '1') {
    throw new CannotStart(`POKER_LOGGER_DEV_LOGIN is ${devLogin}; it can be 1 (on) or 0 (off).`);
  }
  if (devLogin === '1' && live) {
    throw new CannotStart("POKER_LOGGER_DEV_LOGIN lets anyone on this PC in, so the live app can't use it.");
  }
  if (devLogin === '1' && sheetKind !== 'fake') {
    throw new CannotStart(
      `POKER_LOGGER_DEV_LOGIN lets anyone on this PC in, so it can't be used with POKER_LOGGER_SHEET=${sheetKind}.`,
    );
  }
  if (devLogin === '0' && login === undefined) {
    throw new CannotStart(
      'POKER_LOGGER_LOGIN is not set. Set it to your Tailscale login, or set POKER_LOGGER_DEV_LOGIN=1 for development.',
    );
  }
  return { login, devLogin: devLogin === '1' };
}

/**
 * POKER_LOGGER_SHEET_ID and POKER_LOGGER_GOOGLE_KEY_FILE: the Google sheet, and the key of
 * the service account it is shared with. The key's path must be absolute: neither systemd nor
 * this app reads a `~`. Whether they work shows when the page first reads
 * the sheet, so that a moment without internet doesn't stop the app from starting.
 */
function readGoogleSettings(env: Environment): { sheetId: string; keyFile: string } {
  const sheetId = setting(env, 'POKER_LOGGER_SHEET_ID');
  const keyFile = setting(env, 'POKER_LOGGER_GOOGLE_KEY_FILE');
  if (sheetId === undefined) {
    throw new CannotStart(
      'POKER_LOGGER_SHEET=google needs POKER_LOGGER_SHEET_ID, the part of the sheet\'s address between /d/ and /edit.',
    );
  }
  if (keyFile === undefined) {
    throw new CannotStart(
      "POKER_LOGGER_SHEET=google needs POKER_LOGGER_GOOGLE_KEY_FILE, the path of the service account's JSON key.",
    );
  }
  if (!isAbsolute(keyFile)) {
    throw new CannotStart(
      "POKER_LOGGER_GOOGLE_KEY_FILE must be the key file's whole path, starting with /. A ~ for your home folder doesn't work here.",
    );
  }
  return { sheetId, keyFile };
}

function openSheet(kind: SheetKind, env: Environment): ResultsSheet {
  switch (kind) {
    case 'fake':
      return createFakeSheet(MADE_UP);
    case 'google': {
      const { sheetId, keyFile } = readGoogleSettings(env);
      return createGoogleSheet({ sheetId, tokens: createServiceAccount({ keyFile }) });
    }
  }
}

async function start(env: Environment, args: string[]): Promise<RunningServer> {
  const live = readLive(args);
  const port = readPort(env);
  const sheetKind = readSheetKind(env);
  const access = readAccess(env, sheetKind, live);
  const sheet = openSheet(sheetKind, env);
  try {
    return await startServer({ sheet, access, port });
  } catch (err) {
    switch ((err as NodeJS.ErrnoException).code) {
      case 'EADDRINUSE':
        throw new CannotStart(
          `port ${port} is taken (is poker-logger already running?). Set POKER_LOGGER_PORT to use another.`,
        );
      case 'EACCES':
        throw new CannotStart(`this account may not open port ${port}. Set POKER_LOGGER_PORT to one from 1024 up.`);
      default:
        throw err;
    }
  }
}

const starting = start(process.env, process.argv.slice(2));

let stopping = false;
/** Closes the server, once it has started, and ends the app. A second signal meanwhile changes nothing. */
function stop(): void {
  if (stopping) return;
  stopping = true;
  starting
    .then((server) => server.close())
    .then(
      () => process.exit(0),
      (err: unknown) => {
        console.error('poker-logger: stopping failed:', err);
        process.exit(1);
      },
    );
}
// Before the wait for the server, so that a signal during that is taken too. One that comes
// sooner still, while Node loads the app, ends it at once: there is nothing to close yet.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

const server = await starting.catch((err: unknown) => {
  if (!(err instanceof CannotStart)) throw err;
  console.error(`poker-logger: ${err.message}`);
  process.exit(1);
});
console.log(`poker-logger: Listening on ${server.url}`);
