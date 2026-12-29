/**
 * Settings → Computer in the Self-Contained build, where OpenBot runs as processes OpenBot Desktop
 * owns and there are no containers: no Docker or Podman row, Restart offered for the OpenBot this
 * app started, and Copy diagnostics without the container engine. As the desktop app's own Status
 * window shows the same status (desktop/src/StatusWindow.tsx).
 *
 * The IPC Tauri injects into the Desktop window is the stand-in, answering `status` as the shell
 * does for a native OpenBot it runs (`read_native_desktop_status` in desktop/src-tauri/src/main.rs);
 * the page is the real one.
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
import type { ComponentType } from "react";
import { ThisComputerSections } from "@/components/settings/this-computer-sections";
import type { DesktopStatus } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

/** A native OpenBot this session of the desktop app started. */
const NATIVE: DesktopStatus = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: [],
  intelligenceStack: null,
  intelligenceContainers: [],
  engine: null,
  native: true,
  root: "/Users/me/OpenBot-native/embedded-postgres",
  appPort: 54_843,
  version: "1.3.0",
  build: "Built 2026-12-21 18:30 UTC from 980b787 on main",
};

async function shellInvoke(command: string) {
  if (command === "plugin:openbot-desktop|status") return NATIVE;
  if (command === "plugin:openbot-desktop|update_offer")
    return { version: null, current: "1.3.0", installing: null };
  throw `command ${command} not found`;
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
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

test("a Self-Contained OpenBot shows as running here, with Restart, and nothing of Docker", async () => {
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });
  const Page: ComponentType = ThisComputerSections;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Page />
    </QueryClientProvider>,
  );
  await view.findByText("Installed in");
  expect(view.getByText(NATIVE.root)).toBeTruthy();
  expect(view.getByText("Running")).toBeTruthy();
  expect(view.getByRole("button", { name: "Restart" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Stop" })).toBeTruthy();
  // Native runs on no container engine: no row for one, and no advice to open Docker Desktop.
  expect(view.queryByText("Software OpenBot runs on")).toBeNull();
  expect(view.container.textContent).not.toMatch(/Docker|Not running/);
  expect(view.container.textContent).not.toMatch(
    /Started before OpenBot Desktop last opened/,
  );
  expect(view.container.textContent).not.toMatch(/Couldn't measure/);

  await userEvent.click(view.getByRole("button", { name: "Copy diagnostics" }));
  await waitFor(() => expect(copied).toContain(NATIVE.build));
  expect(copied).toContain("OpenBot: running");
  expect(copied).not.toContain("Container engine");
  expect(copied).not.toContain("Backend: not on this computer");
});
