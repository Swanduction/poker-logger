// The sheet module runs in a browser: nothing under src/sheet/ imports anything from outside
// that folder, so no Node module and no package. That it uses no global only Node has is
// `pnpm typecheck`'s to say (src/sheet/tsconfig.json); that it works there, e2e/sheet.spec.ts's.
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const FOLDER = fileURLToPath(new URL('../src/sheet/', import.meta.url));

/** What a module imports or exports from, `import()` included; its comments are left out. */
const importsOf = (code: string): string[] =>
  [...code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*(['"`])(.*?)\1/g)].map((m) => m[2]!);

it('imports only its own files', () => {
  const files = readdirSync(FOLDER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  expect(files).toContain('google-api.ts');

  const found = files.flatMap((file) =>
    importsOf(stripTypeScriptTypes(readFileSync(join(FOLDER, file), 'utf8'))).map((from) => `${file}: ${from}`),
  );

  expect(found).toContain('google.ts: ./google-api.ts');
  expect(found.filter((line) => !/: \.\/[\w-]+\.ts$/.test(line))).toEqual([]);
});

it('sees every way to import, and no comment', () => {
  expect(importsOf(`/** from 'x' */\n  // import 'y'\nlet a;`)).toEqual([]);
  expect(importsOf(`import 'a'; import x from "b"; import {\n  y,\n} from 'c'; export * from 'd'; await import('e');`)).toEqual([...'abcde']);
});
