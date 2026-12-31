// The page as it is published, built with invented Google settings into a folder of its own,
// for the tests: `scripts/check` runs the fast ones before any build, so dist/ can't be used.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'build-live.ts');

/** Nobody's Google project. */
export const MADE_UP_PROJECT = {
  POKER_LOGGER_GOOGLE_CLIENT_ID: '4242-made-up.apps.googleusercontent.com',
  POKER_LOGGER_GOOGLE_API_KEY: 'made-up-picker-key',
  POKER_LOGGER_GOOGLE_PROJECT_NUMBER: '4242',
};

/** Runs `pnpm build:live`'s script for `dir` with these settings on top of the made-up ones. */
export function runBuild(dir: string, settings: Partial<Record<keyof typeof MADE_UP_PROJECT, string | undefined>> = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, '--out', dir], {
    env: { ...process.env, ...MADE_UP_PROJECT, ...settings },
    encoding: 'utf8',
  });
  return { status, output: stdout + stderr };
}

/** Builds the live page into `dir`, or throws with what the build said. */
export function buildLivePage(dir: string): void {
  const { status, output } = runBuild(dir);
  if (status !== 0) throw new Error(`the live build failed:\n${output}`);
}
