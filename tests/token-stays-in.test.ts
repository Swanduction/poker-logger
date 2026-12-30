// The token stays in src/web/sign-in.ts. It leaves that file in two ways: to Google's picker, and
// as the TokenSource that goes to createGoogleSheet. These read the page's code; that no secret
// is ever shown is e2e/sign-in.spec.ts's to say.
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('../src/web/', import.meta.url));

/** The page's own code by file, without types and comments. */
const code = Object.fromEntries(
  readdirSync(WEB)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => {
      const source = readFileSync(join(WEB, name), 'utf8');
      // The compiler's decorators and template strings are left as they are.
      return [name, source.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, '')];
    }),
);
const filesWith = (what: RegExp) => Object.keys(code).filter((name) => what.test(code[name]!));

it('only sign-in.ts opens the store it is kept in, which database.ts lists', () => {
  expect(filesWith(/['"`]sign-in['"`]/)).toEqual(['database.ts', 'sign-in.ts']);
  expect(code['database.ts']!.match(/['"`]sign-in['"`]/g)).toHaveLength(1);
  expect(code['database.ts']).toMatch(/const STORES = \[[^\]]*'sign-in'[^\]]*\]/);
  // Nobody opens a store by a name worked out on the way, nor the database by hand.
  for (const [name, text] of Object.entries(code)) {
    if (name === 'database.ts') continue;
    expect(text, name).not.toMatch(/indexedDB|inStore\((?!\s*['"`])/);
  }
});

it('only the file that opens the sheet takes the source of tokens, and only passes it on', () => {
  const opensSheet = filesWith(/createGoogleSheet\(/);
  expect(opensSheet).toEqual(['sheet-results.ts']);
  expect(filesWith(/\.tokens\b|\btokens\b\s*[}:,]/)).toEqual([...opensSheet, 'sign-in.ts']);
  const [file] = opensSheet;
  expect(code[file!]!.match(/tokens/g)).toHaveLength(2);
  expect(code[file!]).toMatch(/createGoogleSheet\(\{[^}]*\btokens: this\.#signIn\.tokens\b[^}]*\}\)/);
  expect(filesWith(/TokenSource|access_token|setOAuthToken/)).toEqual(['google-scripts.ts', 'sign-in.ts']);
  // Which has only the types of what Google's scripts take and give.
  expect(stripTypeScriptTypes(code['google-scripts.ts']!, { mode: 'transform' })).not.toMatch(/access_token|setOAuthToken/);
});

it('what sign-in.ts shows of itself says only whether there is a sign-in and which sheet is picked', () => {
  const text = code['sign-in.ts']!;
  expect([...text.matchAll(/^export (?:\w+ )*?(\w+)(?= [{=(]|[({])/gm)].map((m) => m[1])).toEqual(['SignIn']);
  const members = text.slice(text.indexOf('export class SignIn {'), text.indexOf('\n}\n', text.indexOf('export class SignIn {')));
  const open = [...members.matchAll(/^  (?:readonly |async )?(?!readonly |async )([a-zA-Z]\w*)[ :(=]/gm)].map((m) => m[1]);
  expect(open).toEqual(['known', 'usable', 'sheet', 'picking', 'unkept', 'message', 'onChanged', 'constructor', 'loadScripts', 'refresh', 'renew', 'pick', 'closePicker', 'tokens']);
});
