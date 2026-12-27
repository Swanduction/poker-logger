// Moving about the page and reading what it shows, shared by the browser tests.
import { expect, type Locator, type Page } from '@playwright/test';

/** The value beside a figure's label. */
export const figure = (page: Page, label: string): Locator =>
  page.locator('dl > div').filter({ has: page.locator('dt').getByText(label, { exact: true }) }).locator('dd');

/** Opens a view by its link. */
export const open = (page: Page, view: string): Promise<void> =>
  page.getByRole('navigation').getByRole('link', { name: view }).click();

/** The text of each cell of a table, by row, without its header. */
export const cells = async (table: Locator): Promise<string[][]> => {
  await expect(table).toBeVisible();
  const rows = await table.locator('tbody tr').all();
  return Promise.all(rows.map((row) => row.getByRole('cell').allInnerTexts()));
};
