// The page's results straight from the player's sheet, read with their own sign-in.
import { inject, Injectable, signal } from '@angular/core';
import { createGoogleSheet } from '../sheet/google.ts';
import { SheetError } from '../sheet/index.ts';
import { answerFor } from '../stats/answer.ts';
import type { Period } from '../stats/index.ts';
import { ApiError, type ResultsAnswer } from './api.ts';
import type { ResultsSource } from './results-source.ts';
import { SignIn } from './sign-in.ts';

/**
 * Past the browser's own cache: that holds a request back while the same one is still open, so
 * a read that hangs would hold up the next. It would also keep the sheet's rows on the phone.
 */
const fetchAfresh: typeof fetch = (address, init) => fetch(address, { ...init, cache: 'no-store' });

@Injectable({ providedIn: 'root' })
export class SheetResults implements ResultsSource {
  readonly #signIn = inject(SignIn);
  readonly #sheetAtFault = signal(false);

  readonly opensWithKept = true;
  /** Whether the last load failed for the sheet itself, so that picking one may help. */
  readonly sheetAtFault = this.#sheetAtFault.asReadonly();

  ready(): boolean {
    return this.#signIn.usable() && this.#signIn.sheet() !== null;
  }

  sheet(): string | undefined {
    return this.#signIn.sheet() ?? undefined;
  }

  async results(period: Period, signal: AbortSignal): Promise<ResultsAnswer> {
    const sheet = createGoogleSheet({ sheetId: this.#signIn.sheet()!, tokens: this.#signIn.tokens, fetch: fetchAfresh });
    try {
      const contents = await sheet.read();
      if (!signal.aborted) this.#sheetAtFault.set(false);
      return answerFor(contents, period, sheet.madeUp);
    } catch (err) {
      if (!(err instanceof SheetError)) throw err;
      if (!signal.aborted) this.#sheetAtFault.set(err.ofSheet);
      throw new ApiError(500, err.message);
    }
  }
}
