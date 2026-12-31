// The last answer loaded for each Period, kept on the phone for when the PC can't be
// reached. The page keeps them, not the service worker, so that they are always shown for
// what they are. Failing to keep one is no trouble to the player: it is only a copy.
import { answerTo, inStore } from './database.ts';
import type { PeriodChoice } from './periods.ts';
import type { Loaded } from './results.ts';

/** Raise it when ResultsAnswer or Loaded changes: what an older build kept is then ignored. */
const SHAPE = 2;
/** How many custom Periods are kept, the last loaded. Each named one always is. */
const CUSTOM_KEPT = 8;

type Kept = Loaded & { shape: number };

const keyOf = (choice: PeriodChoice): string =>
  choice.kind === 'custom' ? `custom ${choice.from} ${choice.to}` : choice.kind;

/** Those of this build's shape, the last loaded first. */
const allKept = async (store: IDBObjectStore): Promise<Kept[]> =>
  (await answerTo<Kept[]>(store.getAll())).filter((k) => k?.shape === SHAPE).sort((a, b) => b.loadedAt - a.loadedAt);

export async function keepFigures(loaded: Loaded): Promise<void> {
  await inStore('figures', 'readwrite', async (store) => {
    await answerTo(store.put({ ...loaded, shape: SHAPE } satisfies Kept, keyOf(loaded.choice)));
    const all = await allKept(store);
    const tooMany = all.filter(({ choice }) => choice.kind === 'custom').slice(CUSTOM_KEPT);
    // Made-up figures end with the switch to the player's own sheet, and one sheet's with the pick of another.
    const ofAnotherSheet = all.filter(({ answer, sheet }) => answer.madeUp !== loaded.answer.madeUp || sheet !== loaded.sheet);
    await Promise.all([...tooMany, ...ofAnotherSheet].map(({ choice }) => answerTo(store.delete(keyOf(choice)))));
  }).catch(() => {});
}

interface Found {
  /** The last answer for the choice asked for. */
  chosen: Loaded | null;
  /** The last for any, whose lists hold everything. */
  newest: Loaded | null;
  /** Whether there is one for that choice, but of another build's shape. */
  ofOtherVersion: boolean;
}

export const keptFigures = (choice: PeriodChoice): Promise<Found> =>
  inStore('figures', 'readonly', async (store) => {
    const all = await allKept(store);
    const chosen = all.find((k) => keyOf(k.choice) === keyOf(choice)) ?? null;
    const ofOtherVersion = chosen === null && (await answerTo(store.count(keyOf(choice)))) > 0;
    return { chosen, newest: all[0] ?? null, ofOtherVersion };
  }).catch(() => ({ chosen: null, newest: null, ofOtherVersion: false }));

export async function forgetFigures(): Promise<void> {
  await inStore('figures', 'readwrite', (store) => answerTo(store.clear())).catch(() => {});
}
