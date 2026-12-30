// The player's sign-in to Google, and the sheet they picked: the only code of the page that
// stores or reads the token. The token leaves this file in two ways: to Google's picker, and
// through `tokens`, which goes to the sheet module and nowhere else.
//
// Google gives a page a token for about an hour, and a new one only through a window of its
// own, which the browser lets a page open only within a tap. So renew() must be called in the
// tap itself, before anything that takes time.
//
// Neither Google's window nor its picker has to answer: the player can leave the window open
// behind the app, and a picker that fails to load says nothing. No limit of time tells that
// from a slow one, so the page never gives up on either: the player does, with the next tap
// or with closePicker().
//
// Both are kept on the phone, for the next time the app is opened and for its other open pages.
// Where the phone refuses to keep them, they last as long as the page. So they do where its
// storage doesn't answer: the page waits a moment for it, and uses an answer that comes later,
// except over what the player did or Google refused meanwhile.
import { computed, Injectable, signal } from '@angular/core';
import type { TokenSource } from '../sheet/google-api.ts';
import { answerTo, inStore, inTime } from './database.ts';
import { identityScript, pickerScript, type Picker, type PickerAnswer, type TokenAnswer } from './google-scripts.ts';
import { GOOGLE } from './google-settings.ts';

/** Leave to open the files the player picks, and no others. */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** A token counts as run out this long before it does, so that it outlasts a save. */
const EARLY_MS = 5 * 60_000;
/** Google's own word for how long a token lasts, should an answer not say. */
const LASTS_S = 3600;

const RUN_OUT = 'Your Google sign-in has run out.';
/** Google shows another account's refusal in its own window, so the page may see only that it was closed. */
const WHICH_ACCOUNT = 'Sign in with the Google account that made the app’s Google project.';

interface Token {
  token: string;
  /** When Google ends it, by the phone's clock, in milliseconds. */
  until: number;
}

/** What is kept, each under its own key. */
interface Kept {
  token: Token;
  sheet: string;
}

@Injectable({ providedIn: 'root' })
export class SignIn {
  readonly #identity = identityScript();
  readonly #picker = pickerScript();
  readonly #token = signal<Token | null>(null);
  readonly #sheet = signal<string | null>(null);
  /** The phone's clock when last looked at. */
  readonly #now = signal(Date.now());
  readonly #known = signal(false);
  /** Ends the wait for Google's window, with why there is no token, or null when there is one. */
  readonly #endWindow = signal<((why: string | null) => void) | null>(null);
  /** Takes the picker off the screen, with the ID that was picked, or null and what to say of it. */
  readonly #endPicker = signal<((picked: string | null, say?: string) => void) | null>(null);
  /** What came of the last window or picker, when that needs a word. */
  readonly #outcome = signal<string | null>(null);
  /** The script a tap came too early for. */
  readonly #tooEarlyFor = signal<'sign-in' | 'picker' | null>(null);
  readonly #unkept = signal<ReadonlySet<keyof Kept>>(new Set());
  /** Whether the phone has ever said what it keeps. */
  readonly #answered = signal(false);
  /** The tokens Google refused, which the phone may still hold. */
  readonly #refused = new Set<string>();
  /** What this page got from the player and isn't on the phone, as far as is known: also what is on its way there. */
  readonly #notThere = new Set<keyof Kept>();
  /** Whether the last window ended without a token, perhaps for the wrong account. */
  #endedBadly = false;
  #runsOut: ReturnType<typeof setTimeout> | undefined;
  readonly #otherPages = new BroadcastChannel('poker-logger: sign-in');

  /**
   * Whether the phone has said what it keeps, or took too long to: until then, nobody knows
   * whether the player is signed in.
   */
  readonly known = this.#known.asReadonly();
  /** Whether there is a sign-in that will outlast a save. */
  readonly usable = computed(() => this.#lasts(this.#token(), this.#now()));
  /** The ID of the picked sheet. */
  readonly sheet = this.#sheet.asReadonly();
  /** Whether Google's picker is open, also one that shows nothing. */
  readonly picking = computed(() => this.#endPicker() !== null);
  /** Whether the phone doesn't keep the sign-in or the picked sheet, or has never said what it keeps. */
  readonly unkept = computed(() => this.#unkept().size > 0 || (this.#known() && !this.#answered()));
  /** What the player should know about the way to Google, or null. */
  readonly message = computed(() => {
    if (this.#endWindow() !== null) return LEFT_OPEN;
    const needed = this.usable() ? 'picker' : 'sign-in';
    const what = needed === 'picker' ? 'Google’s file picker' : 'Google’s sign-in';
    const state = (needed === 'picker' ? this.#picker : this.#identity).state();
    if (state === 'failed') return `${what} could not be loaded. Check your connection, then tap again.`;
    if (this.#tooEarlyFor() !== needed) return this.#outcome();
    return state === 'loading' ? `${what} is still getting ready. Tap again in a moment.` : `${what} is ready. Tap again.`;
  });

  /** Called when there is a sign-in or another sheet that no call of this page's gave: another page's, or a late one, from Google or the phone. */
  onChanged: () => void = () => {};

  constructor() {
    this.#otherPages.onmessage = () => void this.#hearOthers();
    addEventListener('online', () => this.#askAgain());
  }

  /** Asks Google for its scripts. Once the first screen is on the page, not before. */
  loadScripts(): void {
    this.#identity.ask();
    this.#picker.ask();
  }

  /**
   * Looks at the clock and at what the phone keeps, as when the player comes back to the app,
   * and asks again for a script that failed. What isn't on the phone yet, it is given again.
   */
  async refresh(): Promise<void> {
    if (this.#known()) this.#askAgain();
    const answered = await this.#read();
    this.#known.set(true);
    if (!answered) return;
    const [token, sheet] = [this.#token(), this.#sheet()];
    if (this.#notThere.has('token') && token !== null) void this.#keep('token', token);
    if (this.#notThere.has('sheet') && sheet !== null) void this.#keep('sheet', sheet);
  }

  /**
   * Opens Google's window for a new token. Call it within the tap. Gives whether there is one
   * now; if not, `message` says why. With a window open already it starts over in that one,
   * and the call before gives false.
   */
  async renew(): Promise<boolean> {
    if (this.picking() || !this.#has('sign-in')) return false;
    const before = this.#endWindow();
    if (before !== null) {
      this.#endedBadly = true; // it may be stuck on the wrong account
      before(GIVEN_UP);
    }
    const failed = await new Promise<string | null>((resolve) => {
      const end = (why: string | null) => {
        if (this.#endWindow() === end) this.#endWindow.set(null);
        resolve(why);
      };
      this.#endWindow.set(end);
      try {
        window.google.accounts.oauth2
          .initTokenClient({
            client_id: GOOGLE.clientId,
            scope: SCOPE,
            // '' shows only what Google still has to ask, so a renewal needs no second tap. The
            // choice of account is for the first time, and for after a window that ended badly.
            prompt: this.#sheet() === null || this.#endedBadly ? 'select_account' : '',
            include_granted_scopes: false,
            callback: (answer) => {
              const token = tokenIn(answer);
              if (token === null) end(`Google did not sign you in. ${WHICH_ACCOUNT}`);
              else this.#receive(token);
            },
            error_callback: ({ type }) => end(whyNoWindow(type)),
          })
          .requestAccessToken();
      } catch {
        end('Google’s sign-in window could not be opened. Tap again.');
      }
    });
    if (failed === null) return true;
    if (failed === GIVEN_UP) return false;
    if (failed !== BLOCKED) this.#endedBadly = true;
    this.#outcome.set(failed);
    return false;
  }

  /**
   * Opens Google's picker. Gives whether a sheet was picked, the same one again included. Needs
   * a usable sign-in. There is never more than one: while it is open, closePicker() is the way out.
   */
  async pick(): Promise<boolean> {
    this.#now.set(Date.now());
    const token = this.#token();
    if (this.picking() || !this.usable() || token === null || !this.#has('picker')) return false;
    const picked = await new Promise<string | null>((resolve) => {
      let picker: Picker | null = null;
      const end = (id: string | null, say: string | null = null) => {
        if (this.#endPicker() !== end) return; // an answer from one that was given up on
        this.#endPicker.set(null);
        this.#outcome.set(say);
        if (say !== null) takeAway(picker); // it closes by itself only when it was used
        resolve(id);
      };
      this.#endPicker.set(end);
      try {
        const { PickerBuilder, DocsView, DocsViewMode, ViewId, Action } = window.google.picker;
        picker = new PickerBuilder()
          .addView(new DocsView(ViewId.SPREADSHEETS).setMode(DocsViewMode.LIST))
          .setSelectableMimeTypes('application/vnd.google-apps.spreadsheet')
          .setTitle('Pick your poker sheet')
          .setAppId(GOOGLE.projectNumber) // without it, picking gives the app no access
          .setDeveloperKey(GOOGLE.apiKey)
          .setOAuthToken(token.token)
          .setOrigin(location.origin)
          .setCallback(({ action, docs }: PickerAnswer) => {
            if (action === Action.CANCEL) return end(null);
            if (action === Action.ERROR) return end(null, PICKER_FAILED);
            if (action !== Action.PICKED) return; // it also says when it has loaded
            const id = docs?.[0]?.id;
            if (typeof id === 'string' && id !== '') end(id);
            else end(null, PICKER_FAILED);
          })
          .build();
        picker.setVisible(true);
      } catch {
        end(null, PICKER_FAILED);
      }
    });
    if (picked === null) return false;
    this.#sheet.set(picked);
    void this.#keep('sheet', picked);
    return true;
  }

  /** Closes a picker that the player can't use or no longer wants. Its pick() gives false, and `message` says what to do. */
  closePicker(): void {
    this.#endPicker()?.(null, PICKER_CLOSED);
  }

  /** For the sheet module, and nobody else. */
  readonly tokens: TokenSource = {
    token: async () => {
      if (!this.#lasts(this.#token(), Date.now())) await this.#read(); // another page may have renewed it
      const token = this.#token();
      if (token === null || !this.usable()) throw new Error(RUN_OUT);
      return token.token;
    },
    refused: (token) => {
      this.#refused.add(token);
      if (this.#token()?.token === token) this.#token.set(null);
      void this.#forget(token);
    },
  };

  #lasts(token: Token | null, now: number): boolean {
    return token !== null && now < token.until - EARLY_MS;
  }

  /** Whether the script for this is there. If not, asks for it, and `message` says so. */
  #has(what: 'sign-in' | 'picker'): boolean {
    const script = what === 'picker' ? this.#picker : this.#identity;
    this.#outcome.set(null);
    this.#tooEarlyFor.set(script.state() === 'ready' ? null : what);
    script.ask();
    return script.state() === 'ready';
  }

  #askAgain(): void {
    for (const script of [this.#identity, this.#picker]) if (script.state() === 'failed') script.ask();
  }

  /** Takes a token from Google, whichever window it is from, however late. */
  #receive(token: Token): void {
    const wasUsable = this.usable();
    this.#endedBadly = false;
    this.#outcome.set(null);
    this.#use(token);
    void this.#keep('token', token);
    const waiting = this.#endWindow();
    if (waiting !== null) waiting(null);
    else if (!wasUsable) this.onChanged();
  }

  #use(token: Token | null): void {
    this.#token.set(token);
    this.#now.set(Date.now());
    clearTimeout(this.#runsOut);
    if (token !== null) this.#runsOut = setTimeout(() => this.#now.set(Date.now()), token.until - EARLY_MS - Date.now());
  }

  /**
   * Takes over what the phone keeps, where that is newer than what this page has. Gives whether
   * the phone answered in time. If it answers later, that is taken over then.
   */
  async #read(): Promise<boolean> {
    const reading = inStore('sign-in', 'readonly', async (store) => ({
      token: await answerTo<Token | undefined>(store.get('token' satisfies keyof Kept)),
      sheet: await answerTo<string | undefined>(store.get('sheet' satisfies keyof Kept)),
    }))
      .catch(() => ({ token: undefined, sheet: undefined }))
      .then((kept) => this.#takeOver(kept));
    if ((await inTime(reading)) !== undefined) return true;
    void reading.then((changed) => {
      if (changed) this.onChanged();
    });
    return false;
  }

  /** Gives whether that made a difference. */
  #takeOver({ token, sheet }: Partial<Kept>): boolean {
    const before = { usable: this.usable(), sheet: this.#sheet() };
    this.#answered.set(true);
    const newer = token !== undefined && !this.#refused.has(token.token) && token.until > (this.#token()?.until ?? 0);
    if (newer) this.#noteKept('token', true);
    this.#use(newer ? token : this.#token());
    if (sheet !== undefined && !this.#notThere.has('sheet')) this.#sheet.set(sheet);
    if (this.usable()) this.#endWindow()?.(GIVEN_UP); // another page was quicker, or the phone was slow
    if (token !== undefined && !this.#lasts(token, Date.now())) void this.#forget(token.token);
    return this.usable() !== before.usable || this.#sheet() !== before.sheet;
  }

  /** Another page has changed what the phone keeps. */
  async #hearOthers(): Promise<void> {
    const before = { usable: this.usable(), sheet: this.#sheet() };
    await this.#read();
    if (this.usable() && (!before.usable || this.#sheet() !== before.sheet)) this.onChanged();
  }

  /** Gives the phone something to keep. Where it lands only later, what has taken its place meanwhile stays. */
  async #keep<K extends keyof Kept>(key: K, value: Kept[K]): Promise<void> {
    this.#notThere.add(key);
    const current = () => (key === 'token' ? this.#token() : this.#sheet()) === value;
    const note = (kept: boolean) => {
      // Given again meanwhile, it may be there though this time it was refused or not answered.
      if (!current() || !this.#notThere.has(key)) return;
      this.#noteKept(key, kept);
      if (kept) this.#otherPages.postMessage(null); // only that something changed: they read it themselves
    };
    const writing = inStore('sign-in', 'readwrite', async (store) => {
      if (current()) await answerTo(store.put(value, key));
    }).then(
      () => true,
      () => false,
    );
    void writing.then(note);
    if ((await inTime(writing)) === undefined) note(false);
  }

  #noteKept(key: keyof Kept, kept: boolean): void {
    if (kept) this.#notThere.delete(key);
    this.#unkept.update((all) => new Set(kept ? [...all].filter((k) => k !== key) : [...all, key]));
  }

  /** Takes a token that is no use any more off the phone, unless a newer one is there. */
  async #forget(token: string): Promise<void> {
    await inStore('sign-in', 'readwrite', async (store) => {
      const kept = await answerTo<Token | undefined>(store.get('token'));
      if (kept?.token === token) await answerTo(store.delete('token'));
    }).catch(() => {}); // it is no use to anybody, and `#refused` remembers it
  }
}

/** Takes a picker off the screen, as far as it lets itself be. */
function takeAway(picker: Picker | null): void {
  try {
    picker?.setVisible(false);
    picker?.dispose();
  } catch {
    // It has gone already.
  }
}

/** Never shown: another window, or another page, has taken over. */
const GIVEN_UP = 'given up';
const LEFT_OPEN = `Google’s window is still open. Finish signing in there, or tap again to start over. ${WHICH_ACCOUNT}`;
const PICKER_FAILED = 'Google’s file picker did not work. Tap again.';
const PICKER_CLOSED =
  'Google’s file picker was closed before you picked a sheet. Tap to open it again. If it stays empty or shows an error, check your connection, and that the app’s Google project has the Google Picker API on and a key that allows this page.';
const BLOCKED = 'Your browser blocked Google’s window. Allow pop-ups for this page, then tap again.';

/** What Google's script says when its window gives no answer. */
function whyNoWindow(type: unknown): string {
  if (type === 'popup_failed_to_open') return BLOCKED;
  // Also said of a window that is open but that the browser hides from the page.
  if (type === 'popup_closed') {
    return `Google’s window was closed or left before you were signed in. If it is still open, finish there; if not, tap again. ${WHICH_ACCOUNT}`;
  }
  return `Google did not sign you in. ${WHICH_ACCOUNT}`;
}

/** The token in Google's answer, or null when it is a refusal, or gives no leave to open the sheet. */
function tokenIn({ access_token: token, expires_in: seconds, scope }: TokenAnswer): Token | null {
  if (typeof token !== 'string' || token === '' || !String(scope).split(' ').includes(SCOPE)) return null;
  return { token, until: Date.now() + (Number(seconds) || LASTS_S) * 1000 };
}
