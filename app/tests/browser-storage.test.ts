import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  installStorageFallback,
  lastingSessionStore,
  localStore,
  sessionStore,
} from "@openbot/shared/browser-storage";

/**
 * STORAGE THE BROWSER REFUSES IS MEMORY, AND THE APP GOES ON.
 *
 * A browser that blocks site data throws as `localStorage` or `sessionStorage` is read, with these
 * exact words in Chrome (OpenBot Cloud's sign-in page, 1.2.22, PostHog) and "The operation is
 * insecure." in Firefox and Safari; some WebKit web views give `null`. Every case here is one of
 * those, put on `window` the way the browser has it.
 */

const CHROME =
  "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.";
const SAFARI = "The operation is insecure.";

const real: Partial<
  Record<"localStorage" | "sessionStorage", PropertyDescriptor>
> = {};

/** The descriptor `window` has for `kind`, its own or its prototype's. */
function descriptorOf(kind: "localStorage" | "sessionStorage") {
  for (let at: object | null = window; at; at = Object.getPrototypeOf(at)) {
    const found = Object.getOwnPropertyDescriptor(at, kind);
    if (found) return found;
  }
  return undefined;
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  real.localStorage = descriptorOf("localStorage");
  real.sessionStorage = descriptorOf("sessionStorage");
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

function refuse(kind: "localStorage" | "sessionStorage", how: string | null) {
  Object.defineProperty(window, kind, {
    configurable: true,
    get() {
      if (how === null) return null;
      throw new DOMException(how, "SecurityError");
    },
  });
}

afterEach(() => {
  for (const kind of ["localStorage", "sessionStorage"] as const) {
    const was = real[kind];
    if (was) Object.defineProperty(window, kind, was);
  }
});

describe("the browser's storage, or memory where it is refused", () => {
  test("where the browser allows it, it is the browser's own", () => {
    localStore().setItem("openbot-probe", "kept");
    expect(window.localStorage.getItem("openbot-probe")).toBe("kept");
    window.localStorage.removeItem("openbot-probe");
    expect(lastingSessionStore()).toBe(window.sessionStorage);
  });

  for (const [browser, how] of [
    ["Chrome", CHROME],
    ["Safari and Firefox", SAFARI],
    ["a web view with none", null],
  ] as const)
    test(`refused as ${browser} refuses it: reads and writes work for this page, and nothing throws`, () => {
      refuse("localStorage", how);
      refuse("sessionStorage", how);
      expect(() => localStore().getItem("openbot-theme")).not.toThrow();
      localStore().setItem("openbot-theme", "dark");
      expect(localStore().getItem("openbot-theme")).toBe("dark");
      expect(Object.keys(localStore())).toContain("openbot-theme");
      sessionStore().setItem("openbot-trail", "[]");
      expect(sessionStore().getItem("openbot-trail")).toBe("[]");
      // A guard that must outlive a reload is told there is nothing that does.
      expect(lastingSessionStore()).toBeNull();
      localStore().removeItem("openbot-theme");
      sessionStore().removeItem("openbot-trail");
    });

  test("installed first, a library that reads window.localStorage itself meets memory too", () => {
    refuse("localStorage", CHROME);
    refuse("sessionStorage", CHROME);
    installStorageFallback();
    expect(() => window.localStorage.setItem("library", "1")).not.toThrow();
    expect(window.localStorage.getItem("library")).toBe("1");
    expect(localStore().getItem("library")).toBe("1");
    // Still not taken for storage that outlives the page.
    expect(lastingSessionStore()).toBeNull();
    window.localStorage.removeItem("library");
  });
});
