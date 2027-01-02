import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AllRoutinesView } from "@/components/planning/all-routines-view";
import { RoutinesTabView } from "@/components/planning/records-view";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { skippedRunsWords } from "@/lib/planning/records";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { problem } from "./conversations-api";
import {
  CHECK_INS_PATH,
  GOALS_PATH,
  ORGANIZATION_PATH,
  ROUTINES_PATH,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY ROUTINE ROW ENDS IN ITS ONE CHEVRON, IN ONE COLUMN. A routine whose run waits on the person
 * says so in its line ("Waiting for your decision · 2 runs skipped") and opens its view, where Review
 * run is. Before, it drew a second icon after its chevron (Review run as an arrow), so its chevron sat
 * left of every other row's (post-ready E2E on staging 356). The design's list row has no quick
 * action beside it while a run waits (the prototype's `recordRow`).
 *
 * Drawn in the app's own views, Routines for all Bots and a Bot's Routines tab, against a stand-in
 * for the API in the spec's shapes: a waiting routine, one nothing waits on, and a goal.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const SALES = "bot_sales";
const now = Date.parse("2027-01-01T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const routine = (id: string, title: string, waits: boolean) => ({
  id,
  botId: SALES,
  title,
  schedule: "Every weekday at 9:00 AM",
  cron: "0 9 * * 1-5",
  timezone: "Europe/London",
  instruction: title,
  conversation: {
    id: `conv_${id}`,
    name: title,
    title,
    gone: false,
    started: true,
  },
  enabled: true,
  nextRunAt: ago(-600),
  lastRun: null,
  goalId: null,
  createdAt: ago(3000),
  waiting: waits
    ? {
        runId: `run_${id}`,
        conversationId: `conv_${id}_asking`,
        since: ago(120),
        skippedRuns: 2,
      }
    : null,
});

/** A goal, as listGoals answers it. */
const goal = {
  id: "goal_pipeline",
  botId: SALES,
  conversationId: "conv_goal_pipeline",
  threadId: "conv_goal_pipeline_t",
  title: "Meet the quarterly pipeline target",
  instruction: "Keep the pipeline at target",
  successCriteria: "The pipeline is at target",
  status: "active",
  progress: "",
  measure: null,
  lastResult: null,
  running: false,
  subscriptions: [],
  recurring: true,
  endsWhenMet: false,
  createdAt: ago(3000),
  updatedAt: ago(3000),
  completedAt: null,
};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53115/" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53115");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          sharedConversations: true,
          redesign: true,
          personalOrder: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "riley", role: "user", email: "riley@example.test" },
        });
      if (url.pathname === `${ME_PATH}/chief-of-staff`)
        return Response.json({ chiefOfStaff: null, off: null });
      const bots = answerBotsList(input, init, {
        visible: [{ id: SALES, name: "Sales", avatarSeed: "sales" }],
      });
      if (bots) return bots;
      const counts = answerBotAttention(input, init, { bots: [] });
      if (counts) return counts;
      if (method === "GET" && url.pathname === CHECK_INS_PATH)
        return Response.json({ checkIns: [], allowed: true, nextCursor: null });
      if (method === "GET" && url.pathname === ROUTINES_PATH)
        return Response.json({
          routines: [
            routine("rt_expenses", "Send the expense report", true),
            routine("rt_pipeline", "Quarterly pipeline review", false),
          ],
          nextCursor: null,
        });
      if (method === "GET" && url.pathname === GOALS_PATH)
        return Response.json({ goals: [goal], nextCursor: null });
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

function drawn(page: () => ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>{page()}</SidePanelProvider>
        </ShellProvider>
      ),
    }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const VIEWS: [string, () => ReactNode][] = [
  ["Routines for all Bots", () => <AllRoutinesView chat={null} />],
  [
    "a Bot's Routines tab",
    () => <RoutinesTabView bot={{ id: SALES, name: "Sales" }} chat={null} />,
  ],
];

test.each(VIEWS)(
  "%s: every routine row ends in its one chevron, a waiting one too",
  async (_view, page) => {
    drawn(page);
    const records = () => [
      ...document.body.querySelectorAll<HTMLElement>(".plan-record"),
    ];
    await waitFor(() => expect(records()).toHaveLength(3), { timeout: 4000 });
    await settleReactWork();
    for (const record of records()) {
      // The row is the record's one part: nothing is drawn beside it.
      expect([...record.children].map((child) => child.className)).toEqual([
        "plan-row",
      ]);
      // It ends in its chevron, and has no other.
      const row = record.firstElementChild as HTMLElement;
      expect(row.querySelectorAll(".plan-row-end")).toHaveLength(1);
      expect(row.lastElementChild?.classList.contains("plan-row-end")).toBe(
        true,
      );
    }
    // The waiting one says so in its line, and opens its view like the others: no link of its own.
    const waiting = records().find((record) =>
      record.querySelector("#plan-routine-rt_expenses"),
    );
    expect(waiting?.hasAttribute("data-plan-waiting")).toBe(true);
    expect(waiting?.textContent).toContain(skippedRunsWords(2));
    expect(waiting?.querySelector("a")).toBeNull();
  },
);
