import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { localStore } from "@openbot/shared/browser-storage";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { WorkLane, WorkPanelsToggle } from "@/components/planning/work-panels";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import { deploymentKeys } from "@/lib/deployment/queries";
import { billingKey } from "@/lib/licence/billing";
import { currentOrganizationId } from "@/lib/organizations/current";
import { cardNeededShown, hideCardNeeded } from "@/lib/plan/card-needed";
import { planKeys } from "@/lib/plan/queries";
import { WORK_PANELS_STORAGE_KEY } from "@/lib/planning/work-panels";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";
import { BOT, ENTRIES, GOALS, ROUTINES } from "./work-panels.data";

/**
 * A BOT'S WORK PANELS, beside its main chat (the new design's `#floatPlans`).
 *
 * They start hidden; Show work panels shows them and this browser remembers it. Each summary is the
 * server's: Tasks has what the Bot holds that waits on the person and what it is working on (never
 * what is done, never another Bot's), Routines the Bot's routines (a goal's schedule is the goal's),
 * Goals its goals with their numbers. Three rows (two goals), then "View all" with the whole count;
 * none, and the summary offers its add. A title opens the Bot's plan on that tab, in the panel's
 * place; Run now asks the server to run the routine.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  hideCardNeeded();
  queryClient.clear();
  globalThis.fetch = realFetch;
  localStore().removeItem(WORK_PANELS_STORAGE_KEY);
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Every write the panels asked the server for, as `METHOD path`. */
const sent: string[] = [];

function serve({ goals = GOALS }: { goals?: unknown[] } = {}) {
  sent.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = String(input instanceof Request ? input.url : input).split(
      "?",
    )[0] as string;
    if (method !== "GET")
      sent.push(
        `${method} ${path.replace(/^.*\/api\/v2\/organizations\/[^/]+/, "")}`,
      );
    if (method === "GET" && path.endsWith("/people/me/task-list"))
      return Response.json({
        entries: ENTRIES,
        counts: { needsYou: 3, beingHandled: 2, done: 1, now: 0 },
        nextCursor: null,
      });
    if (method === "GET" && path.endsWith("/routines"))
      return Response.json({ routines: ROUTINES, nextCursor: null });
    if (method === "GET" && path.endsWith("/goals"))
      return Response.json({ goals, nextCursor: null });
    if (method === "GET" && path.endsWith(`/bots/${BOT.id}/lifecycle`))
      return Response.json({
        botId: BOT.id,
        paused: false,
        pausedAt: null,
        notify: "all",
      });
    if (method === "POST" && /\/routines\/[^/]+\/run$/.test(path))
      return Response.json(
        { accepted: true, runId: "run_now" },
        { status: 202 },
      );
    if (method === "GET" && path.endsWith("/people/me/questions"))
      return Response.json({ questions: [], nextCursor: null });
    if (method === "GET" && path.endsWith("/people/me/approvals"))
      return Response.json({ approvals: [], nextCursor: null });
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

/**
 * A Bot's main chat, as far as the panels go: the head's toggle, and the chat with its lane. Resolves
 * once the panel views the frame warms have loaded, as on a person's page before they press
 * (./panel-views.ts).
 */
async function draw() {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  const bot = { id: BOT.id, name: BOT.name };
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <UndoProvider>
            <div className="work-conversation">
              <header>
                <WorkPanelsToggle />
              </header>
              <WorkLane bot={bot} chat="main_growth">
                <p>The chat</p>
              </WorkLane>
            </div>
            <SidePanelHost />
          </UndoProvider>
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await panelViewsLoaded();
  return view;
}

/** The names of a summary's row buttons and links, in order. */
function rowsOf(section: HTMLElement): string[] {
  return Array.from(
    section.querySelectorAll<HTMLElement>(".work-row, .work-goal"),
  ).map((row) => row.querySelector("b")?.textContent ?? "");
}

test("the panels start hidden, show on the toggle, and this browser remembers the choice", async () => {
  serve();
  const view = await draw();
  const toggle = await view.findByRole("button", { name: "Show work panels" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByRole("complementary", { name: "Bot work panels" })).toBe(
    null,
  );

  fireEvent.click(toggle);
  const panels = await view.findByRole("complementary", {
    name: "Bot work panels",
  });
  const hide = view.getByRole("button", { name: "Hide work panels" });
  expect(hide.getAttribute("aria-expanded")).toBe("true");
  expect(hide.getAttribute("aria-controls")).toBe(panels.id);
  expect(localStore().getItem(WORK_PANELS_STORAGE_KEY)).toBe("shown");

  // Drawn again, as after a reload: still shown.
  cleanup();
  const again = await draw();
  await again.findByRole("complementary", { name: "Bot work panels" });

  fireEvent.click(again.getByRole("button", { name: "Hide work panels" }));
  await waitFor(() =>
    expect(
      again.queryByRole("complementary", { name: "Bot work panels" }),
    ).toBe(null),
  );
  expect(localStore().getItem(WORK_PANELS_STORAGE_KEY)).toBe("hidden");
});

test("each summary shows the server's rows for this Bot, its count past three, and its numbers", async () => {
  localStore().setItem(WORK_PANELS_STORAGE_KEY, "shown");
  serve();
  const view = await draw();
  const tasks = await view.findByRole("region", { name: "Tasks" });
  const routines = view.getByRole("region", { name: "Routines" });
  const goals = view.getByRole("region", { name: "Goals" });

  // Tasks: what waits on the person, then what the Bot works on; not done, not Sales'.
  await waitFor(() =>
    expect(rowsOf(tasks)).toEqual([
      "Weekly signup report",
      "Which budget should the campaign use?",
      "Trial conversion by cohort",
    ]),
  );
  within(tasks).getByRole("button", { name: "View all 4 tasks" });
  within(tasks).getByRole("button", { name: "Give a task to Growth Analyst" });

  // Routines: the Bot's own, a goal's schedule left to the goal, each said short.
  await waitFor(() =>
    expect(rowsOf(routines)).toEqual([
      "Weekly funnel report",
      "Organic traffic check",
      "Daily metrics digest",
    ]),
  );
  within(routines).getByRole("button", { name: "View all 4 routines" });
  const funnel = routines.querySelector("#work-routine-rt_funnel");
  expect(funnel?.querySelector("em")?.textContent).toStartWith("Mondays · ");
  within(routines).getByRole("button", { name: "Schedule a routine" });

  // Goals: the measured one with its numbers and bar, the other a plain row; two, so no View all.
  await waitFor(() =>
    expect(rowsOf(goals)).toEqual([
      "Reach 5,000 monthly signups",
      "Publish four launch posts",
    ]),
  );
  const signups = goals.querySelector("#work-goal-goal_signups");
  expect(signups?.querySelector("small")?.textContent).toBe("4,400 / 5,000");
  expect(
    signups?.querySelector(".work-goal-track")?.getAttribute("data-filled"),
  ).toBe("88");
  expect(within(goals).queryByRole("button", { name: /^View all/ })).toBe(null);
});

test("a summary with nothing in it offers its add, and never while its rows load", async () => {
  localStore().setItem(WORK_PANELS_STORAGE_KEY, "shown");
  serve({ goals: [] });
  const view = await draw();
  const goals = await view.findByRole("region", { name: "Goals" });
  // The add in the head, and the same add as the summary's one row.
  await waitFor(() =>
    expect(
      within(goals).getAllByRole("button", { name: "Set a goal" }),
    ).toHaveLength(2),
  );
});

test("Run now explains a locked plan or an exhausted trial without starting anything, then works once paid", async () => {
  localStore().setItem(WORK_PANELS_STORAGE_KEY, "shown");
  serve();
  queryClient.setQueryData(billingKey, { status: "locked" });
  const view = await draw();
  const run = await view.findByRole("button", {
    name: "Run Weekly funnel report now",
  });
  await act(async () => {
    fireEvent.click(run);
  });
  expect(sent).toEqual([]);
  expect(cardNeededShown()).toBeTrue();
  expect(run.getAttribute("aria-disabled")).toBe("true");
  // The same tile's other button just opens the editor.
  expect(
    view
      .getByRole("button", { name: "Schedule a routine" })
      .getAttribute("aria-disabled"),
  ).toBeNull();
  hideCardNeeded();

  queryClient.setQueryData(billingKey, { status: "none", cardExpiresOn: null });
  queryClient.setQueryData(planKeys.current(), {
    required: true,
    status: "none",
    freeRunsAllowance: 500,
  });
  await waitFor(() => expect(run.getAttribute("aria-disabled")).toBeNull());
  await act(async () => {
    fireEvent.click(run);
  });
  expect(sent).toEqual([]);
  expect(cardNeededShown()).toBeTrue();
  hideCardNeeded();

  queryClient.setQueryData(planKeys.current(), {
    required: true,
    status: "active",
  });
  fireEvent.click(run);
  await waitFor(() => expect(sent).toEqual(["POST /routines/rt_funnel/run"]));
});

test("a title opens the Bot's plan on its tab in the panels' place, and Run now asks the server", async () => {
  localStore().setItem(WORK_PANELS_STORAGE_KEY, "shown");
  serve();
  const view = await draw();
  const routines = await view.findByRole("region", { name: "Routines" });

  const run = await within(routines).findByRole("button", {
    name: "Run Weekly funnel report now",
  });
  await act(async () => {
    fireEvent.click(run);
  });
  await waitFor(() => expect(sent).toContain("POST /routines/rt_funnel/run"));

  fireEvent.click(within(routines).getByRole("button", { name: /^Routines/ }));
  // The plan panel opens on Routines, and stands in for the summaries while it is open.
  await view.findByRole("tab", { name: "Routines", selected: true });
  await waitFor(() =>
    expect(view.queryByRole("complementary", { name: "Bot work panels" })).toBe(
      null,
    ),
  );
  // Still shown, as the person chose: the toggle says so.
  expect(
    view
      .getByRole("button", { name: "Hide work panels" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});
