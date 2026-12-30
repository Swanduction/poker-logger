// The sheet module as it is, in a real browser, with a stand-in for Google: its files are
// served with their types stripped, with no build in between.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { expect, test } from '@playwright/test';
import type { createGoogleSheet } from '../src/sheet/google.ts';
import { createStandIn, entered, SHEET_ID } from '../tests/google-stand-in.ts';

const HERE = 'http://sheet.test';

test('A read, an add and an edit run in the browser', async ({ page }) => {
  const standIn = createStandIn([['2025-01-03', 4, 200]], [['2025-01-01', 1000]]);
  const faults: string[] = [];
  page.on('pageerror', (err) => faults.push(String(err)));
  await page.route(`${HERE}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Sheet</title>' });
    if (!/^\/src\/sheet\/[\w-]+\.ts$/.test(pathname)) return route.fulfill({ status: 404 });
    const code = stripTypeScriptTypes(readFileSync(new URL(`..${pathname}`, import.meta.url), 'utf8'));
    return route.fulfill({ contentType: 'text/javascript', body: code });
  });
  await page.route('https://sheets.googleapis.com/**', async (route) => {
    const request = route.request();
    const answer = await standIn.fetch(request.url(), { method: request.method(), body: request.postData() });
    await route.fulfill({
      status: answer.status,
      headers: { 'access-control-allow-origin': HERE, 'content-type': 'application/json' },
      body: await answer.text(),
    });
  });
  await page.goto(HERE);

  const got = await page.evaluate(
    async ({ module, sheetId }) => {
      const { createGoogleSheet: create } = (await import(module)) as { createGoogleSheet: typeof createGoogleSheet };
      const sheet = create({ sheetId, tokens: { token: async () => 'made-up-token', refused: () => {} } });
      const was = { date: '2025-01-03', hours: 4, resultCents: 20000 };
      return {
        before: (await sheet.read()).sessions,
        added: await sheet.addSession({ date: '2025-01-05', hours: 4.5, resultCents: -12345 }, { marker: 41 }),
        edited: await sheet.editSession(2, was, { ...was, hours: 5 }, { marker: 42, forget: [41] }),
        landed: await sheet.landed([41, 42]),
      };
    },
    { module: `${HERE}/src/sheet/google.ts`, sheetId: SHEET_ID },
  );

  expect(got).toEqual({
    before: [{ row: 2, date: '2025-01-03', hours: 4, resultCents: 20000 }],
    added: { kind: 'added', added: { row: 3, date: '2025-01-05', hours: 4.5, resultCents: -12345 } },
    edited: { kind: 'edited', edited: { row: 2, date: '2025-01-03', hours: 5, resultCents: 20000 } },
    landed: [42],
  });
  expect([entered(standIn, 0, 2, 3), entered(standIn, 0, 3, 3)]).toEqual([[45660, 5, 200], [45662, 4.5, -123.45]]);
  expect(faults).toEqual([]);
});
