/**
 * Settings → Computer offers the move of the OpenBot installed before Self-Contained, and follows it:
 * offered, under way, kept on this computer with what kept it, done.
 *
 * Found 23 Dec 2026: on a Self-Contained build the tray's Status opens this page, not the Status
 * window (`show_status_in_app` in desktop/src-tauri/src/main.rs, on Windows and on a Mac), so the
 * Status window's "Move your earlier OpenBot here" couldn't be reached at all.
 *
 * The IPC Tauri injects into the Desktop window is the stand-in, answering `earlier_openbot` as the
 * shell does (`desktop_scv1_move::earlier_openbot`) and taking `move_earlier_openbot`; the page is
 * the real one.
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
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThisComputerSections } from "@/components/settings/this-computer-sections";
import type { DesktopStatus } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

const NATIVE: DesktopStatus = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: [],
  intelligenceStack: null,
  intelligenceContainers: [],
  engine: null,
  native: true,
  root: "C:\\Users\\me\\AppData\\Local\\OpenBot-native",
  appPort: 54_843,
  version: "1.3.4",
  build: "Built 2026-12-23 18:30 UTC from 980b787 on main",
};

const KEPT =
  "Some things can't move yet: your saved site logins. Your earlier OpenBot stays on this computer so nothing is lost.";

let earlier: unknown = null;
let asked: string[] = [];

async function shellInvoke(command: string) {
  asked.push(command);
  if (command === "plugin:openbot-desktop|status") return NATIVE;
  if (command === "plugin:openbot-desktop|update_offer")
    return { version: null, current: "1.3.4", installing: null };
  if (command === "plugin:openbot-desktop|earlier_openbot") return earlier;
  if (command === "plugin:openbot-desktop|move_earlier_openbot") {
    earlier = { state: "moving" };
    return null;
  }
  if (command === "plugin:openbot-desktop|go_back_to_earlier_openbot")
    return null;
  throw `command ${command} not found`;
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  asked = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

function page() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThisComputerSections />
    </QueryClientProvider>,
  );
}

test("an earlier OpenBot still here is offered its move, which the page then follows", async () => {
  earlier = { state: "offered" };
  const view = page();
  const move = await view.findByRole("button", {
    name: "Move your earlier OpenBot here",
  });
  await userEvent.click(move);
  await waitFor(() =>
    expect(asked).toContain("plugin:openbot-desktop|move_earlier_openbot"),
  );
  await view.findByText("Moving your earlier OpenBot here…");
  expect(
    view.queryByRole("button", { name: "Move your earlier OpenBot here" }),
  ).toBeNull();
});

test("an earlier OpenBot kept here says what kept it, and one moved and removed says so", async () => {
  earlier = { state: "kept", said: KEPT };
  const kept = page();
  await kept.findByText(KEPT);
  expect(
    kept.queryByRole("button", { name: "Move your earlier OpenBot here" }),
  ).toBeNull();
  cleanup();
  queryClient.clear();

  earlier = { state: "done" };
  const done = page();
  await done.findByText(
    "Your earlier OpenBot moved here, and was removed from this computer.",
  );
});

test("an earlier OpenBot kept by an older version is offered its move again, naming what still holds it", async () => {
  earlier = {
    state: "kept",
    said: KEPT,
    holding: ["your saved site logins"],
    again: false,
  };
  const same = page();
  await same.findByText(KEPT);
  expect(
    same.queryByRole("button", { name: "Move your earlier OpenBot here" }),
  ).toBeNull();
  cleanup();
  queryClient.clear();

  earlier = {
    state: "kept",
    said: KEPT,
    holding: ["your saved site logins"],
    again: true,
  };
  const updated = page();
  await updated.findByText(
    /Still kept on this computer for: your saved site logins/,
  );
  await userEvent.click(
    await updated.findByRole("button", {
      name: "Move your earlier OpenBot here",
    }),
  );
  await waitFor(() =>
    expect(asked).toContain("plugin:openbot-desktop|move_earlier_openbot"),
  );
  await updated.findByText("Moving your earlier OpenBot here…");
});

/**
 * An earlier OpenBot the move kept is stopped, and the person can go back to it: this OpenBot
 * stops and the earlier one starts, never both. Once this OpenBot was used since the move, the page
 * says what stays here; without use, that it goes back as it was.
 */
test("an earlier OpenBot kept here can be gone back to, saying what stays here", async () => {
  const stopped =
    "Your earlier OpenBot is stopped. Its routines and channels don't run while it's stopped. Nothing in it was changed or removed.";
  earlier = { state: "kept", said: KEPT };
  const used = page();
  await used.findByText(stopped);
  await used.findByText(
    "What you did here since the move stays here and doesn't go back with you.  You may have to sign in to some apps again.",
    { normalizer: (text) => text },
  );
  await userEvent.click(
    used.getByRole("button", { name: "Go back to your earlier OpenBot" }),
  );
  await waitFor(() =>
    expect(asked).toContain(
      "plugin:openbot-desktop|go_back_to_earlier_openbot",
    ),
  );
  cleanup();
  queryClient.clear();

  earlier = { state: "kept", said: KEPT, usedHere: false };
  const unused = page();
  await unused.findByText(
    "This stops this OpenBot and starts your earlier one, as it was.",
  );

  cleanup();
  queryClient.clear();
  earlier = { state: "offered" };
  const offered = page();
  await offered.findByRole("button", {
    name: "Move your earlier OpenBot here",
  });
  expect(
    offered.queryByRole("button", { name: "Go back to your earlier OpenBot" }),
  ).toBeNull();
});

test("with no earlier OpenBot, or a desktop app from before it said, there is no row", async () => {
  earlier = null;
  const none = page();
  await none.findByText("Installed in");
  await waitFor(() =>
    expect(asked).toContain("plugin:openbot-desktop|earlier_openbot"),
  );
  expect(none.queryByText("Earlier OpenBot")).toBeNull();
});
