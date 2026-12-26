// scripts/live/update when the fetch, setup or build fails or hangs, on a throwaway live
// copy (tests/live-harness.ts).
import { describe, expect, it } from 'vitest';
import { FAILS, HANGS, running, untouched, type LiveCopy } from './live-harness.ts';

describe('A step that goes wrong', { timeout: 60_000 }, () => {
  const steps = ['fetch', 'setup', 'build'] as const;
  const breakStep = (live: LiveCopy, step: (typeof steps)[number], script: string) => {
    if (step === 'fetch') live.replaceFetch(script);
    else live.commit('second', { [step]: script });
  };

  it.each(steps)('leaves the running release untouched when %s fails', async (step) => {
    const live = await running();
    const before = untouched(live);
    breakStep(live, step, FAILS);

    const { code, output } = await live.run('update');

    expect(code, output).toBe(1);
    expect(output).toContain(`update: ${step} failed`);
    expect(output).toContain(`still on ${live.first}`);
    expect(untouched(live)).toEqual(before);
    expect(await live.answer()).toBe('first');
  });

  it.each(steps)('stops %s at its time limit, with everything it started', async (step) => {
    const live = await running();
    const before = untouched(live);
    breakStep(live, step, HANGS);

    const { code, output } = await live.run('update', [], {
      [`POKER_LOGGER_LIVE_${step.toUpperCase()}_SECONDS`]: '2',
    });

    expect(code, output).toBe(1);
    expect(output).toContain(`update: ${step} took longer than 2 seconds`);
    expect(live.leftRunning()).toEqual([]);
    expect(untouched(live)).toEqual(before);
    expect(await live.answer()).toBe('first');
  });

  it('keeps the running release and the one before it', async () => {
    const live = await running();
    live.commit('second');
    await live.run('update');
    const before = untouched(live);
    expect(before.releases).toHaveLength(2);
    live.commit('third', { build: FAILS });

    expect((await live.run('update')).code).toBe(1);

    expect(untouched(live)).toEqual(before);
  });

  it('says so when --ref names nothing on the remote', async () => {
    const live = await running();
    const before = untouched(live);
    const { code, output } = await live.run('update', ['--ref', 'unpushed']);
    expect(code, output).toBe(1);
    expect(output).toContain('there is no unpushed on the remote');
    expect(untouched(live)).toEqual(before);
  });
});
