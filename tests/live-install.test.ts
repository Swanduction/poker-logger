// scripts/live/install, on a throwaway live copy (tests/live-harness.ts).
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveCopy } from './live-harness.ts';

const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

describe('Installing', { timeout: 60_000 }, () => {
  it('makes the clone, the settings file and an enabled service, and starts nothing', async () => {
    const live = await liveCopy();
    live.commit('first');

    const { code, output } = await live.run('install');

    expect(code, output).toBe(0);
    expect(existsSync(join(live.dir, 'repo', '.git'))).toBe(true);
    expect(mode(live.settings)).toBe('600');
    expect(readFileSync(live.settings, 'utf8')).toContain(`\nPOKER_LOGGER_PORT=${live.port}\n`);
    expect(live.systemctlCalls()).toEqual(['daemon-reload', 'enable poker-logger-test']);
  });

  it('writes a unit that names Node by a lasting path, comes back after a crash and is the live app', async () => {
    const live = await liveCopy();
    live.commit('first');
    await live.run('install');

    const unit = readFileSync(live.unit, 'utf8');

    const node = /^ExecStart=(\/\S*\/node) src\/server\/main\.ts --live$/m.exec(unit)?.[1];
    expect(node, unit).toBeDefined();
    expect(node).not.toMatch(/^\/run\//);
    expect(existsSync(node!)).toBe(true);
    expect(unit).toContain('\nRestart=always\n');
  });

  it('keeps an edited settings file as it is when run again, and makes it private', async () => {
    const live = await liveCopy();
    live.commit('first');
    await live.run('install');
    const edited = 'POKER_LOGGER_LOGIN=me@example.com\nPOKER_LOGGER_PORT=5555\n';
    writeFileSync(live.settings, edited);
    chmodSync(live.settings, 0o644);

    const { code, output } = await live.run('install');

    expect(code, output).toBe(0);
    expect(readFileSync(live.settings, 'utf8')).toBe(edited);
    expect(mode(live.settings)).toBe('600');
  });

  it('names a branch to update to while main lacks the app, and none once it has it', async () => {
    const live = await liveCopy();
    live.git('commit', '--quiet', '--allow-empty', '-m', 'no app yet');
    expect((await live.run('install')).output).toMatch(/^ {2}2\. Run \/\S+\/update --ref \S+$/m);

    const merged = await liveCopy();
    merged.commit('app');
    expect((await merged.run('install')).output).toMatch(/^ {2}2\. Run \/\S+\/update$/m);
  });

  it('prints the enable-linger command only while lingering is off', async () => {
    const live = await liveCopy();
    live.commit('first');
    live.setLinger('no');
    expect((await live.run('install')).output).toMatch(/^ {2}loginctl enable-linger \S+$/m);
    live.setLinger('yes');
    expect((await live.run('install')).output).not.toContain('enable-linger');
  });

  it.each(['install', 'update'] as const)(
    'refuses to %s with only some of the place variables, which would reach the real live copy',
    async (script) => {
      const live = await liveCopy();
      const { code, output } = await live.run(script, [], { POKER_LOGGER_LIVE_SERVICE: '' });
      expect(code, output).toBe(1);
      expect(output).toContain('missing: POKER_LOGGER_LIVE_SERVICE');
      expect(existsSync(live.dir)).toBe(false);
    },
  );
});
