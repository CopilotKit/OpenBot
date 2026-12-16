/**
 * WHERE THE PERSON'S KEPT LISTS LIVE IN THIS BROWSER: IndexedDB, not `localStorage`.
 *
 * A kept copy (lib/persisted-reads.ts) is tens to hundreds of KB. WebKit keeps `localStorage` in a
 * SQLite database in WAL mode, and overwriting a value over 1 KB leaves a read open that stops every
 * checkpoint until the page's last tab closes or the app quits, so each overwrite adds the whole
 * value to `localstorage.sqlite3-wal` for good (WebKit bug 322337,
 * https://bugs.webkit.org/show_bug.cgi?id=322337; SQLiteStorageArea.cpp). OpenBot Desktop and Safari
 * both run on WebKit. TanStack Query's own docs put a large persisted cache in IndexedDB
 * (https://tanstack.com/query/latest/docs/framework/react/plugins/createAsyncStoragePersister), as
 * web.dev does anything over a few KB (https://web.dev/articles/storage-for-the-web).
 *
 * The async `getItem`/`setItem`/`removeItem` TanStack's async persister takes, over one object store.
 * Every call resolves, never rejects: a browser that refuses IndexedDB (a private window, blocked site
 * data) keeps nothing, and the screens read from the server as they always did.
 */
const DATABASE = "openbot-kept-reads";
const STORE = "reads";

function openDatabase(): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") {
        resolve(undefined);
        return;
      }
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const database = await openDatabase();
  if (!database) return undefined;
  return new Promise((resolve) => {
    const done = (value: T | undefined) => {
      database.close();
      resolve(value);
    };
    try {
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => done(request.result);
      transaction.onerror = () => done(undefined);
      transaction.onabort = () => done(undefined);
    } catch {
      done(undefined);
    }
  });
}

export const keptReadsStore = {
  async getItem(key: string): Promise<string | null> {
    const value = await inStore("readonly", (store) => store.get(key));
    return typeof value === "string" ? value : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await inStore("readwrite", (store) => store.put(value, key));
  },
  async removeItem(key: string): Promise<void> {
    await inStore("readwrite", (store) => store.delete(key));
  },
  /** Every kept copy, whoever's: signing out leaves none behind. */
  async clear(): Promise<void> {
    await inStore("readwrite", (store) => store.clear());
  },
};
