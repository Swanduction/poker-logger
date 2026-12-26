// scripts/live/update when it is interrupted, or started while another runs, on a
// throwaway live copy (tests/live-harness.ts).
import { describe, expect, it, vi } from 'vitest';
import { HANGS, running, untouched } from './live-harness.ts';

describe('An update that is interrupted', { timeout: 60_000 }, () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'by %s during the build leaves no process and the old release running; the next one succeeds',
    async (signal) => {
      const live = await running();
      const before = untouched(live);
      live.commit('second', { build: HANGS });
      const update = live.start('update');
      await live.hanging();

      update.signal(signal);

      const { code, output } = await update.done;
      expect(code, output).toBe(130);
      expect(live.leftRunning()).toEqual([]);
      expect(untouched(live)).toEqual(before);
      expect(await live.answer()).toBe('first');

      live.commit('third');
      expect((await live.run('update')).code).toBe(0);
      expect(await live.answer()).toBe('third');
    },
  );

  it('after the switch goes back to the old release, even when interrupted again', async () => {
    const live = await running();
    const before = live.currentRelease();
    live.commit('silent');
    const update = live.start('update');
    await vi.waitFor(() => expect(live.currentRelease()).not.toBe(before), 20_000);

    update.signal('SIGINT');
    await vi.waitFor(() => expect(live.currentRelease()).toBe(before), 20_000);
    update.signal('SIGINT');

    const { code, output } = await update.done;
    expect(code, output).toBe(130);
    expect(output).toContain(`Went back to the previous release, ${live.first}, and it answers.`);
    expect(await live.answer()).toBe('first');
  });

  it('refuses a second update at once while the first runs', async () => {
    const live = await running();
    live.commit('second', { build: HANGS });
    const first = live.start('update');
    await live.hanging();

    const began = Date.now();
    const { code, output } = await live.run('update');

    expect(code, output).toBe(1);
    expect(output).toContain('another install or update is running');
    expect(Date.now() - began).toBeLessThan(3000);
    first.signal('SIGINT');
    expect((await first.done).code).toBe(130);
  });
});
