// The page's results: the Period the player chose, the last answer from the API, and what
// went wrong. Every component that shows results reads them here.
//
// The last load() wins: starting one drops whichever was on its way, so an older answer
// can never replace a newer one.
import { computed, Injectable, signal } from '@angular/core';
import type { Period } from '../stats/index.ts';
import { api, ApiError, type ResultsAnswer } from './api.ts';
import { choiceLabel, periodOf, sameChoice, todayOnPhone, type PeriodChoice } from './periods.ts';

/** An answer with the choice it was loaded for, so its label always matches its figures. */
export interface Loaded {
  choice: PeriodChoice;
  /** The dates the choice covered when it was loaded. */
  period: Period;
  answer: ResultsAnswer;
}

@Injectable({ providedIn: 'root' })
export class Results {
  readonly #chosen = signal<PeriodChoice>({ kind: 'all-time' });
  readonly #last = signal<Loaded | null>(null);
  #underWay: AbortController | null = null;

  readonly chosen = this.#chosen.asReadonly();
  /** The last answer, whichever Period it was for: its lists hold everything. */
  readonly answer = computed(() => this.#last()?.answer ?? null);
  /** The chosen Period's figures, or null while there are none for it. */
  readonly figures = computed(() => {
    const last = this.#last();
    return last !== null && sameChoice(last.choice, this.#chosen()) ? last : null;
  });
  /** Whether something was saved that the answer on screen may not include. */
  #savedSince = false;
  readonly loading = signal(false);
  /** Why the last load failed, for the player, or null when it didn't. */
  readonly error = signal<string | null>(null);
  /** Whether the server's data is made up, as far as it has said. */
  readonly madeUp = signal(false);

  /** Chooses a Period and loads it. */
  choose(choice: PeriodChoice): Promise<void> {
    if (!sameChoice(choice, this.#chosen())) this.error.set(null);
    this.#chosen.set(choice);
    return this.load();
  }

  /** Loads afresh after a save. Until a load succeeds, a failing one says the save landed. */
  loadAfterSave(): Promise<void> {
    this.#savedSince = true;
    return this.load();
  }

  /** Loads the chosen Period afresh, keeping its figures on screen meanwhile. */
  async load(): Promise<void> {
    this.#underWay?.abort();
    const mine = new AbortController();
    this.#underWay = mine;
    const replaced = () => this.#underWay !== mine;

    const choice = this.#chosen();
    const period = periodOf(choice, todayOnPhone());
    this.loading.set(true);
    try {
      const answer = await api.results(period, mine.signal);
      if (replaced()) return;
      this.#last.set({ choice, period, answer });
      this.#savedSince = false; // a save starts a load of its own, so the last one began after it
      this.madeUp.set(answer.madeUp);
      this.error.set(null);
    } catch (err) {
      if (replaced()) return;
      const what =
        this.figures() === null
          ? `${choiceLabel(choice)} could not be loaded.`
          : this.#savedSince
            ? 'Your entry was saved, but the figures are out of date: they could not be refreshed.'
            : 'Your results could not be refreshed. These are the last ones loaded.';
      const known = err instanceof ApiError;
      this.error.set(`${what} ${known ? err.message : 'Something went wrong in the app.'}`);
      if (!known) throw err; // a fault of the page's own: the console gets it too
      if (err.madeUp !== null) this.madeUp.set(err.madeUp);
    } finally {
      if (!replaced()) this.loading.set(false);
    }
  }
}
