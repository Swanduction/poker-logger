// The reporter of `pnpm test:google`. The tests run on a copy of the player's real
// results, and a failed comparison quotes both sides, so vitest's own reporters would
// print them. This one gives a failure's title and place, and its message only when that
// can't hold a value from the sheet: a SafeError's or a SheetError's.
import { relative } from 'node:path';
import type { Reporter, TestCase } from 'vitest/node';

const SAFE = new Set(['SafeError', 'SheetError']);
/** What a line the tests print must start with to be shown. */
export const SHOWN = 'copy: ';

interface Failure {
  name?: string;
  message?: string;
  stacks?: { file: string; line: number }[];
}

export default class ValueFreeReporter implements Reporter {
  #counts: Record<string, number> = {};

  onTestCaseResult(test: TestCase): void {
    const { state, errors = [] } = test.result();
    this.#counts[state] = (this.#counts[state] ?? 0) + 1;
    const seconds = ((test.diagnostic()?.duration ?? 0) / 1000).toFixed(1);
    this.#print(`${state.padEnd(7)} ${test.fullName} (${seconds} s)`);
    for (const err of errors) this.#print(`        ${describe(err)}`);
  }

  onUserConsoleLog({ content }: { content: string }): void {
    for (const line of content.split('\n')) if (line.startsWith(SHOWN)) this.#print(line);
  }

  onTestRunEnd(modules: Parameters<NonNullable<Reporter['onTestRunEnd']>>[0], unhandled: readonly Failure[]): void {
    const outside = modules.flatMap((m) => [
      ...m.errors(),
      ...[...m.children.allSuites()].flatMap((suite) => suite.errors()),
    ]);
    for (const err of [...outside, ...unhandled]) this.#print(`failed outside a test: ${describe(err)}`);
    this.#print(Object.entries(this.#counts).map(([state, count]) => `${count} ${state}`).join(', ') || 'no test ran');
  }

  #print(line: string): void {
    process.stdout.write(`${line}\n`);
  }
}

function describe(err: Failure): string {
  const [at] = err.stacks ?? [];
  const place = at ? ` at ${relative(process.cwd(), at.file)}:${at.line}` : '';
  const said = SAFE.has(err.name ?? '') ? err.message : 'its message may quote the sheet, so it is not shown';
  return `${err.name ?? 'Error'}${place}: ${said}`;
}
