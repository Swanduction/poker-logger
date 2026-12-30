// The page's results: the Period the player chose, the last answers from the sheet (through
// whichever ResultsSource the page has), and what went wrong. Every component that shows
// results reads them here. While none can be loaded they are the last ones this phone loaded,
// and the page says so.
//
// The last load() wins: starting one drops whichever was on its way, so an older answer
// can never replace a newer one.
import { computed, inject, Injectable, signal } from '@angular/core';
import { ApiError, type ResultsAnswer } from './api.ts';
import { formatMoment } from './format.ts';
import { inTime } from './database.ts';
import { forgetFigures, keepFigures, keptFigures } from './kept-figures.ts';
import { choiceLabel, periodOf, sameChoice, todayOnPhone, type PeriodChoice } from './periods.ts';
import { RESULTS_SOURCE } from './results-source.ts';

/** An answer with the choice it was loaded for, so its label always matches its figures. */
export interface Loaded {
  choice: PeriodChoice;
  answer: ResultsAnswer;
  /** When, by the phone's clock, in milliseconds. */
  loadedAt: number;
  /** The ID of the sheet they are from, where the player picks it. */
  sheet?: string;
  /** Whether they come from what the phone kept, not from a load of this page's own. */
  kept?: true;
}

/** How long a load may take before the page says that it is still checking, in milliseconds. */
const SLOW_MS = 3000;

/** Why the last load failed. */
interface Trouble {
  kind: 'failed' | 'unreachable' | 'refused';
  /** For the player. */
  message: string;
  /** What was being loaded. */
  choice: PeriodChoice;
  /** Whether the phone holds figures for it that only another version of the app can show. */
  ofOtherVersion?: boolean;
}

@Injectable({ providedIn: 'root' })
export class Results {
  readonly #source = inject(RESULTS_SOURCE);
  readonly #chosen = signal<PeriodChoice>({ kind: 'all-time' });
  readonly #last = signal<Loaded | null>(null);
  /** Figures kept on the phone for a Period, when an answer for another one is newer. */
  readonly #kept = signal<Loaded | null>(null);
  /** Stays until a load succeeds, so that whatever is on screen meanwhile is never taken for current. */
  readonly #trouble = signal<Trouble | null>(null);
  /** Whether something was saved that the answer on screen may not include. */
  readonly #savedSince = signal(false);
  #underWay: AbortController | null = null;
  /** The sheet that the last load was of. */
  #sheet: string | undefined;
  /** Tells every other open page that access was refused. */
  readonly #otherPages = new BroadcastChannel('poker-logger: refused');

  readonly chosen = this.#chosen.asReadonly();
  /** The last answer, whichever Period it was for: its lists hold everything. */
  readonly lists = this.#last.asReadonly();
  /** The chosen Period's figures, or null while there are none for it. */
  readonly figures = computed(
    () => [this.#last(), this.#kept()].find((l) => l !== null && sameChoice(l.choice, this.#chosen())) ?? null,
  );
  readonly loading = signal(false);
  /** Whether the sheet's data is made up, or null while nothing has said so. Figures on screen are never of the other kind. */
  readonly madeUp = signal<boolean | null>(null);
  /** When something last said so: older figures kept on the phone don't change it. */
  #madeUpSince = 0;
  /** Whether a load is taking long enough that the figures on screen need a word about it. */
  readonly slow = signal(false);
  /** Whether the phone hasn't said yet what it has kept for the chosen Period. */
  readonly askingPhone = signal(false);

  constructor() {
    this.#otherPages.onmessage = () => this.#refuse();
  }

  /** Chooses a Period and loads it. */
  choose(choice: PeriodChoice): Promise<void> {
    this.#chosen.set(choice);
    return this.load();
  }

  /** Loads afresh after a save. Until a load succeeds, a failing one says the save landed. */
  loadAfterSave(): Promise<void> {
    this.#savedSince.set(true);
    return this.load();
  }

  /** What went wrong with the last load, given what is on screen all the same; null when nothing did. */
  trouble(shown: Loaded | null): string | null {
    const trouble = this.#trouble();
    if (trouble === null) return null;
    const { kind, message, choice, ofOtherVersion } = trouble;
    if (kind === 'refused') return message;
    if (shown === null) {
      if (!sameChoice(choice, this.#chosen())) return null; // the chosen one is still loading
      const label = choiceLabel(this.#chosen());
      if (ofOtherVersion) {
        return `${message} ${label} was kept on this phone by another version of the app, and this one can’t show it.`;
      }
      return kind === 'unreachable'
        ? `${message} ${label} ${choice.kind === 'custom' ? 'is not kept' : 'was never loaded'} on this phone, so there is nothing to show for it.`
        : `${label} could not be loaded. ${message}`;
    }
    const what = this.#savedSince()
      ? 'Your entry was saved, but the figures are out of date: they could not be refreshed.'
      : 'Your results could not be refreshed.';
    return `${what} ${message} These were loaded on ${formatMoment(shown.loadedAt)} and may be out of date.`;
  }

  /** Loads the chosen Period afresh, keeping its figures on screen meanwhile. Asks nothing while the source isn't ready. */
  async load(): Promise<void> {
    this.#underWay?.abort();
    const mine = new AbortController();
    this.#underWay = mine;
    const replaced = () => this.#underWay !== mine;

    const choice = this.#chosen();
    const period = periodOf(choice, todayOnPhone());
    const sheet = this.#source.sheet();
    if (sheet !== this.#sheet) {
      // What is on screen, and what went wrong, was of another sheet.
      this.#sheet = sheet;
      for (const ofIt of [this.#last, this.#kept, this.#trouble]) ofIt.set(null);
    }
    this.slow.set(false);
    if (!this.#source.ready()) {
      this.loading.set(false);
      if (this.figures() === null) await this.#showKeptInTime(choice, replaced);
      return;
    }
    this.loading.set(true);
    if (this.#source.opensWithKept && this.figures() === null) void this.#showKeptInTime(choice, replaced);
    const slow = setTimeout(() => this.slow.set(!replaced()), SLOW_MS);
    try {
      const answer = await this.#source.results(period, mine.signal);
      if (replaced()) return;
      const loaded: Loaded = { choice, answer, loadedAt: Date.now(), ...(sheet === undefined ? {} : { sheet }) };
      this.#isMadeUp(answer.madeUp, loaded.loadedAt);
      this.#last.set(loaded);
      this.#kept.set(null);
      this.#savedSince.set(false); // a save starts a load of its own, so the last one began after it
      this.#trouble.set(null);
      void keepFigures(loaded);
    } catch (err) {
      if (replaced()) return;
      if (!(err instanceof ApiError)) {
        this.#trouble.set({ kind: 'failed', message: 'Something went wrong in the app.', choice });
        throw err; // a fault of the page's own: the console gets it too
      }
      if (err.status === 403) {
        this.refused();
        return;
      }
      if (err.madeUp !== null) this.#isMadeUp(err.madeUp, Date.now());
      let ofOtherVersion = false;
      if ((err.unreachable || this.#source.opensWithKept) && this.figures() === null) {
        ofOtherVersion = await this.#showKeptInTime(choice, replaced);
        if (replaced()) return;
      }
      if (!this.#source.ready()) return; // the sign-in ran out on the way, which the page says itself
      this.#trouble.set({ kind: err.unreachable ? 'unreachable' : 'failed', message: err.message, choice, ofOtherVersion });
    } finally {
      clearTimeout(slow);
      if (!replaced()) {
        this.loading.set(false);
        this.slow.set(false);
      }
    }
  }

  /**
   * showKept(), but on the page without a server waited for no longer than the phone's
   * storage may take. What it gives later is still shown.
   */
  async #showKeptInTime(choice: PeriodChoice, replaced: () => boolean): Promise<boolean> {
    const showing = this.#showKept(choice, replaced);
    return this.#source.opensWithKept ? ((await inTime(showing)) ?? false) : showing;
  }

  /**
   * Shows what the phone has kept for `choice`, unless a load was quicker. Gives whether it
   * holds figures for it that only another version of the app can show.
   */
  async #showKept(choice: PeriodChoice, replaced: () => boolean): Promise<boolean> {
    this.askingPhone.set(true);
    const { chosen, newest, ofOtherVersion } = await keptFigures(choice);
    if (!replaced()) this.askingPhone.set(false);
    if (replaced() || this.figures() !== null) return false;
    // Another page may have loaded them, from the other sheet, since this one last heard which it is.
    if (newest !== null && newest.loadedAt >= this.#madeUpSince) this.#isMadeUp(newest.answer.madeUp, newest.loadedAt);
    const ofThisSheet = (l: Loaded | null): Loaded | null =>
      l !== null && l.answer.madeUp === this.madeUp() && l.sheet === this.#source.sheet() ? { ...l, kept: true } : null;
    this.#kept.set(ofThisSheet(chosen));
    if (this.#last() === null) this.#last.set(ofThisSheet(newest));
    return ofOtherVersion;
  }

  /**
   * The server refused access, to a load or to a save. Whoever is asking may not be the
   * player, so no figures stay on the screen of any open page or on the phone, whatever a later
   * load says.
   */
  refused(): void {
    this.#otherPages.postMessage(null);
    this.#refuse();
  }

  #refuse(): void {
    this.#underWay?.abort();
    this.#underWay = null;
    this.loading.set(false);
    this.slow.set(false);
    this.#last.set(null);
    this.#kept.set(null);
    void forgetFigures();
    this.#trouble.set({
      kind: 'refused',
      message: 'Access was refused: this app is open only to its owner’s Tailscale account.',
      choice: this.#chosen(),
    });
  }

  /**
   * Whether what this phone last loaded was the player's own sheet: for an entry saved before the
   * page shows anything. Had it been made-up data, that would say nothing of the entry: the app
   * goes from there to the own sheet, and the player saw neither when they typed it.
   */
  async lastLoadedOwn(): Promise<boolean> {
    return (await keptFigures(this.#chosen())).newest?.answer.madeUp === false;
  }

  /** Notes which kind of data the sheet holds, and takes figures of the other kind off the screen. */
  #isMadeUp(madeUp: boolean, since: number): void {
    this.#madeUpSince = since;
    this.madeUp.set(madeUp);
    for (const figures of [this.#last, this.#kept]) {
      if (figures() !== null && figures()!.answer.madeUp !== madeUp) figures.set(null);
    }
  }
}
