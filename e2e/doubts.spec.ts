// A try to save whose outcome is unknown may be in the sheet. Whatever the player does
// next, the page must say so until something settles it, opened again or open twice too:
// first the sequences that once went wrong, then generated ones, then every pair of tries.
//
// DOUBTS_SEED plays other generated sequences than the suite's, and prints how often each
// case came up; DOUBTS_SEQUENCES is how many of them, 100 by default.
import type { Page, Request } from '@playwright/test';
import type { RawRow } from '../src/sheet/rows.ts';
import { button, field, fillLost, isWrite, LOST, open } from './reading.ts';
import { expect, test, type App } from './serve.ts';

const SHEET = {
  sessions: [['2026-01-10', 4, 200], ['2026-03-10', 5, 100]],
  transfers: [['2026-01-01', 1000]],
} as const;
test.use({ seed: SHEET });

/** Empties the sheet of all but these rows. */
function resetSheet(app: App, only: { sessions?: readonly RawRow[]; transfers?: readonly RawRow[] }): void {
  for (const tab of ['sessions', 'transfers'] as const) {
    app.sheet.rows(tab).forEach((_, i) => app.sheet.changeRow(tab, i + 2, [null, null, null]));
    app.sheet.putRows(tab, only[tab] ?? []);
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
  await page.goto('/');
  await expect(page.locator('dl')).toBeVisible();
});

const main = (page: Page) => page.getByRole('main');

/** Adds the Session with an unknown outcome, which leaves it an Unsaved Entry on the first screen. */
async function addInDoubt(page: Page, app: App, how: 'unknown-and-written' | 'unknown-and-not-written'): Promise<void> {
  await fillLost(page);
  app.sheet.failNext(how);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('It may have been saved:');
}

test('A form closed while its retry has no answer leaves the doubt on the page', async ({ page, app }) => {
  await addInDoubt(page, app, 'unknown-and-written');
  app.leaveUnanswered(isWrite);
  await button(page, 'Edit').click();
  await button(page, 'Save').click();
  await expect.poll(() => app.requests.filter(isWrite).length).toBe(2);
  await button(page, 'Close').click();
  await expect(page.locator('dl')).toBeVisible();
  await expect(main(page)).toContainText(`It may have been saved: ${LOST}`);
});

test('A first try closed before its answer is shown as still saving', async ({ page, app }) => {
  await fillLost(page);
  const held = app.sheet.holdNext('write');
  await button(page, 'Save').click();
  await held.reached;
  await button(page, 'Close').click();
  await expect(main(page)).toContainText(`Still saving: ${LOST}`);
  held.release();
  await expect(main(page)).toContainText(`Saved: ${LOST}`);
  await expect(main(page)).not.toContainText('Still saving');
});

test('Another form with the same values does not say "Not saved" of an add in doubt', async ({ page, app }) => {
  await addInDoubt(page, app, 'unknown-and-written');
  await fillLost(page);
  app.sheet.failNext('did-not-happen', 'write');
  await button(page, 'Save').click();
  await expect(main(page)).toContainText('The sheet could not be reached.');
  await expect(main(page)).toContainText(`It may have been saved: ${LOST}`);
  await expect(main(page)).toContainText(`Didn’t go through: ${LOST}`);
  await expect(main(page)).not.toContainText('Not saved');
});

test('Another form with the same values does not say "Not saved" of an edit in doubt', async ({ page, app }) => {
  const editRow3 = async () => {
    await open(page, 'Sessions');
    await page.locator('a[href$="#edit-session-3"]').click();
    await field(page, 'Hours').fill('6');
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
  await fillLost(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText(`Saved: ${LOST}`);
  await expect(main(page)).not.toContainText('may have been saved');
});

const TRANSFER = 'Dec 26, 2026, $300';

async function typeTransfer(page: Page): Promise<void> {
  await page.getByRole('radio', { name: 'Money in' }).check();
  await field(page, 'Amount').fill('300');
}
const addTransfer = async (page: Page) => {
  await page.getByRole('link', { name: 'Add Transfer' }).click();
  await typeTransfer(page);
};
/** Opens the one Transfer and gives it the values that addTransfer adds. */
const editTransfer = async (page: Page) => {
  await open(page, 'Transfers');
  await page.locator('a[href$="#edit-transfer-2"]').click();
  await page.getByLabel('Date', { exact: true }).fill('2026-12-26');
  await typeTransfer(page);
};
const notice = (page: Page, text: string) => page.locator('.notice').filter({ hasText: text });

test('An add in doubt cannot be discarded while it is being sent again', async ({ page, app }) => {
  await addTransfer(page);
  app.sheet.failNext('unknown-and-written');
  await button(page, 'Save').click();
  const doubt = notice(page, `It may have been saved: ${TRANSFER}`);
  await expect(doubt).toBeVisible();

  app.sheet.changeRow('transfers', 3, [null, null]); // out of the way, so that the retry gets as far as failing
  app.sheet.failNext('did-not-happen', 'write');
  const held = app.sheet.holdNext('write');
  await button(page, 'Retry').click();
  await held.reached;
  await expect(doubt.getByRole('button', { name: 'Discard' })).toBeDisabled();
  held.release();
  await expect(notice(page, 'The sheet could not be reached.')).toContainText(`It may have been saved: ${TRANSFER}`);
  await expect(main(page)).not.toContainText('Not saved');
  await doubt.getByRole('button', { name: 'Discard' }).click();
  await button(page, 'Yes, discard it').click();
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

test('Word that an edit was not saved outlives its form, though the edit is sent again and fails there', async ({ page, app }) => {
  const failEdit = async () => {
    await editTransfer(page);
    app.sheet.failNext('did-not-happen', 'write');
    await button(page, 'Save').click();
  };
  const held = app.holdAnswers((request) => request.method === 'PUT');
  await failEdit();
  await expect.poll(() => held.length).toBe(1);
  await button(page, 'Close').click();
  held[0]!.release();
  await expect(page.locator('.notice')).toHaveText(/^\s*Not saved:.*\(edit\)/);
  app.answerNormally();

  await failEdit();
  await expect(page.locator('entry-form .outcome')).toContainText('Not saved.');
  await expect(page.locator('.notice')).toHaveCount(0); // the form says it
  await button(page, 'Cancel').click();
  await expect(page.locator('.notice')).toHaveText(/^\s*Not saved:.*\(edit\)/);
});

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
  const edit = page.getByRole('button', { name: 'Edit', exact: true });

  // Saved by an edit after the add failed.
  await leaveFailingAdd();
  await editTransfer(page);
  await button(page, 'Save').click();
  await expect(main(page)).toContainText(`Saved: ${TRANSFER}`);
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(field(page, 'Amount')).toHaveValue('300');
  await button(page, 'Cancel').click();
  await button(page, 'Discard').click();
  await button(page, 'Yes, discard it').click();
  await expect(notice(page, 'The sheet could not be reached.')).toHaveCount(0);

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
  await edit.click();
  await expect(field(page, 'Amount')).toHaveValue('300');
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

/** The words of what a write asks for. */
function sentBy(request: Request): string {
  const body = request.postDataJSON();
  const { date, hours, resultCents, amountCents } = body.to ?? body;
  return [DATES[date], ...(hours === undefined ? [] : [`${hours} hours`]), MONEY[resultCents ?? amountCents]].join(', ');
}

/**
 * What the page says of a try, in a letter: M it may have been saved, N not saved, F didn't go
 * through (though an equal one may be in the sheet, or on its way there), S saved, W still
 * saving, = already in the sheet, ≠ its row had changed, G seen to by another page.
 */
type Code = 'M' | 'N' | 'F' | 'S' | 'W' | '=' | '≠' | 'G';
const CODES: Record<string, Code> = {
  'It may have been saved': 'M', 'Not saved': 'N', 'Didn’t go through': 'F', Saved: 'S', 'Still saving': 'W',
  'Not added now': '=', 'Your sheet already has this Transfer': '=', 'Your sheet already has this Session': '=',
  'Not written now': '≠', 'Nothing was written now': '≠', 'Nothing was sent from here': 'G',
};

interface ModelTry {
  words: string;
  /** The row it is for, or `a` for an add. */
  row: string;
  /** Whether it is an Unsaved Entry, not just word of a try. */
  entry: boolean;
  /** The page its request is on the way from, or null. */
  from: number | null;
  unknown: boolean;
  matching: boolean;
  /** Counts its changes, so that a try can be told from what it was. */
  version: number;
}

/** The address a ModelForm opened from an Unsaved Entry has. */
const UNSAVED = 'an Unsaved Entry';

interface ModelForm {
  address: string;
  row: string;
  /** The try its saves are, once there was one. */
  its: ModelTry | null;
  /** For an Unsaved Entry, its values as this form knows them. */
  seen: string | null;
  state: 'typing' | 'saving' | 'matching' | 'failed' | 'changed' | 'gone';
  /** The words last sent. */
  sent: string;
  /** Whether they were in doubt when their answer came: another page may dismiss that. */
  doubted: boolean;
}

/** What one page shows that the others don't. */
class ModelPage {
  form: ModelForm | null = null;
  /** Edits whose form was left while saving. */
  left: ModelForm[] = [];
  /** What it was told of saves that ended: S or ≠, with the words. */
  told: { row: string; code: 'S' | '≠'; words: string }[] = [];
}

/**
 * What the pages ought to say, worked out from the requests, the answers and the taps alone.
 * The tries are common to all pages.
 */
class Expected {
  tries: ModelTry[] = [];
  readonly pages = [new ModelPage(), new ModelPage()];
  /** How often a form was found open on an entry that the other page had seen to. */
  gone = 0;

  /** How a page speaks of a try. */
  code(t: ModelTry): Code {
    if (t.unknown) return 'M';
    if (t.from !== null) return 'W';
    if (t.matching) return '=';
    return this.tries.some((o) => o !== t && o.words === t.words && (o.unknown || o.from !== null)) ? 'F' : 'N';
  }

  /** The notices of a page, then what its form says. */
  says(at: number): string[] {
    const { form, told } = this.pages[at]!;
    const byForm = (t: ModelTry) =>
      form !== null && form.its === t && (form.state === 'saving' ? !t.unknown : ['matching', 'failed'].includes(form.state));
    const notices = [
      ...told.map(({ row, code, words }) => `${row}${code} ${words}`),
      ...this.tries.filter((t) => !byForm(t)).map((t) => `${t.row}${this.code(t)} ${t.words}`),
    ].sort();
    return [...notices, `form: ${form === null ? 'none' : this.#ofForm(form)}`];
  }

  #ofForm(form: ModelForm): string {
    switch (form.state) {
      case 'typing':
        return 'nothing';
      case 'saving':
        return 'W';
      case 'matching':
        return '=';
      case 'changed':
        return '≠';
      case 'gone':
        return 'G';
      case 'failed': {
        if (form.its !== null && this.tries.includes(form.its)) return this.code(form.its);
        return this.code({ words: form.sent, row: form.row, entry: false, from: null, unknown: form.doubted, matching: false, version: 0 });
      }
    }
  }

  open(at: number, address: string, unsaved: ModelTry | null = null): void {
    const page = this.pages[at]!;
    this.leave(at);
    page.told = page.told.filter(({ code }) => code !== 'S');
    const again = page.left.find((f) => f.address === address);
    page.left = page.left.filter((f) => f !== again);
    const row = /^#edit-\w+-(\d+)$/.exec(address)?.[1] ?? 'a';
    page.form = again ?? { address, row, its: unsaved, seen: unsaved?.words ?? null, state: 'typing', sent: '', doubted: false };
  }

  leave(at: number): void {
    const page = this.pages[at]!;
    if (page.form?.state === 'saving' && page.form.row !== 'a') page.left.push(page.form);
    page.form = null;
  }

  typed(at: number): void {
    const { form } = this.pages[at]!;
    if (form?.state === 'matching') form.state = 'typing';
  }

  /** The app is closed and opened again: the answers on their way to it are lost. */
  reopen(at: number): void {
    this.pages[at] = new ModelPage();
    for (const t of this.tries) if (t.from === at) this.#change(t, { from: null, unknown: true });
    this.#follow();
  }

  drop(t: ModelTry): void {
    this.tries = this.tries.filter((o) => o !== t);
    this.#follow();
  }

  /** Sends what a form holds (`form`), or an Unsaved Entry again. Gives what to do with the answer. */
  send(at: number, words: string, addAnyway: boolean, by: { form: ModelForm } | { entry: ModelTry }): (kind: string | undefined, status: number) => void {
    const page = this.pages[at]!;
    const form = 'form' in by ? by.form : null;
    const row = form?.row ?? 'a';
    const was = form === null ? (by as { entry: ModelTry }).entry : form.its !== null && this.tries.includes(form.its) ? form.its : null;
    // The same edit from an earlier form, or the same values given up, become this try.
    const earlier = this.tries.filter((t) => t !== was && !t.entry && t.from === null && t.row === row && t.words === words);
    const known = was !== null || earlier.length > 0;
    this.tries = this.tries.filter((t) => !earlier.includes(t));
    if (was !== null && was.unknown && was.words !== words) {
      // The values it had may be in the sheet, whatever becomes of the new ones.
      this.tries.push({ ...was, entry: false, matching: false, version: 0 });
      was.unknown = false;
    }
    const its = was ?? { words, row, entry: row === 'a', from: null, unknown: false, matching: false, version: 0 };
    if (was === null) this.tries.push(its);
    this.#change(its, { words, from: at, matching: false, unknown: its.unknown || earlier.some((t) => t.unknown) });
    if (form !== null) Object.assign(form, { its, sent: words, state: 'saving', seen: row === 'a' ? words : null });
    // Only a doubt that stood when this was sent is older than its search of the sheet.
    const doubts = this.tries.filter((t) => t !== its && t.words === words && t.unknown).map((t) => ({ t, version: t.version }));
    this.#follow();

    return (kind, status) => {
      const onScreen = form !== null && page.form === form;
      page.left = page.left.filter((f) => f !== form);
      const stillSo = doubts.filter(({ t, version }) => this.tries.includes(t) && t.version === version).map(({ t }) => t);
      const gone = (t: ModelTry) => {
        this.tries = this.tries.filter((o) => o !== t);
      };
      if (kind === 'added' || kind === 'edited') {
        gone(its);
        page.told.push({ row, code: 'S', words });
        if (onScreen) page.form = null;
        // The whole sheet was searched, and held none of them. An edit that one was has not been told of.
        if (kind === 'added' && !addAnyway) {
          for (const t of stillSo) {
            if (t.row === 'a' && !t.entry) gone(t);
            else this.#change(t, { unknown: false });
          }
        }
      } else if (kind === 'matching') {
        this.#change(its, { from: null, unknown: false, matching: true });
        if (form !== null) form.state = 'matching';
        // The player sees every such row, so an edit needs no more words. An entry may still be one of them.
        for (const t of stillSo) if (!t.entry && t.from === null) gone(t);
      } else if (kind === 'changed') {
        this.#change(its, { from: null });
        if (!its.unknown) gone(its);
        form!.state = 'changed';
        if (!onScreen) page.told.push({ row, code: '≠', words });
      } else {
        this.#change(its, { from: null, unknown: its.unknown || kind === 'outcome-unknown' || status === 502 });
        if (form !== null && row !== 'a') {
          form.state = 'failed';
          form.doubted = its.unknown;
          if (onScreen && !its.unknown && !known) {
            gone(its); // its form says it
            form.its = null;
          }
        } else if (onScreen) page.form = null; // the first screen says it
      }
      this.#follow();
    };
  }

  #change(t: ModelTry, to: Partial<ModelTry>): void {
    Object.assign(t, to, { version: t.version + 1 });
  }

  /** A form on an Unsaved Entry that another page has seen to can only be left. */
  #follow(): void {
    for (const { form } of this.pages) {
      if (form === null || form.seen === null || form.state === 'saving') continue;
      const t = this.tries.find((o) => o === form.its);
      if (t === undefined || t.from !== null || t.words !== form.seen) {
        this.gone += Number(form.state !== 'gone');
        form.state = 'gone';
      }
    }
  }
}

interface Shown {
  address: string;
  notices: {
    text: string;
    row: string;
    /** Whether it is an Unsaved Entry's. */
    entry: boolean;
    /** Those that are enabled. */
    buttons: string[];
  }[];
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
  /** Whether the last load failed, so that the lists may be missing. */
  loadFailed: boolean;
}

const look = (page: Page): Promise<Shown> =>
  page.evaluate(() => {
    const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const all = <T extends Element>(selector: string, within: ParentNode = document) => [...within.querySelectorAll<T>(selector)];
    const buttons = all<HTMLButtonElement>('entry-form .actions button');
    return {
      address: document.querySelector('entry-form') ? location.hash : '',
      notices: all<HTMLElement>('.notice').map((el) => ({
        text: text(el),
        row: el.dataset.row === 'add' ? 'a' : el.dataset.row!,
        entry: el.closest('section') !== null,
        buttons: all<HTMLButtonElement>('button', el).filter((b) => !b.disabled).map(text),
      })),
      outcome: text(document.querySelector('entry-form .outcome')),
      saving: buttons.some((b) => text(b) === 'Saving…'),
      buttons: buttons.filter((b) => !b.disabled).map(text),
      typed: all<HTMLInputElement>('typed-field input').map((el) => el.value),
      rows: all('td a').map((a) => a.getAttribute('href')!),
      loadFailed: document.querySelector('.load-error button:enabled') !== null,
    };
  });

const codeOf = (text: string): Code | undefined => CODES[Object.keys(CODES).find((words) => text.startsWith(words)) ?? ''];

/** What a page says, in the letters above. */
function says({ address, notices, outcome, saving }: Shown): string[] {
  const said = notices.map(({ row, text }) => {
    expect(text.includes('(edit)'), text).toBe(row !== 'a');
    return `${row}${codeOf(text) ?? `? ${text}`} ${WORDS.exec(text)?.[0]}`;
  });
  const form = address === '' ? 'none' : saving ? 'W' : outcome === '' ? 'nothing' : (codeOf(outcome) ?? `? ${outcome}`);
  return [...said.sort(), `form: ${form}`];
}

/** Clicks by script, which is far faster than a tap and enough here, and lets the page follow. */
const click = (page: Page, selector: string, text = '', nth = 0): Promise<void> =>
  page.evaluate(
    async ([selector, text, nth]) => {
      const found = [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent!.includes(text))[nth];
      if (found === undefined) throw new Error(`nothing to click: ${selector} ${text}`);
      found.click();
      const atRest = () =>
        /^#(add|edit|unsaved)-/.test(location.hash) === (document.querySelector('entry-form') !== null);
      do await new Promise((resolve) => setTimeout(resolve, 5));
      while (!atRest());
    },
    [selector, text, nth] as const,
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

/** Forgets everything the app keeps on the phone, and leaves both pages closed. */
async function clearPhone(pages: Page[]): Promise<void> {
  const [first, ...others] = pages;
  for (const other of others) await other.goto('about:blank');
  await first!.goto('/');
  await first!.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const asked = indexedDB.deleteDatabase('poker-logger');
        asked.onsuccess = () => resolve();
        asked.onerror = () => reject(asked.error);
      }),
  );
  await first!.goto('about:blank');
}

async function openTwice(page: Page): Promise<[Page, Page]> {
  const other = await page.context().newPage();
  await other.clock.setFixedTime(new Date('2026-12-26T19:00:00Z'));
  return [page, other];
}

test('Whatever the player does, the page says what may have been saved, and only that', async ({ page, app }) => {
  test.setTimeout(180_000);
  const seed = Number(process.env.DOUBTS_SEED ?? 8);
  const sequences = Number(process.env.DOUBTS_SEQUENCES ?? 100);
  const random = randomFrom(seed);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
  const seen = {
    doubts: 0, settled: 0, 'an add with an edit undecided': 0, 'on their way': 0, 'late together': 0, 'transfers in doubt': 0,
    kept: 0, 'kept with equal values': 0, dismissed: 0, discarded: 0, 'sent again': 0, 'opened again': 0, 'lost with its page': 0,
    'seen to by the other page': 0, 'a failed edit once more "Not saved"': 0,
    // Of edits sent while another try is undecided: how they ended.
    'an edit meanwhile saved': 0, 'an edit meanwhile refused': 0, 'an edit meanwhile unanswered': 0,
  };
  const pages = await openTwice(page);

  /** A failure asked of the fake that no save has met yet: one that ends in a question doesn't. */
  let failureWaits = false;

  /** The cases that have come up too seldom for the test to mean anything. */
  const tooSeldom = () =>
    Object.entries(seen).filter(([what, times]) => times <= (/^(a failed|seen|an edit)/.test(what) ? 2 : 10));

  // Which steps there are to pick from depends on what has loaded by then, so how often a rare
  // case comes up isn't fixed by the seed: it goes on for longer when one hasn't.
  for (let sequence = 0; sequence < sequences || (tooSeldom().length > 0 && sequence < 2 * sequences); sequence += 1) {
    app.answerNormally();
    await clearPhone(pages);
    resetSheet(app, SHEET);
    const expected = new Expected();
    // Mostly one kind and one row, so that adds and edits keep meeting on the same values.
    const kind = pick(['session', 'transfer']);
    const other = kind === 'session' ? 'transfer' : 'session';
    const list = kind === 'session' ? 'Sessions' : 'Transfers';
    const openApp = async (it: Page) => {
      await it.goto(`/#${kind}s`);
      await expect(it.locator('td a').first()).toBeVisible();
    };
    for (const it of pages) await openApp(it);
    const steps: string[] = [];
    let unanswered = 0;
    /** The answers held back, with the page each is for: each lets its save answer, and waits until the page has it. */
    const late = new Map<() => Promise<void>, number>();

    /** Taps what sends a save, and has it answered now, later or never. */
    const save = async (at: number, tap: () => Promise<void>, addAnyway: boolean, by: Parameters<Expected['send']>[3]) => {
      // An edit that fails for certain while another try is undecided is rare, and matters.
      const isEdit = 'form' in by && by.form.row !== 'a';
      const undecided = expected.tries.some((t) => t.unknown || t.from !== null);
      const meanwhile = isEdit && undecided;
      const how = meanwhile ? pick(['did-not-happen', 'did-not-happen', 'did-not-happen', 'did-not-happen', 'did-not-happen', 'ok', 'ok',
        'unknown-and-written', 'unknown-and-not-written', '403', 'no answer'] as const) : pick(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'did-not-happen', 'did-not-happen', 'unknown-and-written', 'unknown-and-written',
        'unknown-and-written', 'unknown-and-not-written', 'unknown-and-not-written', '403', '502', 'no answer'] as const);
      const never = how === 'no answer' && unanswered < 2; // Chromium has six connections to a server
      const isLate = !never && !(meanwhile && how === '403') && late.size < 2 && random() < 0.7;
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
      const requested = pages[at]!.waitForRequest((r) => r.method() !== 'GET', { timeout: 5000 });
      await tap();
      const request = await requested.catch(() => {
        throw new Error(`seed ${seed}, sequence ${sequence}: nothing was sent after ${steps.join(', ')}`);
      });
      const words = sentBy(request);
      const isAdd = !('form' in by) || by.form.row === 'a';
      seen['an add with an edit undecided'] += Number(isAdd && expected.tries.some((t) => t.words === words && t.row !== 'a'));
      const answered = expected.send(at, words, addAnyway, by);
      await expect.poll(() => app.requests.slice(before).some(isWrite), { intervals: [2, 5] }).toBe(true);
      if (isLate) await expect.poll(() => held.length, { intervals: [2, 5] }).toBe(1);

      const finish = async () => {
        late.delete(finish);
        held[0]?.release();
        const response = (await request.response())!;
        const body = await response.json().catch(() => ({}));
        if (response.status() === 500) failureWaits = false;
        answered(body.kind, response.status());
        seen['an edit meanwhile saved'] += Number(meanwhile && body.kind === 'edited');
        seen['an edit meanwhile refused'] += Number(meanwhile && response.status() === 403);
      };
      seen['an edit meanwhile unanswered'] += Number(meanwhile && never);
      if (never) unanswered += 1;
      else if (isLate) late.set(finish, at);
      else await finish();
      app.answerNormally();
    };

    const check = async () => {
      for (const at of [0, 1]) {
        await expect
          .poll(async () => says(await look(pages[at]!)), {
            message: `seed ${seed}, sequence ${sequence}, page ${at}: ${steps.join(', ')}`,
            intervals: [2, 5, 10, 20, 50],
            timeout: 3000,
          })
          .toEqual(expected.says(at));
      }
    };

    for (let step = 0; step < 28; step += 1) {
      /** What says "Didn't go through" of an edit, in a notice or in the open form of either page. */
      const overshadowed = [0, 1].flatMap((at) => {
        const { form } = expected.pages[at]!;
        const said = expected.says(at);
        return [
          ...expected.tries.filter((t) => t.row !== 'a' && expected.code(t) === 'F').map((t) => t.words),
          ...(form !== null && said.at(-1) === 'form: F' ? [form.sent] : []),
        ];
      });
      // Mostly in one page, so that things come to something there. A form that says it stays
      // open, and the other page sees to what makes it say so.
      const at = random() < (expected.says(0).at(-1) === 'form: F' ? 0.15 : 0.75) ? 0 : 1;
      const it = pages[at]!;
      const shown = await look(it);
      const { form } = expected.pages[at]!;
      const does: [string, () => Promise<unknown>][] = [];
      const can = (name: string, times: number, act: () => Promise<unknown>) => {
        for (let i = 0; i < times; i += 1) does.push([name, act]);
      };
      const goTo = (address: string, selector: string) => async () => {
        await click(it, `${selector}[href="${address}"]`);
        expected.open(at, address);
      };

      /** Whether a failed edit can't say "Not saved" because of this entry. */
      const overshadows = (entry: ModelTry) => entry.unknown && overshadowed.includes(entry.words);
      // Heads for where rules meet: an add while an edit is undecided, an answer while the form asks.
      const undecidedEdit = expected.tries.some((t) => t.row !== 'a');
      const asking = shown.buttons.includes('Save anyway');
      if (form === null) {
        can(`open add ${kind}`, undecidedEdit ? 24 : 4, goTo(`#add-${kind}`, '.add-links a'));
        can(`open add ${other}`, 1, goTo(`#add-${other}`, '.add-links a'));
        for (const address of shown.rows.filter((r) => /-[23]$/.test(r))) {
          can(`open ${address}`, address.endsWith('2') ? 8 : 1, goTo(address, 'td a'));
        }
        if (!shown.rows.some((r) => r.includes(kind))) can(list, 6, () => click(it, 'nav a', list));
        if (shown.loadFailed) can('try again', 8, () => click(it, '.load-error button'));

        // The entries, on screen in the order they were first sent.
        const cards = shown.notices.filter((n) => n.entry);
        const entries = expected.tries.filter((t) => t.entry);
        cards.forEach((card, nth) => {
          const entry = entries[nth]!;
          const matters = overshadows(entry) || expected.pages[1 - at]!.form?.its === entry ? 6 : 1;
          const tap = (name: string) => () => click(it, `section .notice:nth-of-type(${nth + 1}) button`, name);
          for (const name of ['Retry', 'Save anyway']) {
            if (!card.buttons.includes(name)) continue;
            can(`${name} ${entry.words}`, 6 * matters, async () => {
              seen['sent again'] += 1;
              await save(at, tap(name), name === 'Save anyway', { entry });
            });
          }
          if (card.buttons.includes('Edit')) {
            can(`edit ${entry.words}`, 3, async () => {
              await tap('Edit')();
              expected.open(at, UNSAVED, entry);
              const [first] = (await look(it)).typed;
              expect(entry.words, 'what was typed').toContain(entry.words.includes('hours') ? `${first} hours` : `$${first}`);
            });
          }
          if (card.buttons.includes('Discard')) {
            can(`discard ${entry.words}`, 5 * matters, async () => {
              await tap('Discard')();
              await tap('Yes, discard it')();
              expected.drop(entry);
              seen.discarded += 1;
            });
          }
        });
      } else {
        if (!shown.saving && !shown.buttons.some((b) => b.startsWith('Back'))) {
          for (const first of [true, false]) {
            can(first ? 'type' : 'type other values', first ? 6 : 1, async () => {
              await typeShared(it, first);
              expected.typed(at);
            });
          }
        }
        for (const name of ['Save', 'Save anyway']) {
          const shared = ['150', '300', '400'].includes(shown.typed.at(-1)!);
          if (!shown.typed.includes('') && shown.buttons.includes(name)) {
            const tap = () => click(it, 'entry-form .actions button', name);
            can(name, shared ? 16 : 1, () => save(at, tap, name === 'Save anyway', { form }));
          }
        }
        const leave = shown.buttons.find((b) => ['Cancel', 'Close', 'Don’t save', 'Back to the list', 'Back'].includes(b));
        if (leave !== undefined) {
          can(leave, shown.saving ? 6 : 2, async () => {
            await click(it, 'entry-form .actions button', leave);
            if (leave === 'Don’t save' && form.address === UNSAVED) await click(it, 'entry-form .actions button', 'Yes, discard it');
            expected.leave(at);
            if (leave === 'Don’t save') expected.drop(form.its!);
          });
        }
        can('leave for the list', 1, async () => {
          await click(it, 'nav a', list);
          expected.leave(at);
        });
      }
      for (const [finish] of late) can('a late answer comes', asking || overshadowed.length > 0 ? 30 : 1, finish);
      const others = shown.notices.filter((n) => !n.entry && n.buttons.includes('Dismiss'));
      if (others.length > 0 && random() < 0.3) {
        const chosen = pick(others);
        const words = WORDS.exec(chosen.text)![0];
        can('dismiss a notice', 5, async () => {
          await click(it, '.notice:not(section .notice) button:enabled', 'Dismiss', others.indexOf(chosen));
          const { told } = expected.pages[at]!;
          const notice = told.find((n) => `${n.row}${n.code} ${n.words}` === `${chosen.row}${codeOf(chosen.text)} ${words}`);
          if (notice !== undefined) told.splice(told.indexOf(notice), 1);
          else expected.drop(expected.tries.find((t) => !t.entry && t.row === chosen.row && t.words === words && expected.code(t) === codeOf(chosen.text))!);
          seen.dismissed += 1;
        });
      }
      if (random() < 0.15) {
        can('change a row in the sheet', 2, async () => app.sheet.changeRow('sessions', 3, ['2026-03-10', pick([5, 6, 7]), 100]));
      }
      if (random() < 0.15) {
        can('close the app and open it again', 3, async () => {
          seen['lost with its page'] += Number(expected.tries.some((t) => t.from === at));
          for (const [finish, of] of late) if (of === at) late.delete(finish);
          failureWaits = false; // it may have been met by a save whose answer is lost now
          await it.goto('about:blank');
          await openApp(it);
          expected.reopen(at);
          seen['opened again'] += 1;
        });
      }

      const doubts = () => expected.tries.filter((t) => t.unknown);
      const saidBefore = [0, 1].map((at) => expected.says(at));
      const doubtsBefore = doubts().length;
      const [name, act] = pick(does);
      steps.push(`${at === 0 ? '' : 'other page: '}${name}`);
      await act();
      const entries = expected.tries.filter((t) => t.entry).map((t) => t.words);
      seen.settled += Number(doubts().length < doubtsBefore);
      seen.doubts += Number(doubts().length > 0);
      seen['transfers in doubt'] += Number(doubts().some((t) => !t.words.includes('hours')));
      seen['on their way'] += Number(expected.tries.some((t) => t.from !== null));
      seen['late together'] += Number(late.size > 1);
      seen.kept += Number(entries.length > 0);
      seen['kept with equal values'] += Number(new Set(entries).size < entries.length);
      seen['a failed edit once more "Not saved"'] += Number(
        // In a notice about a row, or in a form: only an edit's stays open.
        saidBefore.some((said, at) => said.some((line) => /^(\d+|form: )F/.test(line) && expected.says(at).includes(line.replace('F', 'N')))),
      );
      await check();
    }
    for (const [finish] of late) await finish(); // each takes itself off
    await check();
    seen['seen to by the other page'] += expected.gone;
  }
  if (process.env.DOUBTS_SEED) console.log(seen);
  // The sequences reached what they are for.
  expect(tooSeldom()).toEqual([]);
});

type Form = 'add' | 'edit 2' | 'edit 3';

/**
 * How the first try ends (down) and the second (across), and what the page then says. By
 * row, `a` for the add, each notice's letter as in Code; last, what the open form says of its
 * own try, - for nothing. An add that isn't saved closes its form, and is said by the first screen.
 */
const PAIRS: { one: Form; other: Form; table: string }[] = [
  { one: 'edit 2', other: 'add', table: `
                    | saved   | saved anyway | matching | failed  | lost    | on its way
    lost            | 2N aS - | aS -         | =        | 2M aF - | 2M aM - | 2M W
    lost on screen  | 2N aS - | aS -         | =        | 2M aF - | 2M aM - | 2M W
    on its way again| 2W aS - | 2M aS -      | 2M =     | 2M aF - | 2M aM - | 2M W
    on its way      | 2W aS - | 2W aS -      | 2W =     | 2W aF - | 2W aM - | 2W W
    failed          | 2N aS - | 2N aS -      | 2N =     | 2N aN - | 2F aM - | 2F W
    failed again    | 2N aS - | aS -         | =        | 2M aF - | 2M aM - | 2M W` },
  { one: 'edit 2', other: 'edit 3', table: `
                    | saved   | changed | failed | lost | on its way
    lost            | 2M 3S - | 2M ≠    | 2M F   | 2M M | 2M W
    lost on screen  | 2M 3S - | 2M ≠    | 2M F   | 2M M | 2M W
    on its way again| 2M 3S - | 2M ≠    | 2M F   | 2M M | 2M W
    on its way      | 2W 3S - | 2W ≠    | 2W F   | 2W M | 2W W
    failed          | 2N 3S - | 2N ≠    | 2N N   | 2F M | 2F W
    failed again    | 2M 3S - | 2M ≠    | 2M F   | 2M M | 2M W` },
  { one: 'add', other: 'edit 2', table: `
                    | saved   | changed | failed | lost | on its way
    lost            | 2S aM - | aM ≠    | aM F   | aM M | aM W
    lost on screen  | 2S aM - | aM ≠    | aM F   | aM M | aM W
    on its way again| 2S aM - | aM ≠    | aM F   | aM M | aM W
    on its way      | 2S aW - | aW ≠    | aW F   | aW M | aW W
    failed          | 2S aN - | aN ≠    | aN N   | aF M | aF W
    failed again    | 2S aM - | aM ≠    | aM F   | aM M | aM W` },
];

/**
 * What another page of the app says where the first says `cell`: the same of every try, but
 * nothing of what the first was told of saves that ended, and the open form's try as a notice.
 * Once the first page has closed, what was on its way from there may have been saved.
 */
function elsewhere(cell: string, other: Form, closed: boolean): string {
  const notices = cell.split(' ');
  const form = notices.pop()!;
  const row = other === 'add' ? 'a' : other.at(-1);
  const all = notices.filter((n) => !n.endsWith('S'));
  if (['M', 'W', '='].includes(form)) all.push(`${row}${form}`);
  return [...all.map((n) => (closed ? n.replace('W', 'M') : n)).sort(), '-'].join(' ');
}

test('What the page says of one try, whatever becomes of another of the same values', async ({ page, app }) => {
  test.setTimeout(180_000);
  type End = 'lost' | 'lost on screen' | 'on its way again' | 'on its way' | 'failed' | 'failed again' | 'saved' | 'saved anyway' | 'matching' | 'changed';
  const X = ['2026-12-26', 300] as const;
  const pages = await openTwice(page);
  const [, otherPage] = pages;

  /** As addTransfer and editTransfer do, but by script: there are 96 cases. */
  const openForm = async (form: Form) => {
    if (form === 'add') await click(page, '.add-links a', 'Add Transfer');
    else await click(page, `td a[href="#edit-transfer-${form.at(-1)}"]`);
    await typeShared(page, true);
  };
  const press = (name: string) => click(page, 'entry-form .actions button', name);
  /** Sends the first try again: from its form, or from the first screen for an add, whose form has closed. */
  const again = async (one: Form) => {
    if (one === 'add') await click(page, 'section .notice button', 'Edit');
  };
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
  /** Saves, leaves the form, and only then lets the answer come, by script too. */
  const saveAndLeave = async (fail: 'did-not-happen' | 'unknown-and-not-written') => {
    app.sheet.failNext(fail, 'write');
    const held = app.holdAnswers(isWrite);
    await press('Save');
    await expect.poll(() => held.length, { intervals: [2, 5] }).toBe(1);
    app.answerNormally();
    await press('Close');
    const answered = page.waitForResponse((r) => r.request().method() !== 'GET');
    held[0]!.release();
    await answered;
    // No longer on its way: it can be seen to.
    await expect.poll(async () => (await look(page)).notices.some((n) => n.buttons.length > 0), { intervals: [2, 5] }).toBe(true);
  };
  const first: Partial<Record<End, (form: Form) => Promise<void>>> = {
    lost: () => saveAndLeave('unknown-and-not-written'),
    'lost on screen': async (form) => {
      await save('Save', 'unknown-and-not-written');
      if (form !== 'add') await press('Cancel');
    },
    'on its way again': async (form) => {
      await save('Save', 'unknown-and-not-written');
      await again(form);
      await saveUnanswered();
      await press('Close');
    },
    'on its way': async () => {
      await saveUnanswered();
      await press('Close');
    },
    failed: () => saveAndLeave('did-not-happen'),
    'failed again': async (form) => {
      await save('Save', 'unknown-and-not-written');
      await again(form);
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
  const inLetters = async (it: Page): Promise<string> =>
    says(await look(it))
      .map((said) => (said.startsWith('form: ') ? said.slice(6).replace(/none|nothing/, '-') : said.split(' ')[0]!))
      .join(' ');

  for (const { one, other, table } of PAIRS) {
    const [heads, ...lines] = table.trim().split('\n').map((line) => line.split('|').map((cell) => cell.trim()));
    const ends = heads!.slice(1);
    for (const [end, ...expected] of lines) {
      for (const [i, answer] of ends.entries()) {
        const [cell, name] = [expected[i]!, `${one} ${end}, then ${other} ${answer}`];
        resetSheet(app, { transfers: [...SHEET.transfers, ['2026-01-02', 500]] });
        await clearPhone(pages);
        for (const it of pages) {
          await it.goto('/#transfers');
          await expect(it.locator('td a').first()).toBeVisible();
        }
        await openForm(one);
        await first[end as End]!(one);
        if (other !== 'add') await click(page, 'nav a', 'Transfers');
        await openForm(other);
        await second[answer as End]!(other);

        const intervals = [2, 5, 10, 20, 50];
        await expect.poll(() => inLetters(page), { message: name, intervals }).toBe(cell);
        await expect.poll(() => inLetters(otherPage), { message: `${name}, in another page`, intervals }).toBe(elsewhere(cell, other, false));
        await page.goto('about:blank');
        await expect.poll(() => inLetters(otherPage), { message: `${name}, once closed`, intervals }).toBe(elsewhere(cell, other, true));
        await page.goto('/#transfers');
        await expect(page.locator('td a').first()).toBeVisible();
        await expect.poll(() => inLetters(page), { message: `${name}, opened again`, intervals }).toBe(elsewhere(cell, other, true));
      }
    }
  }
});
