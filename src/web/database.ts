// What the page keeps on the phone, in one IndexedDB database: the tries to save
// (tries.ts), the last figures loaded (kept-figures.ts), the sign-in and the picked sheet
// (sign-in.ts), and the order of saves (#24). IndexedDB rather than localStorage, because its
// transactions hold between two open pages.

const STORES = ['tries', 'figures', 'sign-in', 'save-order'] as const;

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (opened !== null) return opened;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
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
        opened = null;
      };
      db.onversionchange = letGo;
      db.onclose = letGo; // the player cleared the site's data, say
      resolve(db);
    };
    asked.onerror = () => reject(asked.error);
  });
  opened = opening;
  opening.catch(() => {
    opened = null;
  });
  return opening;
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

export const answerTo = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
