// The spec's main path (#1), at the size of the player's phone: view the figures, add a
// Session, have one fail to save, and retry it.
import { cells, figure, open } from './reading.ts';
import { expect, test } from './serve.ts';

test.use({
  seed: {
    sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]],
    transfers: [['2026-01-01', 1000]],
  },
});

test('View, add, fail to save, retry', async ({ page, app }) => {
  await page.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
  const add = async (hours: string, how: 'Won' | 'Lost', result: string) => {
    await page.getByRole('link', { name: 'Add Session' }).click();
    await page.getByRole('textbox', { name: 'Hours' }).fill(hours);
    await page.getByRole('radio', { name: how }).check();
    await page.getByRole('textbox', { name: 'Result' }).fill(result);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
  };

  await page.goto('/');
  await expect(figure(page, 'Profit')).toHaveText('$300');
  await expect(figure(page, 'Bankroll')).toHaveText('$1,300');

  await add('4.5', 'Lost', '150');
  await expect(page.getByRole('status').filter({ hasText: 'Saved:' })).toContainText('Saved: Dec 26, 2026, 4.5 hours, −$150');
  await expect(figure(page, 'Profit')).toHaveText('$150');

  await app.stop();
  await add('2', 'Won', '80');
  const kept = page.getByRole('region', { name: 'Kept on this phone' });
  await expect(kept).toContainText('Dec 26, 2026, 2 hours, $80');
  await expect(figure(page, 'Profit')).toHaveText('$150');

  await app.start();
  await kept.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved:' })).toContainText('Saved: Dec 26, 2026, 2 hours, $80');
  await expect(kept).toBeHidden();
  await expect(figure(page, 'Profit')).toHaveText('$230');
  await open(page, 'Sessions');
  expect((await cells(page.getByRole('table', { name: 'Sessions' }))).slice(0, 2)).toEqual([
    ['Dec 26, 2026', '2', '$80'],
    ['Dec 26, 2026', '4.5', '−$150'],
  ]);
  expect(app.sheet.rows('sessions')).toHaveLength(4);
});
