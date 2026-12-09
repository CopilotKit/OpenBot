import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { RoutineCards } from "@/components/routines/routine-card";
import { viewerTimeZone } from "@/components/routines/routine-page";
import type { CheckIn } from "@/lib/api/generated/model/checkIn";
import type { RowBot } from "@/lib/routines/by-bot";
import type { MergedRoutine } from "@/lib/routines/merged";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A routine's card on the Routines pages: its name opening its page, when it runs, its Bot and its
 * facts as chips, Run now, History and Delete, and its own switch.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const routine = (overrides: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "r1",
  botId: "b1",
  schedule: "Every weekday at 9:00",
  cron: "0 9 * * 1-5",
  // The reader's own zone, so the schedule is read as the server gave it.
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

const routineRow = (overrides: Partial<RoutineRecord> = {}): MergedRoutine => ({
  kind: "routine",
  id: overrides.id ?? "r1",
  agentId: "b1",
  routine: routine(overrides),
});

const checkInRow = (overrides: Partial<CheckIn> = {}): MergedRoutine => ({
  kind: "check-in",
  id: "k1",
  agentId: "b1",
  checkIn: {
    id: "k1",
    botId: "b1",
    conversationId: "c1",
    focus: "",
    subject: "",
    sourceLink: null,
    enabled: true,
    intervalMinutes: 1440,
    nextRunAt: "2999-01-01T09:00:00.000Z",
    lastRunAt: null,
    lastStatus: "idle",
    lastError: null,
    lastRun: null,
    createdAt: "2026-10-09T10:00:00Z",
    updatedAt: "2026-10-09T10:00:00Z",
    ...overrides,
  },
});

const ATLAS: RowBot = { id: "b1", name: "Atlas", seed: "atlas", known: true };

function draw(
  rows: MergedRoutine[],
  {
    bot = ATLAS as RowBot | null,
    agentId,
  }: { bot?: RowBot | null; agentId?: string } = {},
) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <RoutineCards
          agentId={agentId}
          cards={rows.map((row) => ({
            row,
            bot: bot ?? undefined,
            botName: bot?.name ?? "Atlas",
          }))}
        />
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** A card, by the name its title says. */
async function card(view: ReturnType<typeof draw>, name: string) {
  return within(await view.findByRole("group", { name }));
}

test("a routine's card opens its page, says its schedule, and names its Bot and its conversation", async () => {
  const view = draw([routineRow()]);

  const it = await card(view, "Standup summary");
  expect(
    it.getByRole("link", { name: "Standup summary" }).getAttribute("href"),
  ).toBe("/routines/schedules/r1");
  expect(it.getByText("Every weekday at 9:00")).toBeTruthy();
  expect(it.getByText("Post the standup summary.")).toBeTruthy();
  expect(it.getByRole("link", { name: "Atlas" }).getAttribute("href")).toBe(
    "/bots/b1/routines",
  );
  expect(it.getByRole("link", { name: "Standup" }).getAttribute("href")).toBe(
    "/channel/c1",
  );
  expect(it.getByText("Hasn't run yet")).toBeTruthy();
});

test("a Bot no list knows is named on its chip, with no link", async () => {
  const view = draw([routineRow()], {
    bot: { id: "b1", name: "A Bot", seed: "b1", known: false },
  });

  const it = await card(view, "Standup summary");
  expect(it.getByText("A Bot").closest("a")).toBeNull();
});

test("a Bot that is really named A Bot keeps its link", async () => {
  const view = draw([routineRow()], {
    bot: { id: "b1", name: "A Bot", seed: "b1", known: true },
  });

  const it = await card(view, "Standup summary");
  expect(it.getByRole("link", { name: "A Bot" }).getAttribute("href")).toBe(
    "/bots/b1/routines",
  );
});

test("a failed last run is a warning chip", async () => {
  const view = draw([
    routineRow({
      lastRun: { at: new Date().toISOString(), status: "failed" },
    }),
  ]);

  const it = await card(view, "Standup summary");
  const chip = it.getByText(/^Failed /).closest("[data-slot=badge]");
  expect(chip?.getAttribute("data-variant")).toBe("warning");
});

test("a paused routine says Paused, then when it would run, its chips quiet but a warning still a warning", async () => {
  const view = draw([
    routineRow({
      enabled: false,
      lastRun: { at: new Date().toISOString(), status: "failed" },
    }),
  ]);

  const it = await card(view, "Standup summary");
  expect(it.getByText("Paused · Every weekday at 9:00")).toBeTruthy();
  const variant = (text: string | RegExp) =>
    it
      .getByText(text)
      .closest("[data-slot=badge]")
      ?.getAttribute("data-variant");
  expect(variant("Atlas")).toBe("muted");
  expect(variant("Standup")).toBe("muted");
  expect(variant(/^Failed /)).toBe("warning");
  // It can't be run until it is turned on.
  expect(
    it
      .getByRole("button", { name: "Run now: Standup summary" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

test("a routine that is off shows the pause icon even when its last run failed", async () => {
  const view = draw([
    routineRow({
      enabled: false,
      lastRun: { at: new Date().toISOString(), status: "failed" },
    }),
  ]);

  await card(view, "Standup summary");
  const tile = view.container.querySelector("[data-slot=item-media]");
  expect(tile?.querySelector("svg")?.getAttribute("class")).toContain(
    "icon-player-pause",
  );
});

test("a check-in with no subject reads Everything it reads, and is removed, with no History", async () => {
  const view = draw([checkInRow()]);

  const it = await card(view, "Everything it reads");
  expect(
    it.getByRole("link", { name: "Everything it reads" }).getAttribute("href"),
  ).toBe("/routines/check-ins/k1");
  expect(
    it.getByRole("button", { name: "Remove: Everything it reads" }),
  ).toBeTruthy();
  expect(it.queryByRole("link", { name: /^History/ })).toBeNull();
});

test("each card has its own on/off switch, outside its links", async () => {
  const view = draw([
    routineRow(),
    routineRow({ id: "r2", title: "Inbox sweep", enabled: false }),
  ]);
  const on = await view.findByRole("switch", { name: "Standup summary" });
  expect(on.getAttribute("aria-checked")).toBe("true");
  expect(on.closest("a")).toBeNull();
  const switches = view.getAllByRole("switch");
  expect(switches).toHaveLength(2);
  expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
});

test("a card says when it runs next", async () => {
  const soon = new Date(Date.now() + 3 * 3_600_000 + 60_000).toISOString();
  const view = draw([routineRow({ nextRunAt: soon })]);
  const it = await card(view, "Standup summary");
  expect(it.getByText("Next run in 3 hours")).toBeTruthy();
});

test("History opens its page at its runs", async () => {
  const view = draw([routineRow()]);
  const it = await card(view, "Standup summary");
  expect(
    it
      .getByRole("link", { name: "History: Standup summary" })
      .getAttribute("href"),
  ).toBe("/routines/schedules/r1#runs");
});

test("on a Bot's own page a card has no Bot chip, and its pages return there", async () => {
  const view = draw([routineRow()], { bot: null, agentId: "b1" });
  const it = await card(view, "Standup summary");
  expect(it.queryByRole("link", { name: "Atlas" })).toBeNull();
  expect(
    it.getByRole("link", { name: "Standup summary" }).getAttribute("href"),
  ).toBe("/routines/schedules/r1?agentId=b1");
});

test("a failed switch says what to do next", async () => {
  const served = global.fetch;
  global.fetch = (async () =>
    Response.json(
      { error: "No." },
      { status: 500 },
    )) as unknown as typeof fetch;
  try {
    const view = draw([routineRow()]);
    const on = await view.findByRole("switch", { name: "Standup summary" });
    on.click();
    expect(
      await view.findByText("Couldn't turn it off. Try again."),
    ).toBeTruthy();
  } finally {
    global.fetch = served;
  }
});
