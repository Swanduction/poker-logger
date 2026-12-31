// The phone's database, when an app that knows more of it opens one that an earlier app made.
import { button, field, figure } from './reading.ts';
import { expect, test } from './serve.ts';

test.use({ seed: { sessions: [['2026-01-10', 4, 200]] } });

test('A database of version 1 keeps its Try and its figures through the upgrade', async ({ page, app }) => {
  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('$200');
  await app.stop();
  await page.getByRole('link', { name: 'Add Transfer' }).click();
  await page.getByRole('radio', { name: 'Money in' }).check();
  await field(page, 'Amount').fill('50');
  await button(page, 'Save').click();
  const kept = page.getByRole('region', { name: 'Kept on this phone' });
  await expect(kept).toContainText('$50');
  await app.start();

  // The same records, in a database as version 1 made it.
  await page.goto('/icon-192.png');
  const moved = await page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const STORES = ['tries', 'figures'];
    const now = await done(indexedDB.open('poker-logger'));
    const records = await Promise.all(
      STORES.map(async (name) => {
        const store = now.transaction(name).objectStore(name);
        return { name, keys: await done(store.getAllKeys()), values: await done(store.getAll()) };
      }),
    );
    now.close();
    await done(indexedDB.deleteDatabase('poker-logger'));
    const opening = indexedDB.open('poker-logger', 1);
    opening.onupgradeneeded = () => STORES.forEach((name) => opening.result.createObjectStore(name));
    const old = await done(opening);
    const writing = old.transaction(STORES, 'readwrite');
    for (const { name, keys, values } of records) values.forEach((value, i) => writing.objectStore(name).put(value, keys[i]));
    await new Promise((resolve) => (writing.oncomplete = resolve));
    old.close();
    return records.map(({ keys }) => keys.length);
  });
  expect(moved).toEqual([1, 1]);

  app.answer502('/api'); // so that the figures can only be the kept ones
  await page.goto('/');
  await expect(kept).toContainText('$50');
  await expect(figure(page, 'Profit')).toHaveText('$200');
  expect(
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const asked = indexedDB.open('poker-logger');
          asked.onsuccess = () => resolve([asked.result.version, [...asked.result.objectStoreNames]]);
        }),
    ),
  ).toEqual([2, ['figures', 'save-order', 'sign-in', 'tries']]);
});
