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
import { RoutineRow } from "@/components/routines/routine-row";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import type { ProactiveSetting } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import {
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
  preferencesResponse,
} from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { CHECK_INS_PATH, ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * FOUND ON STAGING (Jan 2027): a Chief of Staff's check-ins had not run since 25 Dec, paused by the
 * 14-day rule (nothing they raised got an answer), yet every list showed them on, with a next check.
 * The check-ins list now carries the pause on each check-in (`pause`), and every row that shows one
 * says it is paused, never a next time, with Turn back on: the same write as the Bot's Proactivity
 * page (deleteCheckInPause). A server answering as the API does, the pause cleared by that write.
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

const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/expenses/check-in-pause`;
const WHY =
  "Nothing this Bot raised got an answer in 14 days, so it stopped checking.";
const DAY = 86_400_000;

const pause = () => ({
  botId: "expenses",
  pausedAt: new Date(Date.now() - 8 * DAY).toISOString(),
  why: WHY,
});

const setting = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  botId: "expenses",
  conversationId: "own",
  focus: "",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  // A paused check-in is no longer claimed, so the time it kept stays where it was, in the past.
  nextRunAt: new Date(Date.now() - 8 * DAY).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: "2026-10-30T10:00:00Z",
  updatedAt: "2026-10-30T10:00:00Z",
  lastRun: null,
  pause: null as ReturnType<typeof pause> | null,
  ...overrides,
});

let settings: ReturnType<typeof setting>[] = [];
const writes: string[] = [];

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${pathOf(path)}`);
    // Turn back on: every check-in of the Bot is back on, as the server answers the next read.
    if (pathOf(path) === PAUSE_PATH && method === "DELETE") {
      settings = settings.map((row) => ({ ...row, pause: null }));
      return new Response(null, { status: 204 });
    }
    if (pathOf(path) === PAUSE_PATH)
      return Response.json({
        pause: settings.find((row) => row.pause)?.pause ?? null,
      });
    if (method !== "GET") return new Response(null, { status: 204 });
    if (pathOf(path) === CHECK_INS_PATH)
      return Response.json({
        checkIns: settings,
        allowed: true,
        nextCursor: null,
      });
    if (path === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test", name: "Me" },
      });
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    const bots = answerBotsList(input, init, {
      visible: [{ id: "expenses", name: "Expenses", endpoint: null }],
    });
    if (bots) return bots;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  settings = [setting()];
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

test("a paused Bot's check-in says Paused on its row, never a next time, and Turn back on turns it back on", async () => {
  settings = [setting({ pause: pause() })];
  const view = inRouter(<ProactiveResearchSettings agentId="expenses" />);
  const turnBackOn = await view.findByRole("button", { name: "Turn back on" });
  const row = turnBackOn.closest("[data-slot=item]") as HTMLElement;
  expect(row.hasAttribute("data-paused")).toBe(true);
  // The kept time is in the past: no "Next check", due or otherwise.
  expect(within(row).queryByText(/Next check/)).toBeNull();
  expect(within(row).getByText(WHY)).toBeTruthy();
  // Its page is still a link away, beside the button and never around it.
  const link = within(row).getByRole("link", { name: /Expenses/ });
  expect(link.getAttribute("href")).toBe("/routines/check-ins/p1");
  expect(link.contains(turnBackOn)).toBe(false);

  const user = userEvent.setup({ document });
  await user.click(turnBackOn);
  expect(writes).toEqual([`DELETE ${PAUSE_PATH}`]);
  // Back on: the row is its link again, with when it looks next.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Turn back on" })).toBeNull(),
  );
  const back = await view.findByRole("link", { name: /Expenses/ });
  expect(back.hasAttribute("data-paused")).toBe(false);
});

test("a check-in whose time is past and that isn't paused keeps saying it is due", async () => {
  const view = inRouter(<ProactiveResearchSettings agentId="expenses" />);
  const row = await view.findByRole("link", { name: /Expenses/ });
  expect(row.hasAttribute("data-paused")).toBe(false);
  expect(
    row.querySelector("[data-slot=item-description]")?.textContent,
  ).toContain("Next check due");
  expect(view.queryByRole("button", { name: "Turn back on" })).toBeNull();
});

test("a paused Bot's check-in on a routine row reads off with no next run, and switching it on turns it back on", async () => {
  const view = inRouter(
    <RoutineRow
      row={{
        kind: "check-in",
        id: "p1",
        agentId: "expenses",
        checkIn: setting({
          pause: pause(),
          nextRunAt: new Date(Date.now() + DAY).toISOString(),
        }) as unknown as ProactiveSetting,
      }}
    />,
  );
  const toggle = await view.findByRole("switch", {
    name: "Everything it reads",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(view.queryByText(/Next run/)).toBeNull();
  const item = toggle.closest("[data-slot=item]") as HTMLElement;
  expect(item.dataset.routineState).toBe("paused");

  const user = userEvent.setup({ document });
  await user.click(toggle);
  // The Bot's Proactivity page's own write, never a change to the check-in's own switch.
  await waitFor(() => expect(writes).toEqual([`DELETE ${PAUSE_PATH}`]));
});
