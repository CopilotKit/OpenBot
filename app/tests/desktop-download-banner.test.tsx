/**
 * The Download bar for a test build of OpenBot Desktop that can't update itself.
 *
 * OpenBot Desktop 1.2.0-rc.5, a candidate signed before test builds carried the updater, never
 * updated and nothing told the person: on 16 December 2026 it was still running after 1.2.0 through
 * 1.2.24 had shipped. The page is the one thing that reaches such a build. It answers the page's
 * `update_offer` with its own version and `updatesItself: false` (desktop/src-tauri/src/
 * desktop_page.rs, as 1.2.0-rc.5 answers it), and the page says a newer OpenBot Desktop is out,
 * with Download.
 *
 * These tests stand in for exactly the IPC Tauri injects into the Desktop window
 * (`window.__TAURI_INTERNALS__`); the banner, its query and the rule are the real ones.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { RELEASE } from "@openbot/shared/client-version";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { DESKTOP_DOWNLOAD_URL } from "@/components/app-sidebar/desktop-app-item";
import {
  DesktopDownloadBanner,
  testBuildBehind,
} from "@/components/layout/desktop-download-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import type { DesktopAppUpdate } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

/** What 1.2.0-rc.5's shell answers `update_offer`: no update, its version, and that it doesn't. */
const RC5: DesktopAppUpdate = {
  version: null,
  current: "1.2.0-rc.5",
  installing: null,
  updatesItself: false,
  ready: null,
  movesFirst: false,
};

let offer: DesktopAppUpdate;
let commands: string[];
const originalFetch = globalThis.fetch;

function inDesktop() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      commands.push(command);
      if (command === "plugin:openbot-desktop|update_offer") return offer;
      throw `command ${command} not found`;
    },
    transformCallback: () => 0,
  };
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  offer = RC5;
  commands = [];
  window.localStorage.clear();
  globalThis.fetch = Object.assign(async () => Response.json({}), {
    preconnect: originalFetch.preconnect,
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const bar = { name: "Download OpenBot Desktop" } as const;

function show(node = <UpdateBanner />) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

test("1.2.0-rc.5, behind this OpenBot and unable to update itself, is offered the download", async () => {
  inDesktop();
  const view = show();
  await view.findByRole("complementary", bar);
  const download = view.getByRole("link", { name: "Download" });
  expect(download.getAttribute("href")).toBe(DESKTOP_DOWNLOAD_URL);
  expect(download.getAttribute("target")).toBe("_blank");
  expect(view.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  // It asked the shell, and nothing else.
  expect(commands).toEqual(["plugin:openbot-desktop|update_offer"]);
});

test("closing it holds through a reload, until this OpenBot moves to a newer release", async () => {
  inDesktop();
  const view = show(<DesktopDownloadBanner offer={RC5} release="1.2.24" />);
  fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", bar)).toBeNull(),
  );
  cleanup();
  const reloaded = show(<DesktopDownloadBanner offer={RC5} release="1.2.24" />);
  expect(reloaded.queryByRole("complementary", bar)).toBeNull();
  cleanup();
  const moved = show(<DesktopDownloadBanner offer={RC5} release="1.2.25" />);
  expect(moved.getByRole("complementary", bar)).toBeTruthy();
});

test("a released version, an internal build, and a test build that updates itself or is current get no Download bar", async () => {
  inDesktop();
  for (const shell of [
    // A released version without the updater stays under the promise that it keeps working.
    { ...RC5, current: "1.2.3" },
    { ...RC5, current: "1.2.25-internal.12.g0123456789ab" },
    { ...RC5, current: "1.2.0-rc.5.internal.4.g0123456789ab" },
    // A test build carrying the updater is offered its update in the shell's own bar.
    { ...RC5, updatesItself: true },
    // A Desktop from before the field says nothing about itself.
    { ...RC5, updatesItself: undefined },
  ]) {
    offer = shell;
    const view = show();
    await waitFor(() => expect(commands.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(view.queryByRole("complementary", bar)).toBeNull();
    cleanup();
    queryClient.clear();
    commands = [];
  }
});

/** The rule, against the versions real shells and servers say. */
test("every test build older by semver than the server's release is behind, and nothing else is", () => {
  const behind = (current: string, release: string, updatesItself = false) =>
    testBuildBehind({ current, updatesItself }, release);
  expect(behind("1.2.0-rc.5", "1.2.16")).toBe(true);
  expect(behind("1.2.0-rc.5", "1.2.0")).toBe(true);
  expect(behind("1.2.0-beta.2", "v1.2.24")).toBe(true);
  // A server on a newer test build of its own is ahead too.
  expect(behind("1.2.0-rc.5", "1.2.0-rc.6")).toBe(true);
  expect(behind("1.2.0-rc.5", "1.3.0-rc.2")).toBe(true);
  expect(behind("1.2.0-rc.5", "1.2.0-rc.5")).toBe(false);
  expect(behind("1.2.0-rc.5", "1.1.9")).toBe(false);
  expect(behind("1.3.0-rc.1", "1.2.24")).toBe(false);
  // A server on an internal build, or naming no release, bounds nothing.
  expect(behind("1.2.0-rc.5", "1.2.25-internal.12.g0123456789ab")).toBe(false);
  expect(behind("1.2.0-rc.5", "unknown")).toBe(false);
  expect(behind("1.2.0-rc.5", "1.2.24", true)).toBe(false);
  expect(behind("1.2.3", "1.2.24")).toBe(false);
  expect(behind("1.2.25-internal.12.g0123456789ab", "1.2.24")).toBe(false);
  expect(testBuildBehind(undefined, "1.2.24")).toBe(false);
  // The page's own release, as the server serves it: this source's when no page says one.
  expect(testBuildBehind(RC5)).toBe(behind("1.2.0-rc.5", RELEASE));
});
