/**
 * A LINK OPENBOT DESKTOP COULDN'T OPEN IS SAID ON THE PAGE, NEVER DROPPED.
 *
 * PostHog, Nov 25 to Dec 12 2026: OpenBot Desktop's page reported "Command plugin:shell|open not
 * allowed by ACL" 186 times, and "Command plugin:opener|open_url not allowed by ACL" besides. Tauri's
 * own link scripts asked the system to open a link and dropped the answer: a refusal was a promise
 * nobody handled, and the link did nothing the person could see.
 *
 * Drawn as the window draws it: the window's own shim (desktop/src-tauri/src/outside-links.js) on
 * the app's page, the page's real listener (`useDesktopLinkNotOpened`) and its toasts, and Tauri's
 * IPC at `__TAURI_INTERNALS__`, refusing the opener as Tauri does, with a string. The window's guard
 * says the same thing with the script `outside_links::not_opened_script` writes, run here as is.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { Toaster } from "@/components/ui/toast";
import {
  DESKTOP_LINK_NOT_OPENED,
  useDesktopLinkNotOpened,
} from "@/lib/desktop/link-not-opened";
import { setProblemClock } from "@/lib/desktop/problems";
import { settleReactWork } from "./settle-react-work";

const SHELL = join(import.meta.dir, "../../desktop/src-tauri/src");
const SHIM = readFileSync(join(SHELL, "outside-links.js"), "utf8");
const OUTSIDE_LINKS_RS = readFileSync(join(SHELL, "outside_links.rs"), "utf8");

/** Tauri's words for a command a page isn't granted, as PostHog recorded them. */
const REFUSED = "Command plugin:opener|open_url not allowed by ACL";

type Call = { command: string; args?: Record<string, unknown> };
type DesktopPage = Window & {
  __openbotNavigate?: (to: string) => void;
  __openbotOutsideLinks?: boolean;
  __openbotConnected?: boolean;
  __openbotFrameSources?: string;
  __TAURI_INTERNALS__?: unknown;
};

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/channel/one" });
  process.on("unhandledRejection", onUnhandled);
});
beforeEach(() => {
  unhandled.length = 0;
  setProblemClock();
});
afterEach(() => {
  cleanup();
  const page = window as DesktopPage;
  page.__openbotOutsideLinks = false;
  page.__TAURI_INTERNALS__ = undefined;
  page.__openbotNavigate = undefined;
});
afterAll(async () => {
  process.off("unhandledRejection", onUnhandled);
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The Desktop window on the app's page: Tauri's IPC, refusing the opener, and the window's shim. */
function inTheDesktop(): Call[] {
  const calls: Call[] = [];
  const page = window as DesktopPage;
  page.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      // Tauri hands the page a refusal as a string, never an Error.
      if (command === "plugin:opener|open_url") return Promise.reject(REFUSED);
      return Promise.resolve(null);
    },
  };
  page.__openbotNavigate = () => {};
  page.__openbotOutsideLinks = false;
  page.__openbotConnected = false;
  page.__openbotFrameSources = "";
  // biome-ignore lint/security/noGlobalEval: the desktop window evaluates this shim in the page's global scope; the test must run it the same way.
  globalThis.eval(SHIM);
  return calls;
}

function Page() {
  useDesktopLinkNotOpened();
  return (
    <>
      <a href="mailto:support@open.bot" target="_blank" rel="noreferrer">
        Email support
      </a>
      <Toaster />
    </>
  );
}

/** The error toast that names `url`: the app's one toast manager outlives each test's page. */
function errorToast(url = "mailto:support@open.bot"): Element | undefined {
  return [
    ...document.querySelectorAll('[data-slot="toast"][data-type="error"]'),
  ].find((toast) => toast.textContent?.includes(url));
}

test("a mail link the system refused is said on the page, with the address to copy", async () => {
  const calls = inTheDesktop();
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
    configurable: true,
  });
  const view = render(<Page />);

  fireEvent.click(view.getByRole("link", { name: "Email support" }));

  await waitFor(() => expect(errorToast()).toBeDefined());
  expect(
    calls.filter((call) => call.command === "plugin:opener|open_url"),
  ).toEqual([
    {
      command: "plugin:opener|open_url",
      args: { url: "mailto:support@open.bot" },
    },
  ]);
  fireEvent.click(view.getByRole("button", { name: "Copy link" }));
  await waitFor(() => expect(copied).toEqual(["mailto:support@open.bot"]));
  // Kept for the troubleshooting logs, in the desktop app's own log too.
  expect(
    calls.some(
      (call) =>
        call.command === "plugin:openbot-desktop|record_problem" &&
        String(
          (call.args?.problem as { message?: string } | undefined)?.message,
        ).includes(REFUSED),
    ),
  ).toBe(true);
  // And nothing is left for the page's error reporting as a promise nobody handled.
  await settleReactWork();
  expect(unhandled).toEqual([]);
});

test("a site the browser refused, as the window's guard says it, is said on the page too", async () => {
  inTheDesktop();
  render(<Page />);
  // `outside_links::not_opened_script`'s script, as its own test pins it.
  const script = `window.dispatchEvent(new CustomEvent("${DESKTOP_LINK_NOT_OPENED}", { detail: {"url":"https://docs.open.bot/bots","said":"Failed to open URL"}, cancelable: true }));`;
  let heard = true;
  act(() => {
    // biome-ignore lint/security/noGlobalEval: the desktop window evaluates this script in the page; the test must run it the same way.
    heard = globalThis.eval(script) as boolean;
  });
  await waitFor(() =>
    expect(errorToast("https://docs.open.bot/bots")).toBeDefined(),
  );
  // Cancelled: the page said it.
  expect(heard).toBe(false);
});

test("the page listens under the name the shell sends", () => {
  const sent = /pub const NOT_OPENED: &str = "([^"]+)";/.exec(
    OUTSIDE_LINKS_RS,
  )?.[1];
  expect(sent).toBe(DESKTOP_LINK_NOT_OPENED);
  expect(SHIM).toContain(`new CustomEvent("${DESKTOP_LINK_NOT_OPENED}"`);
});
