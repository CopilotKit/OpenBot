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
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { MorningBriefPage } from "@/components/checks-across-bots/brief-page";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import { queryClient } from "@/query-client";
import {
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
  preferencesResponse,
} from "./accounts-api";
import { CHECK_INS_PATH, ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * DECIDED (Jan 2027): when a person's Chief of Staff pauses itself (nothing it raised got an answer
 * for 14 days), its morning brief doesn't run. So no place that shows the brief may say when the next
 * one comes: the brief's row says Paused, a row under it says why with Turn back on (the same write
 * as a Bot's Proactivity page, deleteCheckInPause), and Notifications' row for it says Paused. The
 * Chief of Staff's pause comes on its own check-in in the check-ins list (`pause`). A server answering
 * as the API does, the pause cleared by that write.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PEOPLE = `${ORGANIZATION_PATH}/people/me`;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/cos/check-in-pause`;
const WHY =
  "Nothing your Chief of Staff raised got an answer in 14 days, so it stopped checking.";
const DAY = 86_400_000;

const pause = () => ({
  botId: "cos",
  pausedAt: new Date(Date.now() - 8 * DAY).toISOString(),
  why: WHY,
});

/** The Chief of Staff's own check-in, as the check-ins list carries it. */
const chiefCheckIn = (paused: boolean) => ({
  id: "check-cos",
  botId: "cos",
  conversationId: "conv-cos",
  focus: "",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  nextRunAt: new Date(Date.now() - 8 * DAY).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: "2026-10-30T10:00:00Z",
  updatedAt: "2026-10-30T10:00:00Z",
  lastRun: null,
  pause: paused ? pause() : null,
});

const chief = () => ({
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv-cos",
  checkInId: "check-cos",
  createdAt: "2026-10-30T10:00:00Z",
  lastRun: null,
  nextSweepAt: new Date(Date.now() + DAY).toISOString(),
  intervalMinutes: 240,
  covered: 1,
  apps: 1,
  paused: false,
  hasLooked: true,
  builtIn: true,
});

let paused = true;
let briefOn = true;
const writes: string[] = [];

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(String(input));
    const method = init?.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${path}`);
    if (path === PAUSE_PATH && method === "DELETE") {
      paused = false;
      return new Response(null, { status: 204 });
    }
    if (path === PAUSE_PATH)
      return Response.json({ pause: paused ? pause() : null });
    if (method !== "GET") return new Response(null, { status: 204 });
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [chiefCheckIn(paused)],
        allowed: true,
        nextCursor: null,
      });
    if (path === `${PEOPLE}/chief-of-staff`)
      return Response.json({ chiefOfStaff: chief(), off: null });
    if (path === `${PEOPLE}/morning-brief`)
      return Response.json({
        enabled: briefOn,
        time: "08:00",
        timeZone: "UTC",
        weekdays: [1, 2, 3, 4, 5],
        // The server keeps a next time; while paused it is none the brief will come at.
        nextAt: new Date(Date.now() + DAY).toISOString(),
        // A brief came before the pause: only a Chief of Staff sends one.
        lastAt: new Date(Date.now() - 9 * DAY).toISOString(),
        lastBriefId: "brief-1",
      });
    if (String(input) === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test", name: "Me" },
      });
    if (String(input) === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  paused = true;
  briefOn = true;
  serving();
  queryClient.clear();
});

function inRouter(node: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const briefRow = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLElement>("[data-morning-brief-row]");

test("a paused Chief of Staff's morning brief says Paused and why, never a next brief, and Turn back on brings it back", async () => {
  const view = inRouter(<MorningBriefPage />);
  const turnBackOn = await view.findByRole("button", { name: "Turn back on" });
  const reason = turnBackOn.closest("[data-slot=item]") as HTMLElement;
  expect(reason.hasAttribute("data-paused")).toBe(true);
  expect(within(reason).getByText(WHY)).toBeTruthy();
  const row = briefRow(view);
  expect(row?.hasAttribute("data-paused")).toBe(true);
  // No promise of a brief: the row never says when the next one comes.
  expect(row?.textContent).not.toContain("Next:");
  // The brief's own switch is still the person's, and still on.
  expect(
    view
      .getByRole("switch", { name: "Morning brief" })
      .getAttribute("aria-checked"),
  ).toBe("true");

  const user = userEvent.setup({ document });
  await user.click(turnBackOn);
  expect(writes).toEqual([`DELETE ${PAUSE_PATH}`]);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Turn back on" })).toBeNull(),
  );
  await waitFor(() => expect(briefRow(view)?.textContent).toContain("Next:"));
  expect(briefRow(view)?.hasAttribute("data-paused")).toBe(false);
});

test("Notifications' morning brief row says it is paused while its Chief of Staff is", async () => {
  const view = inRouter(<NotificationsChecksRows />);
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-checks-row=morning-brief]")
        ?.hasAttribute("data-paused"),
    ).toBe(true),
  );
  expect(
    view.getByRole("link", { name: /Morning brief/ }).getAttribute("href"),
  ).toBe("/settings/notifications/brief");
});

test("a brief that is off, or a Chief of Staff that isn't paused, offers no Turn back on", async () => {
  briefOn = false;
  const off = inRouter(<MorningBriefPage />);
  await waitFor(() =>
    expect(
      off
        .getByRole("switch", { name: "Morning brief" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  await settleReactWork();
  expect(off.queryByRole("button", { name: "Turn back on" })).toBeNull();
  off.unmount();

  briefOn = true;
  paused = false;
  queryClient.clear();
  const on = inRouter(<MorningBriefPage />);
  await waitFor(() => expect(briefRow(on)?.textContent).toContain("Next:"));
  expect(briefRow(on)?.hasAttribute("data-paused")).toBe(false);
  expect(on.queryByRole("button", { name: "Turn back on" })).toBeNull();
});
