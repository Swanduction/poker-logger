// scripts/live/update after an earlier one was killed outright (kill -9, or WSL shut
// down), which leaves it no chance to undo anything. On a throwaway live copy
// (tests/live-harness.ts).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FAILS, installed, running, untouched, type LiveCopy } from './live-harness.ts';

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
    const update = live.start('update', [], { LIVE_TEST_HOLD_RESTART: second.slice(0, 12) });
    await live.held();
    update.killHard();
    await update.done;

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
    const update = live.start('update', [], { ...soon, LIVE_TEST_HOLD_RESTART: live.first.slice(0, 12) });
    await live.held();
    update.killHard();
    await update.done;
    expect(await live.answer()).toBeNull();

    const output = await failingUpdate(live);

    expect(output).toContain(`still on ${live.first}`);
    expect(live.currentRelease()).toBe(before.release);
    expect(await live.answer()).toBe('first');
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
    const update = live.start('update');
    await live.held();
    update.killHard();
    await update.done;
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
