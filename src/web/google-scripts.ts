// Google's two scripts: Identity Services, which opens the sign-in window, and the file
// picker. They are always loaded from Google, which allows no copies, and only when asked for,
// so the page never waits for them. Typed here is only what sign-in.ts uses of them.
import { signal } from '@angular/core';

/** Google's answer to a request for a token. All of it is from outside: check it. */
export interface TokenAnswer {
  access_token?: unknown;
  /** In seconds. */
  expires_in?: unknown;
  /** The permissions given, with spaces between. */
  scope?: unknown;
}

export interface PickerAnswer {
  action?: unknown;
  docs?: { id?: unknown }[];
}

export interface Picker {
  setVisible(visible: boolean): void;
  /** Takes it off the page for good. */
  dispose(): void;
}

interface PickerBuilder {
  addView(view: object): PickerBuilder;
  setAppId(projectNumber: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setOrigin(origin: string): PickerBuilder;
  setSelectableMimeTypes(types: string): PickerBuilder;
  setTitle(title: string): PickerBuilder;
  setCallback(callback: (answer: PickerAnswer) => void): PickerBuilder;
  build(): Picker;
}

declare global {
  interface Window {
    google: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            prompt: '' | 'select_account';
            include_granted_scopes: boolean;
            callback: (answer: TokenAnswer) => void;
            error_callback: (error: { type?: unknown }) => void;
          }): { requestAccessToken(): void };
        };
      };
      picker: {
        PickerBuilder: new () => PickerBuilder;
        DocsView: new (viewId: string) => { setMode(mode: string): object };
        DocsViewMode: { LIST: string };
        ViewId: { SPREADSHEETS: string };
        Action: { PICKED: string; CANCEL: string; ERROR: string };
      };
    };
    gapi: {
      load(name: 'picker', how: { callback: () => void; onerror: () => void; timeout: number; ontimeout: () => void }): void;
    };
  }
}

/** How long a script may take before it counts as failed. One that comes later is still used. */
const LIMIT_MS = 20_000;

export class GoogleScript {
  readonly #address: string;
  readonly #prepare: () => Promise<void>;
  readonly #state = signal<'loading' | 'ready' | 'failed'>('loading');
  #asked = false;

  readonly state = this.#state.asReadonly();

  /** `prepare` does what is left once the script has run. */
  constructor(address: string, prepare: () => Promise<void> = async () => {}) {
    this.#address = address;
    this.#prepare = prepare;
  }

  /** Asks Google for it, unless it is there or on its way. */
  ask(): void {
    if (this.#asked && this.#state() !== 'failed') return;
    this.#asked = true;
    this.#state.set('loading');
    const script = document.createElement('script');
    const failed = () => {
      clearTimeout(limit);
      // Another one, asked for since, may have come.
      if (this.#state() !== 'ready') this.#state.set('failed');
    };
    const limit = setTimeout(failed, LIMIT_MS);
    script.src = this.#address;
    script.async = true;
    script.onerror = failed;
    script.onload = () =>
      this.#prepare().then(() => {
        clearTimeout(limit);
        this.#state.set('ready');
      }, failed);
    document.head.append(script);
  }
}

export const identityScript = (): GoogleScript => new GoogleScript('https://accounts.google.com/gsi/client');

export const pickerScript = (): GoogleScript =>
  new GoogleScript(
    'https://apis.google.com/js/api.js',
    () =>
      new Promise((resolve, reject) => {
        const failed = () => reject(new Error('the picker did not load'));
        window.gapi.load('picker', { callback: resolve, onerror: failed, timeout: LIMIT_MS, ontimeout: failed });
      }),
  );
