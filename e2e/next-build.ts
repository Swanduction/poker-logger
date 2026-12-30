// Another build of the page, as after an update of the app, for `app.start({ pageDir })`.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILT_PAGE_DIR } from '../src/server/server.ts';

/** Runs `use` with a copy of the build whose index.html `edit` has changed; it is removed afterwards. */
export async function withNextBuild(
  edit: (index: string, dir: string) => string,
  use: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'poker-logger-e2e-'));
  try {
    cpSync(BUILT_PAGE_DIR, dir, { recursive: true });
    const index = join(dir, 'index.html');
    writeFileSync(index, edit(readFileSync(index, 'utf8'), dir));
    await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const titled = (index: string, title: string): string => index.replace(/<title>.*<\/title>/, `<title>${title}</title>`);

/** As a real build whose code differs: the page names its main script by another name, `main-<name>.js`. */
export function renamedScript(index: string, dir: string, name: string): string {
  const script = /src="(main-\w+\.js)"/.exec(index)![1]!;
  cpSync(join(dir, script), join(dir, `main-${name}.js`));
  rmSync(join(dir, script));
  return index.replace(script, `main-${name}.js`);
}
