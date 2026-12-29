/**
 * EVERY TEST STARTS WHERE THE ONE BEFORE IT STARTED, whatever that test did. The nightly shuffled run
 * (.github/workflows/shuffled-tests.yml) runs the suite in a random order, and its first night found
 * 22 tests that passed only in the order they were written: each read something a test before it
 * changed and did not put back. This puts back, after every test of every file, the three things a
 * test can change for the whole process that bun does not:
 *
 * - THE ENVIRONMENT. `process.env` as it was before the test (and its `beforeEach`) ran: a variable the
 *   test set is removed, one it changed or removed is put back. What a file sets at its top or in its
 *   `beforeAll` is part of "before", so it holds for each of the file's tests. Vitest's `unstubEnvs`
 *   (vitest.dev/config/unstubenvs) does the same for `vi.stubEnv`.
 * - SPIES. `mock.restore()`, as bun's mock docs advise ("in your test preload script", bun.com/docs/test/mocks),
 *   and as Jest's and Vitest's `restoreMocks` do before each test (jestjs.io/docs/configuration#restoremocks-boolean):
 *   every `spyOn` goes back to the real function. So a spy is made in `beforeEach` or in the test, never
 *   at a file's top or in its `beforeAll`, where only the first test would get it. Module mocks
 *   (`mock.module`) are not touched: bun cannot take them back.
 * - THE CLOCK. Fake timers a test turned on are turned off (`jest.useRealTimers()`), and a time it set
 *   (`setSystemTime`) is taken away (`setSystemTime()`), as bun does itself only at the end of a file
 *   (bun.com/docs/test/time). Fake timers a file turned on in its `beforeAll` are left on, with
 *   the time they keep.
 *
 * - THE BROWSER'S STORAGE. Every test starts with a browser that holds nothing: no cookies, nothing in
 *   `localStorage` or `sessionStorage`, and nothing in the memory that shared/browser-storage.ts
 *   keeps where there is no browser storage to read (a test with no DOM, or a refused one). That
 *   memory lives as long as the process, so a sign-in one test remembered was still remembered in
 *   the next (app/tests/was-signed-in.test.ts, red on the shuffled run with seed 215851512). And a
 *   test that gave `window` a storage of its own (app/tests/refused-storage.ts) gets the window's
 *   own back after it. Emptied before each test, as Bun's lifecycle guide and Vitest's and Jest's
 *   DOM setups do with `localStorage.clear()` in a shared `beforeEach` (bun.com/docs/test/lifecycle):
 *   neither empties storage between the tests of a file by itself.
 *
 * Its hooks run before each file's own `beforeEach` and after its own `afterEach`, so a file's own
 * clean-up still runs first.
 *
 * tests/support/each-test-starts-clean.test.ts and app/tests/browser-storage-starts-clean.test.ts
 * hold this to it, and tests/bunfig-preload.test.ts keeps it in every bunfig.toml's list.
 */
import { afterEach, beforeEach, jest, mock, setSystemTime } from "bun:test";
import { forgetStorageHeldInMemory } from "../../shared/browser-storage";

let environment: Record<string, string | undefined> = {};
let fakeTimersBefore = false;

const STORAGE_KINDS = ["localStorage", "sessionStorage"] as const;
type StorageKind = (typeof STORAGE_KINDS)[number];

/** The window, and its storage properties, as they were before the test. */
let storageBefore: {
  window: unknown;
  own: Partial<Record<StorageKind, PropertyDescriptor>>;
} = { window: undefined, own: {} };

/** Cookies, `localStorage` and `sessionStorage` emptied, and the memory kept in their place. */
function emptyTheBrowsersStorage(): void {
  forgetStorageHeldInMemory();
  if (typeof window === "undefined") return;
  for (const kind of STORAGE_KINDS) {
    try {
      (window as { [kind]?: Storage | null })[kind]?.clear?.();
    } catch {
      // A window whose storage is refused holds nothing to empty.
    }
  }
  if (typeof document === "undefined") return;
  /*
   * A cookie is removed with an expiry in the past: happy-dom keeps one written with `max-age=0` as
   * an empty cookie rather than removing it (RFC 6265 §5.3 removes it), and a later test asked with
   * it (second-organization.test.tsx's entry-address cookie).
   */
  for (const pair of document.cookie.split(";")) {
    const name = pair.split("=")[0]?.trim();
    if (!name) continue;
    // biome-ignore lint/suspicious/noDocumentCookie: removing what the last test left, as a browser would.
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
}

/** The descriptors of the storage properties the global object has of its own. */
function ownStorage(): Partial<Record<StorageKind, PropertyDescriptor>> {
  const own: Partial<Record<StorageKind, PropertyDescriptor>> = {};
  for (const kind of STORAGE_KINDS) {
    const found = Object.getOwnPropertyDescriptor(globalThis, kind);
    if (found) own[kind] = found;
  }
  return own;
}

function sameDescriptor(a?: PropertyDescriptor, b?: PropertyDescriptor) {
  if (!a || !b) return a === b;
  return a.value === b.value && a.get === b.get && a.set === b.set;
}

/**
 * The window's own storage back, where the test gave it another. Left alone when the test itself
 * set up or took down a DOM: then the DOM's own registration puts its globals back.
 */
function putTheWindowsStorageBack(): void {
  if (globalThis.window !== storageBefore.window) return;
  const now = ownStorage();
  for (const kind of STORAGE_KINDS) {
    const was = storageBefore.own[kind];
    if (sameDescriptor(now[kind], was)) continue;
    if (was) Object.defineProperty(globalThis, kind, was);
    else delete (globalThis as { [kind]?: unknown })[kind];
  }
}

beforeEach(() => {
  environment = { ...process.env };
  fakeTimersBefore = jest.isFakeTimers();
  emptyTheBrowsersStorage();
  storageBefore = { window: globalThis.window, own: ownStorage() };
});

afterEach(() => {
  for (const name of Object.keys(process.env))
    if (!(name in environment)) delete process.env[name];
  for (const [name, value] of Object.entries(environment))
    if (process.env[name] !== value) process.env[name] = value;

  mock.restore();
  putTheWindowsStorageBack();

  /*
   * The clock goes back to the process's own, which is the machine's (or, on a Date bomb leg,
   * libfaketime's moved one: scripts/date-bomb-time-of-day.ts). Taken from nothing but bun's own
   * state, never compared with another clock: the Date bomb's legs move this one by days, or to a
   * second before midnight, and a comparison read that as a time a test had set.
   */
  if (!fakeTimersBefore) {
    if (jest.isFakeTimers()) jest.useRealTimers();
    setSystemTime();
  }
});
