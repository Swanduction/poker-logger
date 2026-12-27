// scripts/live/update after an earlier one was killed outright (kill -9, or WSL shut
// down), which leaves it no chance to undo anything. On a throwaway live copy
// (tests/live-harness.ts).
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FAILS, HANGS, installed, running, untouched, type LiveCopy } from './live-harness.ts';

const soon = { POKER_LOGGER_LIVE_START_SECONDS: '1' };

/** Starts an update to a release that never answers, and kills it while it waits. */
async function killedWaiting(live: LiveCopy): Promise<void> {
  const [release, pid] = [live.currentRelease(), live.servicePid()];
  live.commit('silent');
  const update = live.start('update');
  await vi.waitFor(() => {
    expect(live.currentRelease()).not.toBe(release);
    expect(live.servicePid()).not.toBe(pid);
  }, 20_000);
  update.killHard();
  await update.done;
}

/** Kills an update, with all it started, once something in it waits. */
async function killedWhenHeld(live: LiveCopy, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const update = live.start('update', [], env);
  await live.held();
  update.killHard();
  await update.done;
}

/** Runs an update whose build fails, and gives its output. */
async function failingUpdate(live: LiveCopy): Promise<string> {
  live.commit('broken', { build: FAILS });
  const { code, output } = await live.run('update', [], soon);
  expect(code, output).toBe(1);
  expect(output).toContain('update: build failed');
  return output;
}

describe('After an update was killed', { timeout: 60_000 }, () => {
  it.each(['the update', 'the update and the service'])(
    'while a release that never answers started, a failing one puts the last working release back (%s killed)',
    async (killed) => {
      const live = await running();
      const before = untouched(live);
      await killedWaiting(live);
      if (killed !== 'the update') process.kill(live.servicePid(), 'SIGKILL');

      const output = await failingUpdate(live);

      expect(output).toContain(`still on ${live.first}`);
      expect(await live.answer()).toBe('first');
      expect(live.currentRelease()).toBe(before.release);
      expect(live.releases()).toEqual(expect.arrayContaining(before.releases));

      const next = live.commit('next');
      expect((await live.run('update')).code).toBe(0);
      expect(await live.answer()).toBe('next');
      expect(live.releases()).toEqual([...before.releases, expect.stringContaining(next.slice(0, 12))]);
    },
  );

  it('between the switch and the restart, a failing one leaves the running release and its folder', async () => {
    const live = await running();
    const before = untouched(live);
    const second = live.commit('second');
    await killedWhenHeld(live, { LIVE_TEST_HOLD_RESTART: second.slice(0, 12) });

    const output = await failingUpdate(live);

    expect(output).toContain(`still on ${live.first}`);
    expect(live.servicePid()).toBe(before.pid);
    expect(live.currentRelease()).toBe(before.release);
    expect(await live.answer()).toBe('first');
  });

  it('while it was going back, a failing one finishes that', async () => {
    const live = await running();
    const before = untouched(live);
    live.commit('silent');
    await killedWhenHeld(live, { ...soon, LIVE_TEST_HOLD_RESTART: live.first.slice(0, 12) });
    expect(await live.answer()).toBeNull();

    const output = await failingUpdate(live);

    expect(output).toContain(`still on ${live.first}`);
    expect(live.currentRelease()).toBe(before.release);
    expect(await live.answer()).toBe('first');
  });

  it('just after the new release answered, a failing one stays on that', async () => {
    const live = await running();
    const old = live.currentRelease()!;
    const second = live.commit('second');
    expect((await live.run('update')).code).toBe(0);
    // Where a kill leaves it before the answer is noted.
    link(live, 'answered', old);

    const output = await failingUpdate(live);

    expect(output).toContain(`still on ${second}`);
    expect(await live.answer()).toBe('second');
  });

  it('alone, its step ends too, and the next one waits for that', async () => {
    const live = await running();
    live.commit('second', { build: HANGS });
    const update = live.start('update');
    await live.hanging();
    update.signal('SIGKILL');
    await update.done;

    live.commit('third');
    const { output } = await live.run('update');
    expect(output.includes('another install or update is running') || live.leftRunning().length === 0, output).toBe(true);
    await vi.waitFor(() => expect(live.leftRunning()).toEqual([]), 20_000);
    await vi.waitFor(async () => expect((await live.run('update')).code).toBe(0), { timeout: 20_000, interval: 200 });
    expect(await live.answer()).toBe('third');
  });

  it('during the first update ever, a failing one leaves nothing running and says so', async () => {
    const live = await installed();
    await killedWaiting(live);

    const output = await failingUpdate(live);

    expect(output).toContain('No release is installed yet');
    expect(live.serviceIsRunning()).toBe(false);
    expect(live.currentRelease()).toBeNull();
  });

  it('during the checkout, a failing one and then one to the same commit work', async () => {
    const live = await running();
    const second = live.commit('second');
    live.holdCheckout();
    await killedWhenHeld(live);
    live.letCheckoutGo();
    await failingUpdate(live);

    const { code, output } = await live.run('update', ['--ref', second]);

    expect(code, output).toBe(0);
    expect(await live.answer()).toBe('second');
  });

  it("during the fetch, git's own lock files don't stop the next one", async () => {
    const live = await running();
    live.commit('second');
    // What a git killed while it writes these refs leaves behind.
    for (const file of ['refs/remotes/origin/main.lock', 'packed-refs.lock']) {
      writeFileSync(join(live.dir, 'repo/.git', file), '');
    }

    const { code, output } = await live.run('update');

    expect(code, output).toBe(0);
    expect(await live.answer()).toBe('second');
  });
});

describe('A failing update while the service is stopped', { timeout: 60_000 }, () => {
  it.each([
    ['says that nothing runs', true],
    ['keeps the release to start, though nothing says that it ever answered', false],
  ])('%s', async (_, noted) => {
    const live = await running();
    const { release } = untouched(live);
    process.kill(live.servicePid(), 'SIGKILL');
    if (!noted) rmSync(join(live.dir, 'answered'));

    const output = await failingUpdate(live);

    expect(output).toContain(`its release is still ${live.first}, but the service isn't running it`);
    expect(live.currentRelease()).toBe(release);
  });
});

/** Points one of the live folder's links at a release. */
function link(live: LiveCopy, name: string, release: string): void {
  rmSync(join(live.dir, name));
  symlinkSync(release, join(live.dir, name));
}
