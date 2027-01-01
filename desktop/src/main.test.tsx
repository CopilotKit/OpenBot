import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { waitFor } from "@testing-library/react";
import { mockModuleForThisFile } from "./moduleMock";

/**
 * The windows the heartbeat does not speak for. `main.tsx` starts the setup window's heartbeat
 * (`setup_heartbeat`) on every screen of that window, and on no other window's page: a Status or
 * 1Password window that sent it would keep a stuck setup page looking alive (`stall::PageWatch`).
 *
 * The real `main.tsx`, loaded once for each window's fragment; only the native side is scripted.
 */
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const invoked: string[] = [];
await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    invoked.push(command);
    if (command === "onepassword_session") return { fill: 1, step: "closed" };
    return null;
  },
}));
// Brand marks come from Vite's `import.meta.glob`, which Bun does not have: no test can load them.
await mockModuleForThisFile("./marks", () => ({ markFor: () => null }));
await mockModuleForThisFile("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  once: async () => () => {},
}));

/** Loads `main.tsx` afresh at `hash`, and says whether it sent the setup window's heartbeat. */
async function heartbeatAt(hash: string, drawn: string): Promise<boolean> {
  invoked.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = hash;
  await import(`./main.tsx?window=${encodeURIComponent(hash)}`);
  await waitFor(() => expect(document.body.textContent).toContain(drawn));
  // The heartbeat beats once its listener is up, a turn or two after the first draw.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return invoked.includes("setup_heartbeat");
}

test("the 1Password window sends no setup heartbeat", async () => {
  expect(
    await heartbeatAt(
      "#onepassword-pick",
      "This fill from 1Password has ended.",
    ),
  ).toBe(false);
});

test("the setup window's own notice does send it, so the check above can fail", async () => {
  expect(await heartbeatAt("#security-floor", "")).toBe(true);
});
