// scripts/live/update, on a throwaway live copy (tests/live-harness.ts): what it leaves
// running, and what it does when the new release or the settings won't do.
// Steps that fail or hang are in live-update-steps.test.ts, Ctrl-C in
// live-update-interrupted.test.ts; apart, so that they run side by side.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { installed, liveCopy, running, untouched } from './live-harness.ts';

describe('Updating', { timeout: 60_000 }, () => {
  it('runs the newest main, and prints the commit it left running', async () => {
    const live = await installed();
    const commit = live.commit('first');

    const { code, output } = await live.run('update');

    expect(code, output).toBe(0);
    expect(output).toContain(`The live app runs ${commit}`);
    expect(await live.answer()).toBe('first');
  });

  it('builds the branch or commit --ref names', async () => {
    const live = await installed();
    const older = live.commit('older');
    live.git('switch', '--quiet', '-c', 'work');
    const work = live.commit('work');

    expect((await live.run('update', ['--ref', 'work'])).output).toContain(`The live app runs ${work}`);
    expect(await live.answer()).toBe('work');
    expect((await live.run('update', ['--ref', older])).output).toContain(`The live app runs ${older}`);
    expect(await live.answer()).toBe('older');
  });

  it('keeps the new release and the one before it, and removes older ones', async () => {
    const live = await running();
    const second = live.commit('second');
    await live.run('update');
    const third = live.commit('third');
    await live.run('update');

    expect(live.releases()).toEqual([`0002-${second.slice(0, 12)}`, `0003-${third.slice(0, 12)}`]);
    expect(basename(live.currentRelease()!)).toBe(`0003-${third.slice(0, 12)}`);
    expect(await live.answer()).toBe('third');
  });

  it.each(['main', 'heads/main', 'refs/heads/main', 'origin/main', 'refs/remotes/origin/main'])(
    "builds the remote's newest main for --ref %s, not the one from when it was installed",
    async (ref) => {
      const live = await installed();
      const commit = live.commit('first');
      const { output } = await live.run('update', ['--ref', ref]);
      expect(output).toContain(`The live app runs ${commit}`);
    },
  );

  it.each(['main', 'heads/main', 'refs/heads/main', 'origin/main'])(
    'refuses --ref %s once main is gone from the remote',
    async (ref) => {
      const live = await running();
      const before = untouched(live);
      live.git('switch', '--quiet', '-c', 'other');
      live.git('branch', '--quiet', '-D', 'main');
      const { code, output } = await live.run('update', ['--ref', ref]);
      expect(code, output).toBe(1);
      expect(output).toContain(`there is no ${ref} on the remote`);
      expect(untouched(live)).toEqual(before);
    },
  );

  it.each(['v1', 'tags/v1', 'refs/tags/v1', 'short commit'])('builds the tag or commit --ref %s', async (ref) => {
    const live = await installed();
    const commit = live.commit('tagged');
    live.git('tag', '-a', '-m', 'v1', 'v1');
    live.commit('newer');
    const { output } = await live.run('update', ['--ref', ref === 'short commit' ? commit.slice(0, 8) : ref]);
    expect(output).toContain(`The live app runs ${commit}`);
  });

  it('succeeds, exit 0, though whoever read its output has gone', async () => {
    const live = await installed();
    live.commit('first');
    const update = live.start('update');
    update.stopReading();
    expect((await update.done).code).toBe(0);
    expect(await live.answer()).toBe('first');
  });

  it('allows 2 minutes for the fetch, 10 each for setup and build, and 30 seconds to answer', async () => {
    const { output } = await (await liveCopy()).run('update', ['--help']);
    expect(output).toMatch(/fetch +120 .*\n +setup +600 .*\n +build +600 .*\n +start +30 /);
  });
});

describe('A release that does not answer', { timeout: 60_000 }, () => {
  const soon = { POKER_LOGGER_LIVE_START_SECONDS: '2' };

  it.each(['crashes', 'silent'])('is replaced by the previous one, restarted (it %s)', async (name) => {
    const live = await running();
    const before = untouched(live);
    live.commit(name);

    const { code, output } = await live.run('update', [], soon);

    expect(code, output).toBe(1);
    expect(output).toContain("start failed: the new release didn't answer within 2 seconds");
    expect(output).toContain(`Went back to the previous release, ${live.first}, and it answers.`);
    expect(untouched(live)).toEqual({ ...before, pid: expect.any(Number) });
    expect(live.servicePid()).not.toBe(before.pid);
    expect(await live.answer()).toBe('first');
  });

  it('is not taken for running because another program answers on the port', async () => {
    const live = await installed();
    const other = createServer((_, res) => res.end('other')).listen(live.port, '127.0.0.1');
    onTestFinished(() => void other.close());
    live.commit('first');
    const { code, output } = await live.run('update', [], soon);
    expect(code, output).toBe(1);
    expect(output).toContain('start failed');
  });

  it('leaves the service stopped when there is no previous one, and says so', async () => {
    const live = await installed();
    live.commit('silent');

    const { code, output } = await live.run('update', [], soon);

    expect(code, output).toBe(1);
    expect(output).toContain('There is no previous release to go back to, so the service is stopped.');
    expect(live.systemctlCalls()).toContain('stop poker-logger-test');
    expect(live.serviceIsRunning()).toBe(false);
    expect(live.currentRelease()).toBeNull();
    expect(live.releases()).toEqual([]);
  });
});

describe('A service that will not stop', { timeout: 60_000 }, () => {
  it('keeps the folder it runs from', async () => {
    const live = await installed();
    live.commit('silent');
    const { code, output } = await live.run('update', [], {
      POKER_LOGGER_LIVE_START_SECONDS: '1',
      LIVE_TEST_REFUSE: 'stop',
    });
    expect(code, output).toBe(1);
    expect(output).toContain('start failed');
    expect(output).toContain('Going back failed');
    expect(live.serviceIsRunning()).toBe(true);
    expect(live.releases()).toHaveLength(1);
  });
});

describe('Settings the app would not start with', { timeout: 60_000 }, () => {
  it.each([
    ['POKER_LOGGER_DEV_LOGIN', 'POKER_LOGGER_DEV_LOGIN=1'],
    ['POKER_LOGGER_LOGIN', 'POKER_LOGGER_LOGIN='],
    ['a character that no login has', 'POKER_LOGGER_LOGIN=“player@example.com”'],
    ['not UTF-8 text', Buffer.from([0x23, 0xe9])],
    ['POKER_LOGGER_PORT', 'POKER_LOGGER_PORT='],
  ])('stop an update before it changes anything: %s', async (name, line) => {
    const live = await running();
    const before = untouched(live);
    appendFileSync(live.settings, line);
    appendFileSync(live.settings, '\n');

    const { code, output } = await live.run('update');

    expect(code, output).toBe(1);
    expect(output).toContain(name);
    expect(untouched(live)).toEqual(before);
  });
});
