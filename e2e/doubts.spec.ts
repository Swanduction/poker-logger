// A try to save whose outcome is unknown may be in the sheet. Whatever the player does
// next, the page must say so until something settles it: first the sequences that once
// went wrong, then generated ones.
import type { Page, Request } from '@playwright/test';
import { expect, test, type App } from './serve.ts';

test.use({
  seed: {
    sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]],
    transfers: [['2026-01-01', 1000]],
  },
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
  await page.goto('/');
  await expect(page.locator('dl')).toBeVisible();
});

const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const ADDED = 'Dec 26, 2026, 4.5 hours, −$150';

async function typeSession(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Add Session' }).click();
  await page.getByRole('textbox', { name: 'Hours' }).fill('4.5');
  await page.getByRole('radio', { name: 'Lost' }).check();
  await page.getByRole('textbox', { name: 'Result' }).fill('150');
}

/** Adds the Session with an unknown outcome, and leaves its form open. */
async function addInDoubt(page: Page, app: App, how: 'unknown-and-written' | 'unknown-and-not-written'): Promise<void> {
  await typeSession(page);
  app.sheet.failNext(how);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
}

const isWrite = ({ method }: { method: string }) => method !== 'GET';

test('A form closed while its retry has no answer leaves the doubt on the page', async ({ page, app }) => {
  await addInDoubt(page, app, 'unknown-and-written');
  app.leaveUnanswered(isWrite);
  await button(page, 'Save').click();
  await expect.poll(() => app.requests.filter(isWrite).length).toBe(2);
  await button(page, 'Close').click();
  await expect(page.locator('dl')).toBeVisible();
  await expect(main(page)).toContainText(`It may have been saved: ${ADDED}`);
});

test('A first try closed before its answer is shown as still saving', async ({ page, app }) => {
  await typeSession(page);
  const held = app.sheet.holdNext('write');
  await button(page, 'Save').click();
  await held.reached;
  await button(page, 'Close').click();
  await expect(main(page)).toContainText(`Still saving: ${ADDED}`);
  held.release();
  await expect(main(page)).toContainText(`Saved: ${ADDED}`);
  await expect(main(page)).not.toContainText('Still saving');
});

test('Another form with the same values does not say "Not saved" of an add in doubt', async ({ page, app }) => {
  await addInDoubt(page, app, 'unknown-and-written');
  await button(page, 'Cancel').click();
  await typeSession(page);
  app.sheet.failNext('did-not-happen', 'write');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('The sheet could not be reached.');
  await expect(main(page)).toContainText('It may have been saved.');
  await expect(main(page)).not.toContainText('Not saved');
});

test('Another form with the same values does not say "Not saved" of an edit in doubt', async ({ page, app }) => {
  const editRow3 = async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Sessions' }).click();
    await page.locator('a[href$="#edit-session-3"]').click();
    await page.getByRole('textbox', { name: 'Hours' }).fill('6');
  };
  await editRow3();
  app.sheet.failNext('unknown-and-not-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
  await button(page, 'Cancel').click();

  await editRow3();
  app.refuseAccess();
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('The server answered 403.');
  await expect(main(page)).not.toContainText('Not saved');

  app.answerNormally();
  app.sheet.changeRow('sessions', 3, ['2026-03-11', 1, 1]);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('this row of your sheet has changed');
  await expect(main(page)).toContainText('It may have been saved: Mar 10, 2026, 6 hours, $100');
  await expect(main(page)).not.toContainText('Not saved');
});

test('An add in doubt that is entered again and added is no longer in doubt', async ({ page, app }) => {
  await addInDoubt(page, app, 'unknown-and-not-written');
  await button(page, 'Cancel').click();
  await typeSession(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText(`Saved: ${ADDED}`);
  await expect(main(page)).not.toContainText('may have been saved');
});

const TRANSFER = 'Dec 26, 2026, $300';

async function typeTransfer(page: Page): Promise<void> {
  await page.getByRole('radio', { name: 'Money in' }).check();
  await page.getByRole('textbox', { name: 'Amount' }).fill('300');
}
const addTransfer = async (page: Page) => {
  await page.getByRole('link', { name: 'Add Transfer' }).click();
  await typeTransfer(page);
};
/** Opens the one Transfer and gives it the values that addTransfer adds. */
const editTransfer = async (page: Page) => {
  await page.getByRole('navigation').getByRole('link', { name: 'Transfers' }).click();
  await page.locator('a[href$="#edit-transfer-2"]').click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-26');
  await typeTransfer(page);
};
const notice = (page: Page, text: string) => page.locator('.notice').filter({ hasText: text });

test('A doubt cannot be dismissed while the same entry is being sent again', async ({ page, app }) => {
  await addTransfer(page);
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');

  app.sheet.changeRow('transfers', 3, [null, null]); // out of the way, so that the retry gets as far as failing
  app.sheet.failNext('did-not-happen', 'write');
  const held = app.sheet.holdNext('write');
  await button(page, 'Save').click();
  await held.reached;
  const doubt = notice(page, `It may have been saved: ${TRANSFER}`);
  await expect(doubt.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
  await button(page, 'Close').click();
  await expect(doubt.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
  held.release();
  await expect(notice(page, 'The sheet could not be reached.')).toContainText(`It may have been saved: ${TRANSFER}`);
  await expect(main(page)).not.toContainText('Not saved');
  await doubt.getByRole('button', { name: 'Dismiss' }).click();
  await expect(main(page)).not.toContainText('may have been saved');
});

for (const [how, rows, answer] of [
  ['added', [], `Saved: ${TRANSFER}`],
  ['matching', [['2026-12-26', 300]], 'Your sheet already has this Transfer'],
] as const) {
  test(`An add that is ${how} settles an edit to the same values`, async ({ page, app }) => {
    await editTransfer(page);
    app.sheet.failNext('unknown-and-not-written');
    await button(page, 'Save').click();
    await expect(main(page)).toContainText('It may have been saved.');
    await button(page, 'Cancel').click();
    app.sheet.putRows('transfers', rows);
    await addTransfer(page);
    await button(page, 'Save').click();
    await expect(main(page)).toContainText(answer);
    await expect(main(page)).not.toContainText('may have been saved');
  });
}

test('"Save anyway" searches nothing, so it does not settle an edit to the same values', async ({ page, app }) => {
  app.sheet.putRows('transfers', [['2026-12-26', 300]]);
  // An edit whose answer is late, and is lost once the add has been asked about.
  await editTransfer(page);
  app.sheet.failNext('unknown-and-written');
  const held = app.holdAnswers((request) => request.method === 'PUT');
  await button(page, 'Save').click();
  await expect.poll(() => held.length).toBe(1);
  await button(page, 'Close').click();
  await addTransfer(page);
  await button(page, 'Save').click();
  await expect(button(page, 'Save anyway')).toBeVisible();
  held[0]!.release();
  await expect(notice(page, `It may have been saved: ${TRANSFER}`)).toBeVisible();

  await button(page, 'Save anyway').click();
  await expect(main(page)).toContainText(`Saved: ${TRANSFER}`);
  await expect(notice(page, `It may have been saved: ${TRANSFER}`)).toBeVisible();
});

test('An add that searched the sheet before an edit was sent does not settle that edit', async ({ page, app }) => {
  await addTransfer(page);
  const held = app.holdAnswers((request) => request.method === 'POST');
  await button(page, 'Save').click();
  await expect.poll(() => held.length).toBe(1);
  await editTransfer(page);
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
  held[0]!.release();
  await expect(main(page)).toContainText(`Saved: ${TRANSFER}`);
  await button(page, 'Cancel').click();
  await expect(notice(page, `It may have been saved: ${TRANSFER}`)).toBeVisible();
});

test('An add that was not saved is kept, whatever becomes of an edit to the same values', async ({ page, app }) => {
  const leaveFailingAdd = async () => {
    await addTransfer(page);
    app.sheet.failNext('did-not-happen', 'write');
    const held = app.sheet.holdNext('write');
    await button(page, 'Save').click();
    await held.reached;
    await button(page, 'Close').click();
    held.release();
    await expect(notice(page, 'The sheet could not be reached.')).toBeVisible();
  };
  const link = page.getByRole('link', { name: 'Open the form' });

  // Saved by an edit after the add failed.
  await leaveFailingAdd();
  await editTransfer(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText(`Saved: ${TRANSFER}`);
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.getByRole('textbox', { name: 'Amount' })).toHaveValue('300');
  await button(page, 'Cancel').click();

  // In doubt by an edit before the add fails.
  app.sheet.changeRow('transfers', 2, ['2026-01-01', 1000]);
  await page.reload();
  await editTransfer(page);
  app.sheet.failNext('unknown-and-not-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
  await button(page, 'Cancel').click();
  await leaveFailingAdd();
  await expect(main(page)).not.toContainText('Not saved');
  await link.click();
  await expect(page.getByRole('textbox', { name: 'Amount' })).toHaveValue('300');
});

test('An add that is saved leaves an edit to the same values on its way, when it is being sent again', async ({ page, app }) => {
  await editTransfer(page);
  app.sheet.failNext('unknown-and-not-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
  app.leaveUnanswered(isWrite);
  await button(page, 'Save').click();
  await expect.poll(() => app.requests.filter(isWrite).length).toBe(2);
  app.answerNormally();
  await button(page, 'Close').click();

  await addTransfer(page);
  await button(page, 'Save').click();
  await expect(notice(page, `Saved: ${TRANSFER}`)).toBeVisible();
  await expect(notice(page, `Still saving: ${TRANSFER}`)).toBeVisible();
});

test('A match does not turn an edit that may have been saved into one that was not', async ({ page, app }) => {
  await editTransfer(page);
  app.sheet.failNext('unknown-and-written');
  const held = app.sheet.holdNext('write');
  await button(page, 'Save').click();
  await held.reached;
  await button(page, 'Close').click();
  held.release();
  await expect(notice(page, `It may have been saved: ${TRANSFER}`)).toBeVisible();

  await addTransfer(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('Your sheet already has this Transfer');
  await expect(main(page)).not.toContainText('may have been saved');
  await expect(main(page)).not.toContainText('Not saved');
});

test('A match leaves an edit in doubt that is being sent again, so its failure does not say "Not saved"', async ({ page, app }) => {
  await editTransfer(page);
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved.');
  // The second try fails for certain, which says nothing of the first.
  app.sheet.failNext('did-not-happen');
  const held = app.holdAnswers(isWrite);
  await button(page, 'Save').click();
  await expect.poll(() => held.length).toBe(1);
  app.answerNormally();
  await button(page, 'Close').click();

  await addTransfer(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('Your sheet already has this Transfer');
  const answered = page.waitForResponse((r) => r.request().method() !== 'GET');
  held[0]!.release();
  await answered;
  await expect(notice(page, `It may have been saved: ${TRANSFER}`).getByRole('button', { name: 'Dismiss' })).toBeEnabled();
  await expect(main(page)).not.toContainText('Not saved');
});

/** Pseudo-random numbers in [0, 1), the same for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The entry a write sends, in the page's words. The sequences use only these values. */
const DATES: Record<string, string> = {
  '2026-12-26': 'Dec 26, 2026',
  '2026-01-10': 'Jan 10, 2026',
  '2026-03-10': 'Mar 10, 2026',
  '2026-01-01': 'Jan 1, 2026',
};
const MONEY: Record<number, string> = {
  [-15000]: '−$150', 10000: '$100', 20000: '$200', 30000: '$300', 40000: '$400', 100000: '$1,000',
};
const WORDS = /\w{3} \d+, \d{4}, (?:\d+ hours, )?−?\$[\d,]+/;

interface Write {
  /** The address of the form it comes from. */
  address: string;
  words: string;
  /** The row it is for, or `add`. */
  row: string;
  addAnyway: boolean;
}
function sentBy(request: Request): Write {
  const body = request.postDataJSON();
  const { date, hours, resultCents, amountCents } = body.to ?? body;
  const words = [DATES[date], ...(hours === undefined ? [] : [`${hours} hours`]), MONEY[resultCents ?? amountCents]].join(', ');
  const kind = hours === undefined ? 'transfer' : 'session';
  const row = /\d+$/.exec(new URL(request.url()).pathname)?.[0];
  return {
    address: row === undefined ? `#add-${kind}` : `#edit-${kind}-${row}`,
    words,
    row: row ?? 'add',
    addAnyway: body.addAnyway === true,
  };
}

interface ModelTry {
  words: string;
  row: string;
  sending: boolean;
  unknown: boolean;
}

/** What the page ought to know, worked out from the requests, the answers and the taps alone. */
class Expected {
  /** Each try that may be in the sheet, or is on its way there. */
  tries: ModelTry[] = [];
  /** The words last sent from the form at each address. */
  readonly lastSent = new Map<string, string>();
  /** The adds that ended unsaved after their form was left, by address. */
  readonly kept = new Map<string, string>();
  /** The tries whose last answer said for certain that nothing was saved, by row and words. */
  readonly failed = new Set<string>();

  of({ words, row }: { words: string; row: string }): ModelTry | undefined {
    return this.tries.find((t) => t.words === words && t.row === row);
  }

  /** Gives what to do with the answer, `kind` being the server's word for it. */
  sent(write: Write): (kind: string | undefined, status: number, onScreen: boolean) => void {
    const { address, words, row } = write;
    this.lastSent.set(address, words);
    this.failed.delete(`${row}: ${words}`);
    // Only a doubt that stood when an add was sent is older than the add's search. Sending
    // or doubting again makes a new object, so one that has moved on since isn't among these.
    const before = this.tries.filter((t) => t.words === words && t.unknown);
    const change = (to: Partial<ModelTry>) => {
      const now = { words, row, sending: false, unknown: false, ...this.of(write), ...to };
      this.tries = [...this.tries.filter((t) => t !== this.of(write)), ...(now.sending || now.unknown ? [now] : [])];
    };
    change({ sending: true });

    return (kind, status, onScreen) => {
      const searched = kind === 'matching' || (kind === 'added' && !write.addAnyway);
      if (kind === 'outcome-unknown' || status === 502) change({ sending: false, unknown: true });
      else change({ sending: false, ...(searched || kind === 'edited' ? { unknown: false } : {}) });
      // The search came after the doubt, and before the answer of a try that is on its way again.
      // A match may be that try's own first sending, so only finding nothing clears it.
      if (searched) {
        this.tries = this.tries
          .map((t) => (before.includes(t) && !(kind === 'matching' && t.sending) ? { ...t, unknown: false } : t))
          .filter((t) => t.sending || t.unknown);
      }
      const refused = status === 403 || kind === 'sheet-failed' || kind === 'invalid-entry';
      if (refused && !this.of(write)?.unknown) this.failed.add(`${row}: ${words}`);
      if (row === 'add' && kind !== 'added' && !onScreen) this.kept.set(address, words);
    };
  }

  dismissed({ text, row }: ShownNotice): void {
    const words = WORDS.exec(text)![0];
    if (text.includes('may have been saved: ')) this.tries = this.tries.filter((t) => t !== this.of({ words, row }));
    if (row === 'add') for (const [address, kept] of this.kept) if (kept === words) this.kept.delete(address);
  }

  /** What is wrong with what the page says, if anything. */
  faults(shown: Shown): string[] {
    const doubted = new Set(this.tries.filter((t) => t.unknown).map((t) => t.words));
    const sending = new Set(this.tries.filter((t) => t.sending).map((t) => t.words));
    const firstTries = this.tries.filter((t) => !t.unknown).map((t) => t.words);
    const last = this.lastSent.get(shown.address) ?? 'nothing';
    const says = (what: string): string[] => [
      ...shown.notices.filter(({ text }) => text.includes(`${what}: `)).map(({ text }) => WORDS.exec(text)![0]),
      ...(shown.outcome.includes(`${what}.`) || shown.outcome.startsWith(`${what}:`) ? [last] : []),
    ];
    const [maybe, not, still] = [says('may have been saved'), says('Not saved'), says('Still saving')];
    return [
      ...[...doubted].filter((w) => !maybe.includes(w)).map((w) => `not shown as in doubt: ${w}`),
      ...[...doubted].filter((w) => not.includes(w)).map((w) => `"Not saved" though in doubt: ${w}`),
      ...shown.notices
        .filter(({ text, row }) => text.includes('Not saved: ') && !this.failed.has(`${row}: ${WORDS.exec(text)![0]}`))
        .map(({ text }) => `not known to have failed: ${text}`),
      ...maybe.filter((w) => !doubted.has(w)).map((w) => `doubted for nothing: ${w}`),
      ...firstTries.filter((w) => !still.includes(w) && !(shown.saving && last === w)).map((w) => `on its way, but not shown: ${w}`),
      ...still.filter((w) => !firstTries.includes(w)).map((w) => `not on its way, but shown as saving: ${w}`),
      ...shown.notices
        .filter(({ text, dismiss }) => dismiss && text.includes('may have been saved: ') && sending.has(WORDS.exec(text)![0]))
        .map(({ text }) => `can be dismissed while it is sent: ${text}`),
      ...[...this.kept]
        .filter(([address, words]) => !shown.notices.some((n) => n.opens === address && n.text.includes(words)))
        .map(([, words]) => `an unsaved add is gone: ${words}`),
    ];
  }
}

interface ShownNotice {
  text: string;
  row: string;
  /** Whether it can be dismissed now. */
  dismiss: boolean;
  /** The address of the form it leads back to. */
  opens: string | null;
}
interface Shown {
  address: string;
  notices: ShownNotice[];
  /** What the open form says of its last try. */
  outcome: string;
  /** Whether the open form is saving. */
  saving: boolean;
  /** The enabled buttons of the open form. */
  buttons: string[];
  /** What its text fields hold. */
  typed: string[];
  /** The addresses the list on screen leads to. */
  rows: string[];
}

const look = (page: Page): Promise<Shown> =>
  page.evaluate(() => {
    const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const all = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)];
    const buttons = all<HTMLButtonElement>('entry-form .actions button');
    return {
      address: document.querySelector('entry-form') ? location.hash : '',
      notices: all<HTMLElement>('.notice').map((el) => ({
        text: text(el),
        row: el.dataset.row ?? 'add',
        dismiss: el.querySelector('button:enabled') !== null,
        opens: el.querySelector('a')?.getAttribute('href') ?? null,
      })),
      outcome: text(document.querySelector('entry-form .outcome')),
      saving: buttons.some((b) => text(b) === 'Saving…'),
      buttons: buttons.filter((b) => !b.disabled).map(text),
      typed: all<HTMLInputElement>('typed-field input').map((el) => el.value),
      rows: all('td a').map((a) => a.getAttribute('href')!),
    };
  });

/** Clicks by script, which is far faster than a tap and enough here, and lets the page follow. */
const click = (page: Page, selector: string, text = ''): Promise<void> =>
  page.evaluate(
    async ([selector, text]) => {
      const found = [...document.querySelectorAll<HTMLElement>(selector!)].find((el) => el.textContent!.includes(text!));
      if (found === undefined) throw new Error(`nothing to click: ${selector} ${text}`);
      found.click();
      const atRest = () =>
        /^#(add|edit)-/.test(location.hash) === (document.querySelector('entry-form') !== null);
      do await new Promise((resolve) => setTimeout(resolve, 5));
      while (!atRest());
    },
    [selector, text],
  );

/** Types values that an add and an edit share, so that they can be about the same entry. */
const typeShared = (page: Page, first: boolean): Promise<void> =>
  page.evaluate((first) => {
    const type = (el: HTMLInputElement, value: string) => {
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const fields = [...document.querySelectorAll<HTMLInputElement>('typed-field input')];
    const radios = document.querySelectorAll<HTMLInputElement>('input[type=radio]');
    type(document.querySelector<HTMLInputElement>('input[type=date]')!, '2026-12-26');
    const isSession = fields.length === 2;
    if (isSession) type(fields[0]!, first ? '5' : '6');
    type(fields.at(-1)!, isSession ? '150' : first ? '300' : '400');
    radios[isSession ? 1 : 0]!.click();
  }, first);

const SHEET = {
  sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]],
  transfers: [['2026-01-01', 1000]],
} as const;

test('Whatever the player does, the page says what may have been saved, and only that', async ({ page, app }) => {
  test.setTimeout(60_000);
  const seed = Number(process.env.DOUBTS_SEED ?? 8);
  const sequences = Number(process.env.DOUBTS_SEQUENCES ?? 100);
  const random = randomFrom(seed);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
  const seen = { doubts: 0, settled: 0, 'an add with an edit undecided': 0, 'on their way': 0, 'late together': 0, 'transfers in doubt': 0, kept: 0, dismissed: 0 };

  /** A failure asked of the fake that no save has met yet: one that ends in a question doesn't. */
  let failureWaits = false;

  for (let sequence = 0; sequence < sequences; sequence += 1) {
    app.answerNormally();
    for (const tab of ['sessions', 'transfers'] as const) {
      app.sheet.rows(tab).forEach((_, i) => app.sheet.changeRow(tab, i + 2, SHEET[tab][i] ?? [null, null, null]));
    }
    await page.goto('about:blank');
    const expected = new Expected();
    // Mostly one kind and one row, so that adds and edits keep meeting on the same values.
    const kind = pick(['session', 'transfer']);
    const other = kind === 'session' ? 'transfer' : 'session';
    await page.goto(`/#${kind}s`);
    await expect(page.locator('td a').first()).toBeVisible();
    const steps: string[] = [];
    let unanswered = 0;
    /** The answers held back: each lets its save answer, and waits until the page has it. */
    const late = new Set<() => Promise<void>>();

    const save = async (name: string) => {
      const how = pick(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'did-not-happen', 'did-not-happen', 'unknown-and-written', 'unknown-and-written',
        'unknown-and-written', 'unknown-and-not-written', 'unknown-and-not-written', '403', '502', 'no answer'] as const);
      const never = how === 'no answer' && unanswered < 2; // Chromium has six connections to a server
      const isLate = !never && late.size < 2 && random() < 0.7;
      let held: { release(): void }[] = [];
      if (never) app.leaveUnanswered(isWrite);
      else if (isLate) held = app.holdAnswers(isWrite);
      else if (how === '403') app.refuseAccess();
      else if (how === '502') app.answer502();
      if (!failureWaits && (how === 'did-not-happen' || how.startsWith('unknown'))) {
        app.sheet.failNext(how as 'did-not-happen', 'write');
        failureWaits = true;
      }
      steps.push(`  ${how}${isLate ? ', late' : ''}`);
      const before = app.requests.length;
      const requested = page.waitForRequest((r) => r.method() !== 'GET');
      await click(page, 'entry-form .actions button', name);
      const request = await requested;
      const write = sentBy(request);
      const meets = expected.tries.some((t) => t.words === write.words && t.row !== 'add');
      seen['an add with an edit undecided'] += Number(write.row === 'add' && meets);
      const answered = expected.sent(write);
      await expect.poll(() => app.requests.slice(before).some(isWrite), { intervals: [2, 5] }).toBe(true);
      if (isLate) await expect.poll(() => held.length, { intervals: [2, 5] }).toBe(1);

      const finish = async () => {
        late.delete(finish);
        const onScreen = (await look(page)).address === write.address;
        held[0]?.release();
        const response = (await request.response())!;
        const body = await response.json().catch(() => ({}));
        if (response.status() === 500) failureWaits = false;
        answered(body.kind, response.status(), onScreen);
        const stillSaving = async () => {
          const shown = await look(page);
          return shown.address === write.address && shown.saving;
        };
        await expect.poll(stillSaving, { intervals: [2, 5] }).toBe(false);
      };
      if (never) unanswered += 1;
      else if (isLate) late.add(finish);
      else await finish();
      app.answerNormally();
    };

    for (let step = 0; step < 28; step += 1) {
      const shown = await look(page);
      const does: [string, () => Promise<unknown>][] = [];
      const can = (name: string, times: number, act: () => Promise<unknown>) => {
        for (let i = 0; i < times; i += 1) does.push([name, act]);
      };
      const goTo = (address: string, selector: string) => async () => {
        await click(page, `${selector}[href="${address}"]`);
        const kept = expected.kept.get(address);
        if (kept === undefined) return;
        const [first] = (await look(page)).typed;
        expect(kept, `${steps.join(', ')}: what was typed`).toContain(address === '#add-session' ? `${first} hours` : `$${first}`);
        expected.kept.delete(address);
      };

      // Heads for where rules meet: an add while an edit is undecided, an answer while the form asks.
      const undecidedEdit = expected.tries.some((t) => t.row !== 'add');
      const asking = shown.buttons.includes('Save anyway');
      if (shown.address === '') {
        can(`open add ${kind}`, undecidedEdit ? 30 : 4, goTo(`#add-${kind}`, '.add-links a'));
        can(`open add ${other}`, 1, goTo(`#add-${other}`, '.add-links a'));
        for (const address of shown.rows.filter((r) => /-[23]$/.test(r))) {
          can(`open ${address}`, address.endsWith('2') ? 8 : 1, goTo(address, 'td a'));
        }
        const list = kind === 'session' ? 'Sessions' : 'Transfers';
        if (!shown.rows.some((r) => r.includes(kind))) can(list, 6, () => click(page, 'nav a', list));
      } else {
        if (!shown.saving && !shown.buttons.includes('Back to the list')) {
          for (const first of [true, false]) can(first ? 'type' : 'type other values', first ? 6 : 1, () => typeShared(page, first));
        }
        for (const name of ['Save', 'Save anyway']) {
          const shared = ['150', '300', '400'].includes(shown.typed.at(-1)!);
          if (!shown.typed.includes('') && shown.buttons.includes(name)) can(name, shared ? 16 : 1, () => save(name));
        }
        const leave = shown.buttons.find((b) => ['Cancel', 'Close', 'Don’t save', 'Back to the list'].includes(b));
        if (leave !== undefined) can(leave, shown.saving ? 6 : 2, () => click(page, 'entry-form .actions button', leave));
        can('leave for the list', 1, () => click(page, 'nav a', kind === 'session' ? 'Sessions' : 'Transfers'));
      }
      for (const finish of late) can('a late answer comes', asking ? 30 : 1, finish);
      const dismissable = shown.notices.filter((n) => n.dismiss);
      if (dismissable.length > 0 && random() < 0.3) {
        const chosen = pick(dismissable);
        can('dismiss a notice', 3, async () => {
          await page.evaluate(
            (at) => document.querySelectorAll('.notice')[at]!.querySelector('button')!.click(),
            shown.notices.indexOf(chosen),
          );
          expected.dismissed(chosen);
          seen.dismissed += 1;
        });
      }
      if (random() < 0.15) {
        can('change a row in the sheet', 2, async () => app.sheet.changeRow('sessions', 3, ['2026-03-10', pick([5, 6, 7]), 100]));
      }

      const doubts = () => expected.tries.filter((t) => t.unknown);
      const doubtsBefore = doubts().length;
      const [name, act] = pick(does);
      steps.push(name);
      await act();
      seen.settled += Number(doubts().length < doubtsBefore);
      seen.doubts += Number(doubts().length > 0);
      seen['transfers in doubt'] += Number(doubts().some((t) => !t.words.includes('hours')));
      seen['on their way'] += Number(expected.tries.some((t) => t.sending));
      seen['late together'] += Number(late.size > 1);
      seen.kept += Number(expected.kept.size > 0);
      await expect
        .poll(async () => expected.faults(await look(page)), {
          message: `seed ${seed}, sequence ${sequence}: ${steps.join(', ')}`,
          intervals: [2, 5, 10, 20, 50],
          timeout: 1500,
        })
        .toEqual([]);
    }
    for (const finish of late) await finish(); // each takes itself off
  }
  // The sequences reached what they are for.
  for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(10);
});

type Form = 'add' | 'edit 2' | 'edit 3';

/**
 * How the first try ends (down) and the second (across), and what the page then says. By
 * row, `a` for the add: M may have been saved, N not saved, S saved, W still saving. Last,
 * what the open form says: also = already there, ≠ nothing written now, - nothing.
 */
const PAIRS: { one: Form; other: Form; table: string }[] = [
  { one: 'edit 2', other: 'add', table: `
                    | saved   | saved anyway | matching | failed | lost | on its way
    lost            | aS -    | aS -         | =        | 2M M   | 2M M | 2M W
    lost on screen  | aS -    | aS -         | =        | M      | M    | 2M W
    on its way again| 2W aS - | 2M aS -      | 2M =     | M      | M    | 2M W
    on its way      | 2W aS - | 2W aS -      | 2W =     | 2W N   | 2W M | W
    failed          | 2N aS - | 2N aS -      | 2N =     | 2N N   | 2M M | 2N W
    failed again    | aS -    | aS -         | =        | 2M M   | 2M M | 2M W` },
  { one: 'edit 2', other: 'edit 3', table: `
                    | saved   | changed | failed | lost | on its way
    lost            | 2M 3S - | 2M ≠    | 2M M   | 2M M | 2M W
    lost on screen  | 2M 3S - | 2M ≠    | M      | M    | 2M W
    on its way again| 2M 3S - | 2M ≠    | M      | M    | 2M W
    on its way      | 2W 3S - | 2W ≠    | 2W N   | 2W M | W
    failed          | 2N 3S - | 2N ≠    | 2N N   | 2M M | 2N W
    failed again    | 2M 3S - | 2M ≠    | 2M M   | 2M M | 2M W` },
  { one: 'add', other: 'edit 2', table: `
                    | saved   | changed | failed | lost | on its way
    lost            | 2S aM - | aM ≠    | aM M   | aM M | aM W
    lost on screen  | 2S aM - | aM ≠    | M      | M    | aM W
    on its way again| 2S aM - | aM ≠    | M      | M    | aM W
    on its way      | 2S aW - | aW ≠    | aW N   | aW M | W
    failed          | 2S aN - | aN ≠    | aN N   | aM M | aN W
    failed again    | 2S aM - | aM ≠    | aM M   | aM M | aM W` },
];

test('What the page says of one try, whatever becomes of another of the same values', async ({ page, app }) => {
  test.setTimeout(120_000);
  type End = 'lost' | 'lost on screen' | 'on its way again' | 'on its way' | 'failed' | 'failed again' | 'saved' | 'saved anyway' | 'matching' | 'changed';
  const X = ['2026-12-26', 300] as const;

  const open = async (form: Form) => {
    if (form === 'add') await click(page, '.add-links a', 'Add Transfer');
    else await click(page, `td a[href="#edit-transfer-${form.at(-1)}"]`);
    await typeShared(page, true);
  };
  const press = (name: string) => click(page, 'entry-form .actions button', name);
  /** Saves and waits until the answer is in. */
  const save = async (name: string, fail?: 'did-not-happen' | 'unknown-and-not-written') => {
    if (fail !== undefined) app.sheet.failNext(fail, 'write');
    await press(name);
    await expect.poll(async () => (await look(page)).saving, { intervals: [2, 5] }).toBe(false);
  };
  const saveUnanswered = async () => {
    const before = app.requests.length;
    app.leaveUnanswered(isWrite);
    await press('Save');
    await expect.poll(() => app.requests.slice(before).some(isWrite), { intervals: [2, 5] }).toBe(true);
    app.answerNormally();
  };
  /** Saves, leaves the form, and only then lets the answer come. */
  const saveAndLeave = async (fail: 'did-not-happen' | 'unknown-and-not-written') => {
    app.sheet.failNext(fail, 'write');
    const held = app.holdAnswers(isWrite);
    await press('Save');
    await expect.poll(() => held.length, { intervals: [2, 5] }).toBe(1);
    app.answerNormally();
    await press('Close');
    held[0]!.release();
    await expect.poll(async () => (await look(page)).notices.some((n) => n.text.includes('Still saving')), { intervals: [2, 5] }).toBe(false);
  };
  const first: Partial<Record<End, () => Promise<void>>> = {
    lost: () => saveAndLeave('unknown-and-not-written'),
    'lost on screen': async () => {
      await save('Save', 'unknown-and-not-written');
      await press('Cancel');
    },
    'on its way again': async () => {
      await save('Save', 'unknown-and-not-written');
      await saveUnanswered();
      await press('Close');
    },
    'on its way': async () => {
      await saveUnanswered();
      await press('Close');
    },
    failed: () => saveAndLeave('did-not-happen'),
    'failed again': async () => {
      await save('Save', 'unknown-and-not-written');
      await saveAndLeave('did-not-happen');
    },
  };
  const second: Partial<Record<End, (form: Form) => Promise<void>>> = {
    saved: () => save('Save'),
    'saved anyway': async () => {
      app.sheet.putRows('transfers', [X]);
      await save('Save');
      await save('Save anyway');
    },
    matching: async () => {
      app.sheet.putRows('transfers', [X]);
      await save('Save');
    },
    changed: async (form) => {
      app.sheet.changeRow('transfers', Number(form.at(-1)), ['2026-02-02', 7]);
      await save('Save');
    },
    failed: () => save('Save', 'did-not-happen'),
    lost: () => save('Save', 'unknown-and-not-written'),
    'on its way': saveUnanswered,
  };

  /** e.g. `2M aS -`: the notices, by row (`a` for the add), then what the open form says. */
  const CODES: Record<string, string> = {
    'It may have been saved': 'M', 'Not saved': 'N', Saved: 'S', 'Still saving': 'W',
    'Your sheet already has this Transfer, so nothing was added now': '=', 'Nothing was written now': '≠', '': '-',
  };
  const say = ({ notices, outcome, saving }: Shown): string => {
    const said = notices.map(({ row, text }) => {
      expect(text.includes('(edit)'), text).toBe(row !== 'add');
      return `${row === 'add' ? 'a' : row}${CODES[/^[^:]+/.exec(text)![0]]}`;
    });
    return [...said.sort(), saving ? 'W' : CODES[/^[^.:]*/.exec(outcome)![0]]].join(' ');
  };

  for (const { one, other, table } of PAIRS) {
    const [heads, ...lines] = table.trim().split('\n').map((line) => line.split('|').map((cell) => cell.trim()));
    const ends = heads!.slice(1);
    const pageSays: string[][] = [];
    for (const [end] of lines) {
      const cells = [end!];
      for (const answer of ends) {
        app.sheet.rows('transfers').forEach((_, i) => app.sheet.changeRow('transfers', i + 2, [null, null]));
        app.sheet.changeRow('transfers', 2, ['2026-01-01', 1000]);
        app.sheet.putRows('transfers', [['2026-01-02', 500]]);
        await page.goto('about:blank');
        await page.goto('/#transfers');
        await expect(page.locator('td a').first()).toBeVisible();
        await open(one);
        await first[end as End]!();
        if (other !== 'add') await click(page, 'nav a', 'Transfers');
        await open(other);
        await second[answer as End]!(other);
        cells.push(say(await look(page)));
      }
      pageSays.push(cells);
    }
    expect(pageSays, `${one}, then ${other}`).toEqual(lines);
  }
});
