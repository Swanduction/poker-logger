// What the page is given to show: which figures and lists, worked out from what the sheet
// holds and a Period.
import type { ResultsAnswer } from '../server/answers.ts';
import type { SheetContents } from '../sheet/index.ts';
import { calculateStats, inDateOrder, type Period } from './index.ts';

/** Everything the sheet holds, with the figures for `period`. `madeUp` says whether its rows are invented. */
export function answerFor({ smoothingRate, ...contents }: SheetContents, period: Period, madeUp: boolean): ResultsAnswer {
  const sessions = inDateOrder(contents.sessions);
  return { ...contents, sessions, stats: calculateStats({ ...contents, sessions, smoothingRate }, period), madeUp };
}
