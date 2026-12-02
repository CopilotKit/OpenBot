import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { BotRoutinesSummary } from "@/components/bot-profile/routines-summary";
import { viewerTimeZone } from "@/components/routines/routine-page";
import type { RoutineRecord } from "@/lib/routines/queries";
import { answerScheduleLists, pathOf, ROUTINES_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's routines on its own page, under For you: what is running, what is lined up and what is
 * paused, each with a switch that turns it on or off right there: at most five, then All routines with
 * the total, to the Bot's Routines.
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

const routine = (overrides: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "r1",
  botId: "atlas",
  schedule: "Every weekday at 9:00",
  cron: "0 9 * * 1-5",
  timezone: viewerTimeZone(),
  instruction: "Post the standup summary.",
  title: "Standup summary",
  conversation: { id: "c1", name: null, title: "Standup", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-10-09T10:00:00Z",
  ...overrides,
});

/** Every write the section sent, as "METHOD path". */
let writes: string[] = [];

function draw(routines: unknown[], { fail = false } = {}) {
  writes = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (fail && pathOf(input) === ROUTINES_PATH)
      return new Response(null, { status: 500 });
    if (init?.method && init.method !== "GET")
      writes.push(`${init.method} ${pathOf(input)}`);
    return answerScheduleLists(input, init, { routines }) ?? Response.json({});
  }) as unknown as typeof fetch;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <BotRoutinesSummary agentId="atlas" />,
    }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const rowNames = (view: ReturnType<typeof draw>) =>
  [...view.container.querySelectorAll("a[href^='/routines/']")].map(
    (link) => link.textContent,
  );

/** The section's title: "Routines", then its count. */
const heading = (view: ReturnType<typeof draw>) =>
  view.findByRole("heading", { name: /^Routines/ });

test("running first, then what starts soonest, then what is paused, counted, with All routines to the Bot's Routines", async () => {
  const view = draw([
    routine({ id: "late", title: "Late", nextRunAt: "2999-01-03T09:00:00Z" }),
    routine({
      id: "running",
      title: "Running",
      // A run still open: started, not finished.
      lastRun: { status: null, at: null },
    }),
    routine({ id: "soon", title: "Soon", nextRunAt: "2999-01-02T09:00:00Z" }),
    routine({ id: "paused", title: "Paused", enabled: false }),
    routine({ id: "other", title: "Someone else's", botId: "scout" }),
  ]);
  const title = await heading(view);
  // The count is the section's own, after its title.
  expect(
    title.querySelector('[data-slot="page-section-count"]')?.textContent,
  ).toBe("4");
  expect(rowNames(view)).toEqual(["Running", "Soon", "Late", "Paused"]);
  expect(view.getByText("Running now")).toBeTruthy();
  const seeAll = view.getByRole("button", { name: "All routines (4)" });
  expect(seeAll.getAttribute("href")).toBe("/bots/atlas/routines");
  // On the section's title line, on the right: never a button left on its own under the rows.
  expect(seeAll.parentElement).toBe(title.parentElement);
});

test("at most five, then All routines with the total", async () => {
  const view = draw(
    Array.from({ length: 7 }, (_, index) =>
      routine({
        id: `r${index}`,
        title: `Routine ${index}`,
        nextRunAt: `2999-01-0${index + 1}T09:00:00Z`,
      }),
    ),
  );
  await heading(view);
  expect(rowNames(view)).toEqual([
    "Routine 0",
    "Routine 1",
    "Routine 2",
    "Routine 3",
    "Routine 4",
  ]);
  expect(view.getByRole("button", { name: "All routines (7)" })).toBeTruthy();
});

test("a paused routine is listed with its switch off and when it would run, and switching it on resumes it", async () => {
  const view = draw([routine({ enabled: false })]);
  const toggle = await view.findByRole("switch", { name: "Standup summary" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(view.getByText("Paused · Every weekday at 9:00")).toBeTruthy();
  expect(view.getByRole("button", { name: "All routines (1)" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(toggle);
  });
  await settleReactWork();
  expect(writes).toEqual([`POST ${ROUTINES_PATH}/r1/resume`]);
});

test("a routine that is on has its switch on, and switching it off pauses it", async () => {
  const view = draw([routine()]);
  const toggle = await view.findByRole("switch", { name: "Standup summary" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => {
    fireEvent.click(toggle);
  });
  await settleReactWork();
  expect(writes).toEqual([`POST ${ROUTINES_PATH}/r1/pause`]);
});

test("a Bot with no routines has no Routines section", async () => {
  const view = draw([routine({ botId: "scout" })]);
  await settleReactWork();
  expect(view.queryByRole("heading", { name: /^Routines/ })).toBeNull();
});

test("a read that fails is said, and All routines still goes to the Bot's Routines", async () => {
  const view = draw([], { fail: true });
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(view.getByRole("button", { name: "All routines (0)" })).toBeTruthy();
});
