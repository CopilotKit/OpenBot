/**
 * Settings → General's Share usage data: OpenBot Desktop's usage data could only be turned off with
 * an environment variable at launch. The switch writes the same opt-out.
 *
 * These tests stand in for the IPC Tauri injects into the Desktop window, answering as the shell's
 * `openbot-desktop` plugin does (desktop/src-tauri/src/desktop_page.rs: `usage_data` and
 * `set_usage_data`, whose effect on the CLI and the server is tested in
 * desktop/src-tauri/src/desktop_telemetry.rs). The General page, its query and its mutation are the
 * real ones.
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
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@/components/theme-provider";
import type { DesktopUsageData } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

let usageData: DesktopUsageData;
let calls: { command: string; args?: unknown }[];
/** The desktop app's answer to a change waits for this, when a test sets it. */
let held: Promise<void> | null = null;
/** The desktop app refuses a change with this, when a test sets it. */
let refusal: string | null = null;

async function shellInvoke(command: string, args?: Record<string, unknown>) {
  calls.push({ command, args });
  switch (command) {
    case "plugin:openbot-desktop|usage_data":
      return usageData;
    case "plugin:openbot-desktop|set_usage_data":
      if (held) await held;
      if (refusal) throw refusal;
      usageData = { ...usageData, shared: args?.share === true };
      return usageData;
  }
  throw `command ${command} not found`;
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  held = null;
  refusal = null;
  usageData = { shared: true, offByEnvironment: false };
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  // The page's other rows read the server; none of them is under test here.
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Settings → General, at its real id and address (tests/real-route-ids.ts). */
function renderGeneral() {
  const router = createRouter({
    routeTree: routeTreeWith(createRootRoute(), [real(GeneralRoute)]),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

test("Share usage data says what is sent and when a change applies, and links what OpenBot sends", async () => {
  const view = renderGeneral();
  await view.findByRole("heading", { name: "Privacy" });
  const toggle = view.getByRole("switch", { name: "Share usage data" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(
    view.getByText(
      /It never sends your conversations, files or keys\. Changes apply the next time OpenBot starts\./,
    ),
  ).toBeTruthy();
  expect(
    view.getByRole("link", { name: "What OpenBot sends" }).getAttribute("href"),
  ).toBe(
    "https://github.com/CopilotKit/OpenBot/blob/main/desktop/TELEMETRY.md",
  );
});

test("turning it off asks the desktop app to write the opt-out, and the switch shows it", async () => {
  const view = renderGeneral();
  const toggle = await view.findByRole("switch", { name: "Share usage data" });
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|set_usage_data",
      args: { share: false },
    }),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Share usage data" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  // And on again.
  await userEvent.click(view.getByRole("switch", { name: "Share usage data" }));
  await waitFor(() =>
    expect(calls).toContainEqual({
      command: "plugin:openbot-desktop|set_usage_data",
      args: { share: true },
    }),
  );
});

/*
 * FOUND LIVE ("anything you do takes 4 or 5 seconds for anything to show up"): the switch stayed
 * where it was until the desktop app had written the choice. It moves when pressed now, dimmed until
 * the app answers, and goes back with the app's reason when the app refuses.
 */
const switchState = (view: ReturnType<typeof renderGeneral>) => {
  const toggle = view.getByRole("switch", { name: "Share usage data" });
  return {
    checked: toggle.getAttribute("aria-checked"),
    disabled: toggle.hasAttribute("data-disabled"),
  };
};

test("the switch moves when pressed, before the desktop app has answered", async () => {
  let answer = () => {};
  held = new Promise((resolve) => {
    answer = resolve;
  });
  const view = renderGeneral();
  await userEvent.click(
    await view.findByRole("switch", { name: "Share usage data" }),
  );
  await waitFor(() =>
    expect(switchState(view)).toEqual({ checked: "false", disabled: true }),
  );
  answer();
  await waitFor(() =>
    expect(switchState(view)).toEqual({ checked: "false", disabled: false }),
  );
});

test("a change the desktop app refuses goes back and says so", async () => {
  let answer = () => {};
  held = new Promise((resolve) => {
    answer = resolve;
  });
  refusal = "Couldn't write the opt-out on this computer.";
  const view = renderGeneral();
  await userEvent.click(
    await view.findByRole("switch", { name: "Share usage data" }),
  );
  await waitFor(() => expect(switchState(view).checked).toBe("false"));
  answer();
  await waitFor(() =>
    expect(switchState(view)).toEqual({ checked: "true", disabled: false }),
  );
  // The row's own sentence: the app's refusal is a plain string, not one the page shows as it is.
  expect(view.getByRole("alert").textContent).toBe(
    "Couldn't change this setting. Try again.",
  );
});

test("an opt-out set where the app was launched shows off and cannot be switched on", async () => {
  usageData = { shared: false, offByEnvironment: true };
  const view = renderGeneral();
  const toggle = await view.findByRole("switch", { name: "Share usage data" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    toggle.hasAttribute("disabled") ||
      toggle.getAttribute("aria-disabled") === "true",
  ).toBe(true);
  expect(view.getByText(/Turned off on this computer/)).toBeTruthy();
});

test("a desktop app without the command draws no Privacy section", async () => {
  const view = renderGeneral();
  await view.findByRole("heading", { name: "Privacy" });
  cleanup();
  queryClient.clear();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      throw `command ${command} not found`;
    },
    transformCallback: () => 0,
  };
  const older = renderGeneral();
  await older.findByRole("heading", { name: "About you" });
  await settleReactWork();
  expect(older.queryByRole("heading", { name: "Privacy" })).toBeNull();
});
