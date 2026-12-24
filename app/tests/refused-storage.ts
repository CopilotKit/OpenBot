/**
 * A BROWSER THAT REFUSES ITS STORAGE, FOR A TEST, ON `window`, WHERE THE APP READS IT.
 *
 * The app reads `localStorage` and `sessionStorage` only through shared/browser-storage.ts, which
 * reads `window[kind]` and, where there is no window, keeps memory instead. So storage given to
 * `globalThis` in a test with no DOM is never read: was-signed-in.test.ts and invitation-link.test.ts
 * stubbed it that way, their "refused" cases passed against memory without ever meeting a refusal,
 * and their "nothing is stored" cases read what an earlier test had kept (the shuffled run, seed
 * 215851512). Every refusal here is put on `window`, and a file that uses one registers happy-dom,
 * whose storage is a real `Storage`.
 *
 * Nothing here needs undoing: after every test, tests/support/each-test-starts-clean.ts gives the
 * window its own storage back and empties it.
 *
 * tests/storage-stubs.test.ts fails a test file that gives `globalThis` or `window` a storage any
 * other way.
 */
type Kind = "localStorage" | "sessionStorage";

/** How a browser refuses a page its storage as the property is read. */
export const REFUSED_AS = {
  /** Chrome, with site data blocked: these words, for either kind. */
  Chrome: (kind: Kind) =>
    `Failed to read the '${kind}' property from 'Window': Access is denied for this document.`,
  /** Firefox and Safari. */
  "Safari and Firefox": () => "The operation is insecure.",
  /** Some WebKit web views give no storage at all. */
  "a web view with none": () => null,
} as const;

export type Refusal = keyof typeof REFUSED_AS;

/** The window the app reads storage from, which must be a registered DOM's. */
function theWindow(): Window & typeof globalThis {
  if (typeof window === "undefined" || window !== globalThis)
    throw new Error(
      "There is no window here to refuse storage on, so the app would read memory instead and the test would prove nothing. Register happy-dom first: GlobalRegistrator.register() in the file's beforeAll.",
    );
  return window;
}

/** The browser refuses this storage as it is read, the way `how` does. */
export function refuseStorage(kind: Kind, how: Refusal): void {
  const words = REFUSED_AS[how](kind);
  Object.defineProperty(theWindow(), kind, {
    configurable: true,
    get() {
      if (words === null) return null;
      throw new DOMException(words, "SecurityError");
    },
  });
}

/**
 * The browser's storage as it was, with every write written down: for a test that holds a writer to
 * writing only when what it keeps changes (app/tests/local-storage-writes.test.ts). Gives back the
 * writes, key and value, in order, as they happen.
 */
export function recordStorageWrites(kind: Kind): Array<[string, string]> {
  const at = theWindow();
  const own = at[kind];
  // A storage of the DOM's own kind, holding what the window's held, in its place for this test.
  const recording = new at.Storage();
  for (const key of Object.keys(own))
    recording.setItem(key, own.getItem(key) ?? "");
  const writes: Array<[string, string]> = [];
  const write = recording.setItem.bind(recording);
  Object.defineProperty(recording, "setItem", {
    configurable: true,
    value: (key: string, value: string) => {
      writes.push([key, String(value)]);
      write(key, value);
    },
  });
  Object.defineProperty(at, kind, { configurable: true, get: () => recording });
  return writes;
}

/**
 * The browser gives the storage and reads it, but refuses to change it: a write throws as a full
 * storage's does (QuotaExceededError), and so does a removal or a clear, as a storage the person
 * blocked after the page loaded does.
 */
export function refuseStorageWrites(kind: Kind): void {
  const at = theWindow();
  const own = at[kind];
  // A storage of the DOM's own kind, holding what the window's held, in its place for this test.
  const refusing = new at.Storage();
  for (const key of Object.keys(own))
    refusing.setItem(key, own.getItem(key) ?? "");
  for (const method of ["setItem", "removeItem", "clear"] as const)
    Object.defineProperty(refusing, method, {
      configurable: true,
      value: () => {
        throw new DOMException(
          `Failed to execute '${method}' on 'Storage': Setting the value exceeded the quota.`,
          "QuotaExceededError",
        );
      },
    });
  Object.defineProperty(at, kind, { configurable: true, get: () => refusing });
}
