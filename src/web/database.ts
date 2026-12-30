// What the page keeps on the phone, in one IndexedDB database: the tries to save
// (tries.ts), the last figures loaded (kept-figures.ts), the sign-in and the picked sheet
// (sign-in.ts), and the order of saves (#24). IndexedDB rather than localStorage, because its
// transactions hold between two open pages.

const STORES = ['tries', 'figures', 'sign-in', 'save-order'] as const;

/**
 * The connection in use. Only one that is open is shared: nothing says that an opening is ever
 * answered, so whoever asks meanwhile opens the database for itself, and never waits for
 * another's. The standard answers openings in the order they were asked for.
 */
let opened: IDBDatabase | null = null;

function open(): Promise<IDBDatabase> {
  if (opened !== null) return Promise.resolve(opened);
  return new Promise((resolve, reject) => {
    // Raise the version only with a change of stores. An older build can't open a newer
    // database, and scripts/live/update may put an older build back.
    const asked = indexedDB.open('poker-logger', 2);
    asked.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!asked.result.objectStoreNames.contains(name)) asked.result.createObjectStore(name);
      }
    };
    asked.onsuccess = () => {
      const db = asked.result;
      const letGo = () => {
        db.close();
        if (opened === db) opened = null;
      };
      db.onversionchange = letGo;
      db.onclose = letGo; // the player cleared the site's data, say
      opened = db;
      resolve(db);
    };
    asked.onerror = () => reject(asked.error);
  });
}

/**
 * Does `work` in one transaction, and resolves once what it wrote is on the disk. Rejects,
 * with nothing written, when the phone refuses any of it. `work` may await only requests.
 */
export async function inStore<R>(
  name: (typeof STORES)[number],
  mode: 'readonly' | 'readwrite',
  work: (store: IDBObjectStore) => Promise<R>,
): Promise<R> {
  const begin = async () => (await open()).transaction(name, mode, { durability: 'strict' });
  const transaction = await begin().catch(begin); // once more, for a connection closed meanwhile
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('the transaction was aborted'));
  });
  done.catch(() => {}); // when `work` fails first, its own error is the one to tell
  try {
    const result = await work(transaction.objectStore(name));
    await done;
    return result;
  } catch (err) {
    try {
      transaction.abort();
    } catch {
      // It had ended already.
    }
    throw err;
  }
}

/** How long the phone may take to answer before the page goes on without it. */
const LIMIT_MS = 2000;

/**
 * Gives what inStore() was asked for, or undefined when the phone takes too long: nothing says
 * that a database answers at all. The next work then gets a connection of its own. What was
 * given up on isn't stopped: its answer may still come, and what it writes may still land,
 * even after later work. So this is not for tries.ts.
 */
export async function inTime<T>(answer: Promise<T>): Promise<T | undefined> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    limit = setTimeout(() => {
      opened = null;
      resolve(undefined);
    }, LIMIT_MS);
  });
  try {
    return await Promise.race([answer, tooLong]);
  } finally {
    clearTimeout(limit);
  }
}

export const answerTo = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
