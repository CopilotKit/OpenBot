import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, waitFor, within } from "@testing-library/react";
import { mockModuleForThisFile } from "./moduleMock";

/*
 * FOUND ON 1.2.0-rc.3, a Mac, after an update: the setup window stayed a plain ground with nothing
 * on it, across two launches, while the page's code was still running. A screen that fails to draw
 * took every screen with it (there was no error boundary) and nothing reached the log.
 *
 * The whole window as `main.tsx` mounts it, with the shell scripted: the update offer beside setup
 * is handed an answer it can't draw (this app's version as an object), as any screen might be.
 */

const calls: Array<{ command: string; args?: unknown }> = [];

await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: unknown) => {
    calls.push({ command, args });
    if (command === "app_update_offer")
      return {
        version: "1.3.0",
        current: { broken: true },
        installing: null,
        updatesItself: true,
      };
    return null;
  },
}));

await mockModuleForThisFile("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
}));

await mockModuleForThisFile("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ id, name }: { id: string; name: string }) => (
    <img alt={name} data-mark={id} />
  ),
}));

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
document.body.innerHTML = '<div id="root"></div>';
const root = document.getElementById("root") as HTMLElement;

await import("./main");
const { shownNow } = await import("./heartbeat");

/*
 * One window serves every test in this file, mounted once, as a page is, so the tests run in any
 * order (.github/workflows/shuffled-tests.yml): each starts from the window drawn, counts only the
 * reports it caused, and leaves the notice closed, as a person would.
 */

/** What the page sent the Desktop log (`page_error`), from the entry `from` on. */
const reported = (from = 0) =>
  calls
    .slice(from)
    .filter((call) => call.command === "page_error")
    .map((call) => call.args as { kind: string; message: string });

/** Where the log stood when this test began. */
let logAtStart = 0;

/** The notice that says something failed with nothing to catch it: the alert with Close. */
const noticeClose = () =>
  within(root)
    .queryAllByRole("alert")
    .map((alert) => within(alert).queryByRole("button", { name: "Close" }))
    .find(Boolean);

// The window as it first draws: the update offer fails, and the sheet takes its place. Waited for
// once, before any test, so whichever runs first meets the window drawn and listening.
beforeAll(async () => {
  await within(root).findByRole(
    "heading",
    { name: "OpenBot hit a problem" },
    { timeout: 5_000 },
  );
});

beforeEach(() => {
  logAtStart = calls.length;
});

afterEach(async () => {
  // The notice a test's errors called up draws after the test's last line: let it, then close it.
  await act(async () => {});
  noticeClose()?.click();
  await waitFor(() => expect(noticeClose()).toBeUndefined());
});

test("a screen that fails to draw shows OpenBot hit a problem, with Reload and the logs, and tells the log", async () => {
  const view = within(root);
  await view.findByRole(
    "heading",
    { name: "OpenBot hit a problem" },
    { timeout: 5_000 },
  );
  expect(root.textContent).toContain(
    "This window stopped working. Reload it to carry on.",
  );
  expect(view.getByRole("button", { name: "Reload" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Copy logs" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Save to a file" })).toBeTruthy();
  await waitFor(() =>
    expect(reported()).toContainEqual(
      expect.objectContaining({
        kind: "screen failed to draw",
        message: expect.stringContaining(
          "Objects are not valid as a React child",
        ),
      }),
    ),
  );
  // The heartbeat says what is on screen: this sheet, drawn.
  expect(shownNow()).toEqual({
    screen: "OpenBot hit a problem",
    drawn: true,
  });
});

test("uncaught errors and unhandled rejections go to the log, once each", async () => {
  const error = new Error("the window's code broke");
  window.dispatchEvent(
    new ErrorEvent("error", { error, message: error.message }),
  );
  window.dispatchEvent(
    new ErrorEvent("error", { error, message: error.message }),
  );
  const rejection = new Event("unhandledrejection") as Event & {
    reason?: unknown;
  };
  rejection.reason = { said: "OpenBot couldn't reach its server." };
  window.dispatchEvent(rejection);
  expect(reported(logAtStart)).toEqual([
    expect.objectContaining({
      kind: "uncaught error",
      message: "Error: the window's code broke",
    }),
    expect.objectContaining({
      kind: "unhandled rejection",
      message: "OpenBot couldn't reach its server.",
    }),
  ]);
});

/*
 * FOUND ON 1.2.24, a Mac: Sign in pressed four times, and nothing on screen changed. A press whose
 * promise fails with nothing to catch it looks just the same, so the window says so where the person
 * is, and Close puts it away.
 */
test("an error nothing caught is said on screen, over whatever screen is showing, until closed", async () => {
  // The sheet the first screen fell back to is an alert too: the notice is the one with Close.
  expect(noticeClose()).toBeUndefined();
  const rejection = new Event("unhandledrejection") as Event & {
    reason?: unknown;
  };
  rejection.reason = new Error("a press that failed with nothing to catch it");
  window.dispatchEvent(rejection);
  await waitFor(() => expect(noticeClose()).toBeTruthy());
  noticeClose()?.click();
  await waitFor(() => expect(noticeClose()).toBeUndefined());
});

test("a window with nothing drawn says so in its heartbeat", () => {
  // A window whose page drew only the ground behind its screens.
  root.id = "drawn";
  const blank = document.createElement("div");
  blank.id = "root";
  blank.innerHTML = '<div class="backdrop" aria-hidden="true"></div>';
  document.body.append(blank);
  try {
    expect(shownNow()).toEqual({ screen: null, drawn: false });
  } finally {
    blank.remove();
    root.id = "root";
  }
});
