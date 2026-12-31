// The page as it is published (`pnpm build:live`): what it takes to build it, and what is, and
// must not be, in its files.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MADE_UP } from '../src/sheet/made-up.ts';
import { ACCOUNT, SHEET_ID } from './google-stand-in.ts';
import { buildLivePage, MADE_UP_PROJECT, runBuild } from './page-build.ts';

let dir: string;
let files: string[];
const text = (name: string) => readFileSync(join(dir, name), 'utf8');
/** All that isn't a picture, as one text. */
const everything = () => files.filter((f) => extname(f) !== '.png').map(text).join('\n');

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'poker-logger-build-'));
  buildLivePage(dir);
  files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('The settings', () => {
  it.each(Object.keys(MADE_UP_PROJECT).flatMap((name) => [[name, undefined], [name, ''], [name, ' ']] as const))(
    'are needed: without %s (%j) nothing is built, and it is named',
    (name, value) => {
      const out = join(dir, 'refused');
      const { status, output } = runBuild(out, { [name]: value });
      expect(status).toBe(1);
      expect(output).toContain(name);
      expect(existsSync(out)).toBe(false);
    },
  );

  it('are in the page', () => {
    for (const value of Object.values(MADE_UP_PROJECT)) expect(everything()).toContain(JSON.stringify(value));
  });
});

describe('The files', () => {
  it('are the site itself, with no source map and nothing that Pages would leave out', () => {
    expect(files.map((f) => f.replace(/-[A-Z0-9]{8}\./, '-HASH.'))).toEqual([
      '3rdpartylicenses.txt',
      'icon-192.png',
      'icon-512.png',
      'index.html',
      'main-HASH.js',
      'manifest.webmanifest',
      'styles-HASH.css',
      'sw.js',
    ]);
    expect(everything()).not.toContain('sourceMappingURL');
  });

  it('name each other by relative addresses, so they work in any folder', () => {
    const named = [...text('index.html').matchAll(/(?:src|href)="([^"]*)"/g)].map((m) => m[1]!);
    expect(named).toHaveLength(4);
    for (const name of named) expect(files).toContain(name);
  });

  it('hold no made-up data and no sheet ID', () => {
    const all = everything();
    for (const [date] of [...MADE_UP.sessions!, ...MADE_UP.transfers!]) expect(all).not.toContain(date);
    // What only src/sheet/fake.ts says, minified or not.
    for (const words of ['the fake sheet has no row', 'putRows', 'leaveNextOpen', 'repeatLastWrite', 'unknown-and-written']) {
      expect(readFileSync(new URL('../src/sheet/fake.ts', import.meta.url), 'utf8')).toContain(words);
      expect(all).not.toContain(words);
    }
    for (const id of [SHEET_ID, ACCOUNT]) expect(all).not.toContain(id);
    // A sheet's ID is 44 letters, digits, - and _, and begins with a 1.
    expect(all.match(/\b1[\w-]{43}\b/g)).toBeNull();
  });

  it('name no address but Google’s, and those that nothing is asked of', () => {
    const addresses = new Set(everything().match(/\b(?:https?|wss?):\/\/[\w.*-]+[\w./*-]*/g));
    expect([...addresses].sort()).toEqual(
      [
        // Google's: its two scripts, the sheet, the permission's name, and the page's policy.
        'https://accounts.google.com/gsi/client',
        'https://apis.google.com/js/api.js',
        'https://sheets.googleapis.com/v4/spreadsheets/',
        'https://www.googleapis.com/auth/drive.file',
        'https://accounts.google.com',
        'https://accounts.google.com/gsi/',
        'https://apis.google.com',
        'https://docs.google.com',
        'https://sheets.googleapis.com',
        'https://*.gstatic.com',
        // The names of XML namespaces.
        'http://www.w3.org/1998/Math/MathML',
        'http://www.w3.org/1999/xhtml',
        'http://www.w3.org/1999/xlink',
        'http://www.w3.org/2000/svg',
        'http://www.w3.org/2000/xmlns/',
        'http://www.w3.org/XML/1998/namespace',
        // Angular's links to its docs, in its error messages.
        'https://angular.dev/best-practices/security',
        // The licence links in 3rdpartylicenses.txt.
        'http://www.apache.org/licenses/',
        'http://www.apache.org/licenses/LICENSE-2.0',
        'https://angular.dev/license',
      ].sort(),
    );
  });

  it('have a policy that lets scripts run only from the page and Google, and nothing go anywhere else', () => {
    const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(text('index.html'))![1]!;
    const rules = Object.fromEntries(policy.split('; ').map((rule) => [rule.split(' ')[0], rule.split(' ').slice(1)]));
    expect(rules).toMatchObject({
      'default-src': ["'none'"],
      'script-src': ["'self'", 'https://accounts.google.com/gsi/client', 'https://apis.google.com'],
      'connect-src': ["'self'", 'https://sheets.googleapis.com', 'https://accounts.google.com/gsi/'],
    });
  });
});
