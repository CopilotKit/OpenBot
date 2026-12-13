/**
 * Settings → This computer measures memory every thirty seconds while it shows, as OpenBot Desktop's
 * Status window does, not every five. Each measure has Docker sample every container (`docker stats`,
 * a process each), and the page left open in Desktop, whose window never counts as hidden, kept that
 * going all day: 720 measures an hour.
 *
 * The page is the real one; the IPC Tauri injects into the Desktop window answers `status` as the
 * shell's `openbot-desktop` plugin does, and counts how often it is asked to measure.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ThisComputerSections } from "@/components/settings/this-computer-sections";
import type { DesktopStatus } from "@/lib/desktop/queries";
import { queryClock } from "./query-clock";

/** A Desktop with OpenBot's services and a dozen Bot computers running: what one measure samples. */
const STATUS: DesktopStatus = {
  openbotRunning: true,
  openbotHeld: true,
  processes: [],
  containers: Array.from({ length: 12 }, (_, index) => ({
    name: `openbot-computer-${index}`,
    memoryBytes: 600_000_000,
  })),
  intelligenceStack: "local-abc",
  intelligenceContainers: [
    { name: "k3d-local-abc-server-0", memoryBytes: 1_200_000_000 },
  ],
  engine: "docker",
  root: "/Users/me/OpenBot",
  appPort: 3010,
  version: "0.3.2",
  build: "v0.3.2 (b214c97e)",
} as unknown as DesktopStatus;

let measures = 0;
let clock: ReturnType<typeof queryClock>;

async function shellInvoke(command: string, args?: { memory?: boolean }) {
  if (command === "plugin:openbot-desktop|status") {
    if (args?.memory) measures++;
    return STATUS;
  }
  if (command === "plugin:openbot-desktop|intelligence")
    return { readiness: { state: "ready" } };
  throw `command ${command} not found`;
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
afterEach(() => {
  cleanup();
  clock?.stop();
  focusManager.setFocused(undefined);
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

test("the page left open measures memory twice a minute, not twelve times", async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  clock = queryClock();
  // OpenBot Desktop's window: shown, and never hidden.
  focusManager.setFocused(true);
  measures = 0;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ThisComputerSections />
    </QueryClientProvider>,
  );
  await clock.pass(10);
  expect(
    await view.findByRole("heading", { name: "OpenBot's services" }),
  ).toBeTruthy();
  expect(measures).toBe(1);

  // An hour with the page open.
  await clock.pass(3_600_000);
  expect(measures).toBe(1 + 120);
});
