import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BrowserApiState } from "@openbot/shared/openbot-browser";
import type { RecorderActivity } from "@openbot/shared/recorder-api";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { useLiveRecording } from "@/components/browser/browser-nav-item";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

/**
 * THE BROWSER BUTTON'S RED DOT ASKS EVERY SECOND ONLY WHILE SOMETHING RECORDS. The main menu reads the
 * person's browser to put a red dot and an elapsed time beside Skills while a Recorder records. It
 * asked every second for as long as the OpenBot browser was open or a Recorder in their everyday
 * browser was connected, and OpenBot Desktop's window never counts as hidden, so that was every second
 * all day for a dot that was off: 3,600 reads an hour.
 *
 * The real hook and the real read, against a server that answers the browser as the API does, on a
 * clock moved by hand.
 */

const PATH = "/api/v2/organizations/default/people/me/browser";
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let reads = 0;
let activity: RecorderActivity | undefined;
let clock: ReturnType<typeof queryClock>;

const state = (): BrowserApiState => ({
  available: true,
  computerId: "browser-alice",
  open: true,
  tabs: [],
  real: { connected: true, browsers: [] },
  ...(activity ? { activity } : {}),
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  setCurrentOrganization("default");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://127.0.0.1:3010");
    if (url.pathname === PATH) {
      reads++;
      return NativeResponse.json(state());
    }
    return NativeResponse.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  clock?.stop();
  focusManager.setFocused(undefined);
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("with the browser open and a Recorder connected, the menu asks every ten seconds until a recording starts, then every second until it stops", async () => {
  clock = queryClock();
  // The window is shown and focused all the while, as OpenBot Desktop's always is.
  focusManager.setFocused(true);
  activity = undefined;
  reads = 0;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useLiveRecording(), { wrapper });
  await clock.pass(10);
  expect(reads).toBe(1);
  expect(view.result.current).toBeNull();

  // An hour with the browser open and nothing recording: a read every ten seconds, not every second.
  await clock.pass(3_600_000);
  expect(reads).toBe(1 + 360);

  // A recording started from the Recorder's own toolbar button shows within ten seconds.
  activity = {
    phase: "recording",
    title: "Submit the receipt",
    startedAt: Date.now(),
    actions: 0,
  };
  await clock.pass(10_000);
  expect(view.result.current?.label).toMatch(/^Recording: Submit the receipt/);

  // While it records, every second, so Stop takes the dot away at once.
  const recordingFrom = reads;
  await clock.pass(60_000);
  expect(reads - recordingFrom).toBe(60);
  activity = { phase: "idle", actions: 3 };
  await clock.pass(1_000);
  expect(view.result.current).toBeNull();

  // Stopped: back to every ten seconds.
  const idleFrom = reads;
  await clock.pass(60_000);
  expect(reads - idleFrom).toBe(6);
});
