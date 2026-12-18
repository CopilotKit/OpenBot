/*
 * THE BROWSER'S STORAGE, OR MEMORY WHEN THE BROWSER REFUSES IT. Every read and write of
 * `localStorage` and `sessionStorage` in the web app and OpenBot Desktop goes through here
 * (biome-plugins/storage-through-browser-storage.grit fails any other).
 *
 * A browser refuses a page its storage when the person blocks site data (Chrome's "Don't allow
 * sites to save data", Firefox's cookie blocking, an administrator's policy, some privacy
 * extensions), and in some in-app browsers. It refuses by throwing as the property is read
 * (Chrome: "Failed to read the 'localStorage' property from 'Window': Access is denied for this
 * document"; Firefox and Safari: "The operation is insecure"), or by giving `null` (some WebKit web
 * views). OpenBot Cloud's sign-in page fell to "This page couldn't be shown" on every such browser from
 * 1.2.8 to 1.2.22: the theme read `window.localStorage` while the page was first drawn.
 *
 * Here a refused storage is a `Storage` held in memory for as long as the page is open, so the app
 * works fully and only forgets between visits, as ChatGPT, Claude, Gemini and Grok do with site data
 * blocked (measured 14 Dec 2026: each loads and chats, with no notice).
 */

/** A `Storage` held in memory: the methods, `length`, and items read and written as properties. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  const methods: Record<string, unknown> = {
    getItem: (key: unknown) => items.get(String(key)) ?? null,
    setItem: (key: unknown, value: unknown) => {
      items.set(String(key), String(value));
    },
    removeItem: (key: unknown) => {
      items.delete(String(key));
    },
    clear: () => items.clear(),
    key: (index: unknown) => [...items.keys()][Number(index)] ?? null,
  };
  const base: object =
    typeof Storage === "function" ? Object.create(Storage.prototype) : {};
  return new Proxy(base, {
    get(target, property) {
      if (typeof property === "symbol") return Reflect.get(target, property);
      if (property === "length") return items.size;
      if (Object.hasOwn(methods, property)) return methods[property];
      if (items.has(property)) return items.get(property);
      return Reflect.get(target, property);
    },
    set(_target, property, value) {
      if (typeof property === "symbol") return false;
      items.set(property, String(value));
      return true;
    },
    deleteProperty(_target, property) {
      if (typeof property === "string") items.delete(property);
      return true;
    },
    has(target, property) {
      return (
        (typeof property === "string" && items.has(property)) ||
        Reflect.has(target, property)
      );
    },
    ownKeys() {
      return [...items.keys()];
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property !== "string" || !items.has(property))
        return undefined;
      return {
        value: items.get(property),
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
  }) as Storage;
}

type Kind = "localStorage" | "sessionStorage";

const fallback: Partial<Record<Kind, Storage>> = {};
/** The memory storages handed out here, so they are never taken for the browser's own. */
const inMemory = new WeakSet<object>();

/** The browser's own storage of this kind, or null when it is refused, missing or not a browser. */
function browserStorageOf(kind: Kind): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    const own = window[kind] ?? null;
    return own && !inMemory.has(own) ? own : null;
  } catch {
    return null;
  }
}

/**
 * The storage of this kind: the browser's own, read afresh each call, or, where the browser refuses
 * it, one held in memory for the rest of this page's life.
 */
function storage(kind: Kind): Storage {
  const own = browserStorageOf(kind);
  if (own) return own;
  if (!fallback[kind]) {
    fallback[kind] = memoryStorage();
    inMemory.add(fallback[kind]);
  }
  return fallback[kind];
}

/** `localStorage`, or memory where the browser refuses it. */
export function localStore(): Storage {
  return storage("localStorage");
}

/** `sessionStorage`, or memory where the browser refuses it. */
export function sessionStore(): Storage {
  return storage("sessionStorage");
}

/**
 * `sessionStorage` only when it outlives a reload: the browser's own, or null where it is refused.
 * For a guard that must hold across a reload or a redirect ("load again once", "try a silent sign-in
 * once"): memory would forget it on the next load, and the page would reload or redirect forever.
 */
export function lastingSessionStore(): Storage | null {
  return browserStorageOf("sessionStorage");
}

/**
 * Empties the storage held in memory, as a page just loaded has it. A page's memory goes when the
 * page does, so the app never calls this; the test preload does before every test
 * (tests/support/each-test-starts-clean.ts), because every test in a process is the same page, and
 * what one test kept here was still there for the next (was-signed-in.test.ts, seed 215851512).
 */
export function forgetStorageHeldInMemory(): void {
  for (const kept of Object.values(fallback)) kept?.clear();
}

/**
 * Gives `window.localStorage` and `window.sessionStorage` the memory storage wherever the browser
 * refuses its own, so code that is not ours (a library that reads `localStorage` itself) meets
 * working storage too. The app calls it first, before anything else is imported.
 */
export function installStorageFallback(): void {
  if (typeof window === "undefined") return;
  for (const kind of ["localStorage", "sessionStorage"] as const) {
    if (browserStorageOf(kind)) continue;
    try {
      Object.defineProperty(window, kind, {
        value: storage(kind),
        configurable: true,
        enumerable: true,
        writable: false,
      });
    } catch {
      // A browser that won't let the name be given: our own code still reads through `storage`.
    }
  }
}
