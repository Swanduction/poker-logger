// Layout checks shared by the browser tests.
import type { Page } from '@playwright/test';

/**
 * How many pixels wider than the screen the page is; 0 when nothing scrolls sideways.
 * Measured against the size the test set, because on a phone `window.innerWidth` grows
 * with content that is too wide.
 */
export async function sidewaysOverflow(page: Page): Promise<number> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  return Math.max(0, width - page.viewportSize()!.width);
}
