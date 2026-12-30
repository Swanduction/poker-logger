// Builds the page that is published, into dist/live: `pnpm build:live`. Its Google settings come from
// POKER_LOGGER_GOOGLE_CLIENT_ID, POKER_LOGGER_GOOGLE_API_KEY and
// POKER_LOGGER_GOOGLE_PROJECT_NUMBER; it exits 1, naming the setting, when one is missing or
// empty. `--out <folder>` builds into another folder, whose contents it replaces, for the tests.
//
// The folder holds the site itself, index.html first, and works under whatever path it is served.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const REPO = join(import.meta.dirname, '..');

function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`build:live: ${name} is not set. The page can't sign in to Google without it.`);
    process.exit(1);
  }
  return value;
}

const { values } = parseArgs({ options: { out: { type: 'string', default: join(REPO, 'dist', 'live') } } });
const google = {
  clientId: setting('POKER_LOGGER_GOOGLE_CLIENT_ID'),
  apiKey: setting('POKER_LOGGER_GOOGLE_API_KEY'),
  projectNumber: setting('POKER_LOGGER_GOOGLE_PROJECT_NUMBER'),
};

const built = mkdtempSync(join(tmpdir(), 'poker-logger-live-'));
try {
  const ng = join(REPO, 'node_modules', '@angular', 'cli', 'bin', 'ng.js');
  const args = ['build', '--configuration', 'live', '--output-path', built, '--define', `POKER_LOGGER_GOOGLE=${JSON.stringify(google)}`];
  const { status } = spawnSync(process.execPath, [ng, ...args], { cwd: REPO, stdio: 'inherit' });
  if (status !== 0) process.exitCode = 1;
  else {
    // ng puts the site in a folder of its own, beside files that aren't part of it.
    const out = resolve(values.out);
    rmSync(out, { recursive: true, force: true });
    cpSync(join(built, 'browser'), out, { recursive: true });
    cpSync(join(built, '3rdpartylicenses.txt'), join(out, '3rdpartylicenses.txt'));
  }
} finally {
  rmSync(built, { recursive: true, force: true });
}
