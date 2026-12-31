// Where the page's results come from (results.ts). The page's entry says which: the server
// (main.ts), or the player's sheet itself (live.ts).
import { InjectionToken } from '@angular/core';
import type { Period } from '../stats/index.ts';
import type { ResultsAnswer } from './api.ts';

export interface ResultsSource {
  /** Everything the sheet holds, with the figures for `period`. Rejects with an ApiError. */
  results(period: Period, signal: AbortSignal): Promise<ResultsAnswer>;
  /** Whether it can be asked now. While it can't, a load only shows what the phone has kept. */
  ready(): boolean;
  /** The ID of the sheet that would be asked, or undefined where there is only one. Figures of another are never shown. */
  sheet(): string | undefined;
  /** Whether the last figures kept on the phone are shown while it is asked, not only once it fails. */
  readonly opensWithKept: boolean;
}

export const RESULTS_SOURCE = new InjectionToken<ResultsSource>('where the results come from');
