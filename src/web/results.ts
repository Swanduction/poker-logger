// The page's results: loads them from the API and holds the last answer, for every
// component that shows part of them.
import { Injectable, signal } from '@angular/core';
import { api, ApiError, type ResultsAnswer } from './api.ts';

@Injectable({ providedIn: 'root' })
export class Results {
  /** The last answer, or null when there is none. */
  readonly answer = signal<ResultsAnswer | null>(null);
  readonly loading = signal(false);
  /** Why the last load failed, for the player, or null when it didn't. */
  readonly error = signal<string | null>(null);
  /** Whether the server's data is made up, as far as it has said. */
  readonly madeUp = signal(false);

  async load(): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    try {
      const answer = await api.results();
      this.answer.set(answer);
      this.madeUp.set(answer.madeUp);
      this.error.set(null);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      this.error.set(err.message);
      if (err.madeUp !== null) this.madeUp.set(err.madeUp);
    } finally {
      this.loading.set(false);
    }
  }
}
