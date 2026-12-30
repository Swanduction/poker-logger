// Which sheet the player is looking at: made-up data (true), their own (false), or none yet
// (null). What the page knows can change a moment before it is redrawn, and while a finger is
// down on a button, so a yes counts only when all three were the same: what was on screen when
// the press began, what is on screen now, and what the page knows.
import { afterRenderEffect, inject, Injectable } from '@angular/core';
import { Results } from './results.ts';

@Injectable({ providedIn: 'root' })
export class OnScreen {
  readonly #results = inject(Results);
  #drawn: boolean | null = null;
  /** What was on screen when the press now under way began. */
  #pressed: { over: boolean | null } | null = null;

  constructor() {
    afterRenderEffect(() => {
      this.#drawn = this.#results.madeUp();
    });
    const begin = () => (this.#pressed = { over: this.#drawn });
    document.addEventListener('pointerdown', (event) => event.isPrimary && begin(), { capture: true });
    document.addEventListener('keydown', ({ key, repeat }) => [' ', 'Enter'].includes(key) && !repeat && begin(), { capture: true });
    // On its way up, so after the button's own listener.
    document.addEventListener('click', () => (this.#pressed = null));
  }

  /** The sheet on screen, whatever has been loaded since it was drawn. */
  get drawn(): boolean | null {
    return this.#drawn;
  }

  /** Whether the sheet stayed the same from the start of the press that is being answered until now. */
  steady(): boolean {
    const over = this.#pressed === null ? this.#drawn : this.#pressed.over;
    return over === this.#drawn && this.#drawn === this.#results.madeUp();
  }
}
