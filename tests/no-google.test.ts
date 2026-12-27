// The default test run never calls Google: that is `pnpm test:google`'s, which needs the
// player's key and writes to their test copy.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { tempDir } from './temp-dir.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const VITEST = join(REPO, 'node_modules/vitest/vitest.mjs');

it('lets no connection out to Google', async () => {
  const refused = 'a fast test may not connect to sheets.googleapis.com';
  await expect(fetch('https://sheets.googleapis.com/')).rejects.toMatchObject({ cause: { message: refused } });
  await expect(
    new Promise((resolve, reject) => request('https://sheets.googleapis.com/', resolve).on('error', reject).end()),
  ).rejects.toThrow(refused);
});

it('leaves the tests on the copy out of the default run and of scripts/check', () => {
  const files = execFileSync(process.execPath, [VITEST, 'list', '--filesOnly'], { cwd: REPO, encoding: 'utf8' });
  expect(files).toContain('tests/no-google.test.ts');
  expect(files).not.toContain('tests/google/');

  const steps = readdirSync(join(REPO, 'scripts/check.d'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const file of [join(REPO, 'scripts/check'), ...steps.map((f) => join(f.parentPath, f.name))]) {
    expect(readFileSync(file, 'utf8'), file).not.toMatch(/test:google|vitest\.google/);
  }
});

it('prints no value from the copy when one of its tests fails', () => {
  const dir = tempDir();
  writeFileSync(
    join(dir, 'spill.test.js'),
    `const safe = (name) => Object.assign(new Error('row 12, hours'), { name });
     describe('suite', () => {
       it('compares', () => { console.log('logged 424242'); expect([{ resultCents: 424242 }]).toEqual([{ resultCents: 1 }]); });
       it('is safe', () => { throw safe('SafeError'); });
       it('throws', () => { throw new Error('424242'); });
     });
     describe('hook', () => { beforeAll(() => { throw new Error('424242'); }); it('never runs', () => {}); });
     Promise.reject(new Error('424242'));`,
  );
  let output = '';
  try {
    execFileSync(
      process.execPath,
      [VITEST, 'run', '--globals', `--root=${dir}`, `--reporter=${join(REPO, 'tests/google/reporter.ts')}`],
      { cwd: REPO, encoding: 'utf8', stdio: 'pipe' },
    );
  } catch (err) {
    const { stdout, stderr } = err as { stdout: string; stderr: string };
    output = stdout + stderr;
  }

  expect(output).toContain('suite > compares');
  expect(output).toContain('SafeError');
  expect(output).toContain('row 12, hours');
  expect(output).toContain('failed outside a test');
  expect(output).toContain('3 failed');
  expect(output).not.toContain('424242');
});
