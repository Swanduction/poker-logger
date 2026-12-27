// src/server/main.ts with --live, as the live service runs it (scripts/live/install).
import { describe, expect, it } from 'vitest';
import { LOGIN } from './harness.ts';
import { runMain } from './main-process.ts';

const settings = { POKER_LOGGER_PORT: '0', POKER_LOGGER_LOGIN: LOGIN };

describe('The live app', () => {
  it('serves the configured login', async () => {
    const url = await runMain(settings, ['--live']).url;
    expect((await fetch(url)).status).toBe(403);
    const res = await fetch(`${url}/api/results`, { headers: { 'tailscale-user-login': LOGIN } });
    expect(res.status).toBe(200);
  });

  it.each(['fake', 'google'])('refuses POKER_LOGGER_DEV_LOGIN=1 with the %s sheet', async (sheet) => {
    const main = runMain(
      { ...settings, POKER_LOGGER_DEV_LOGIN: '1', POKER_LOGGER_SHEET: sheet },
      ['--live'],
    );
    const { code, output } = await main.exit;
    expect(code, output).toBe(1);
    expect(output).toContain("POKER_LOGGER_DEV_LOGIN lets anyone on this PC in, so the live app can't use it");
  });

  it('refuses an argument it does not know, so a mistyped --live never starts unguarded', async () => {
    const { code, output } = await runMain(settings, ['--liv']).exit;
    expect(code, output).toBe(1);
    expect(output).toContain('--liv');
  });
});
