// Moving about the page, filling its forms and reading what it shows, shared by the browser
// tests.
import { expect, type Locator, type Page } from '@playwright/test';
import type { App } from './serve.ts';

/** Late in the evening of 26 December 2026 in Denver, when it is already the 27th in UTC. */
export const LATE_EVENING = new Date('2026-12-27T05:30:00Z');

/** The value beside a figure's label. */
export const figure = (page: Page, label: string): Locator =>
  page.locator('dl > div').filter({ has: page.locator('dt').getByText(label, { exact: true }) }).locator('dd');

/** What is under the header and the views' links. */
export const main = (page: Page): Locator => page.getByRole('main');

/** Opens a view by its link. */
export const open = (page: Page, view: string): Promise<void> =>
  page.getByRole('navigation').getByRole('link', { name: view }).click();

/** The text of each cell of a table, by row, without its header. */
export const cells = async (table: Locator): Promise<string[][]> => {
  await expect(table).toBeVisible();
  const rows = await table.locator('tbody tr').all();
  return Promise.all(rows.map((row) => row.getByRole('cell').allInnerTexts()));
};

export const button = (within: Page | Locator, name: string): Locator => within.getByRole('button', { name, exact: true });
export const field = (page: Page, name: string): Locator => page.getByRole('textbox', { name });

/** Taps a Period; `Custom` opens the form for its dates. */
export const choose = (page: Page, period: string): Promise<void> =>
  page.getByRole('group', { name: 'Period' }).getByRole('button', { name: period }).click();

/** The page's word that a save landed. */
export const saved = (page: Page): Locator => page.getByRole('status').filter({ hasText: 'Saved:' });

/** Opens the form for a new Session, whose date is today, and fills in the rest. */
export async function fillSession(page: Page, hours: string, how: 'Won' | 'Lost', result: string): Promise<void> {
  await page.getByRole('link', { name: 'Add Session' }).click();
  await field(page, 'Hours').fill(hours);
  await page.getByRole('radio', { name: how }).check();
  await field(page, 'Result').fill(result);
}
/** The Session most tests add, and the page's words for it on LATE_EVENING. */
export const fillLost = (page: Page): Promise<void> => fillSession(page, '4.5', 'Lost', '150');
export const LOST = 'Dec 26, 2026, 4.5 hours, −$150';

/** Whether a request adds or edits. */
export const isWrite = ({ method }: { method: string }): boolean => method !== 'GET';
/** Whether a request loads the figures. */
export const isLoad = ({ method, url }: Request): boolean => !isWrite({ method }) && new URL(url).pathname.startsWith('/api');

/** Loads the figures afresh, as when the player comes back to the app. */
export const comeBack = (page: Page): Promise<unknown> =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

/** Changes these fields of everything the phone keeps in `store`, as another version of the app might have; undefined takes one out. */
export const changeStored = (page: Page, store: 'tries' | 'figures', fields: Record<string, unknown>): Promise<void> =>
  page.evaluate(
    ({ store, fields }) =>
      new Promise<void>((resolve, reject) => {
        const asked = indexedDB.open('poker-logger');
        asked.onerror = () => reject(asked.error);
        asked.onsuccess = () => {
          const transaction = asked.result.transaction(store, 'readwrite');
          transaction.objectStore(store).openCursor().onsuccess = ({ target }) => {
            const cursor = (target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cursor === null) return;
            const all = Object.entries({ ...cursor.value, ...fields });
            cursor.update(Object.fromEntries(all.filter(([, value]) => value !== undefined)));
            cursor.continue();
          };
          transaction.oncomplete = () => resolve(asked.result.close());
          transaction.onabort = () => reject(transaction.error);
        };
      }),
    { store, fields },
  );

/** The server starts again with the other kind of sheet, as after the switch to the player's own. The page isn't told. */
export async function switchTo(app: App, { madeUp }: { madeUp: boolean }): Promise<void> {
  await app.stop();
  Object.assign(app.sheet, { madeUp });
  await app.start();
}
