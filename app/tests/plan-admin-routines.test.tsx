import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import {
  GoalStartsAdd,
  GoalTriggerStarts,
} from "@/components/planning/goal-starts-slot";
import { RoutinesTabView } from "@/components/planning/records-view";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import {
  getDraftBotRoutineMockHandler,
  getDraftBotRoutineResponseMock,
  getGetBotRoutineMockHandler,
  getGetBotRoutineTestMockHandler,
  getTestBotRoutineMockHandler,
  getTestBotRoutineResponseMock,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getListBotRoutineOrTriggerRunsMockHandler,
  getListBotRoutinesAndTriggersMockHandler,
  getListBotRoutinesAndTriggersResponseMock,
  getPauseBotRoutineOrTriggerMockHandler,
  getResumeBotRoutineOrTriggerMockHandler,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import {
  getGetBotMockHandler,
  getGetBotResponseMock,
} from "@/lib/api/generated/bots/bots.msw";
import {
  getCreateGoalTriggerMockHandler,
  getCreateGoalTriggerResponseMock,
  getDeleteGoalTriggerMockHandler,
  getDisableGoalTriggerMockHandler,
  getDisableGoalTriggerResponseMock,
  getGetGoalTriggerSecretMockHandler,
  getGetGoalTriggerSecretResponseMock,
  getListGoalTriggersMockHandler,
  getListGoalTriggersResponseMock,
  getRunGoalTriggerSampleMockHandler,
  getUpdateGoalTriggerMockHandler,
  getUpdateGoalTriggerResponseMock,
} from "@/lib/api/generated/goals/goals.msw";
import type {
  BotRoutineDetail,
  BotRoutineOrTrigger,
} from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import { queryClient } from "@/query-client";
import { Route as AdminRoutinesRoute } from "@/routes/_authed/_app/bot-admin.$botId.routines";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/**
 * BOT ADMIN'S ROUTINES & TRIGGERS AND A GOAL'S TRIGGERS, IN THE NEW DESIGN'S PLAN PANEL, through the
 * real components and the API as the spec serves it (the MSW handlers generated beside the client,
 * with the spec's own examples):
 *
 * - whoever sets a Bot up finds Routines & triggers after the Bot's routines; it lists everyone's
 *   routines and triggers with who set each up, pauses one at the API's address, opens one to its
 *   details and run history, and drafts one from the box paused, opened at once, whose Test asks
 *   whether its writes are simulated or real before it runs;
 * - nobody else sees it, nor does anyone where Bot Admin isn't offered (the personal edition) or the
 *   new design is off;
 * - today's Bot Admin tab sends its address there under the new design, and stays without it;
 * - a goal's Starts says when its app event never starts it, switches a trigger off at the API, and
 *   opens the trigger's sheet: its URL, its key and header, Run sample, Edit trigger, and Remove
 *   trigger, asked first;
 * - Add trigger and Edit trigger share the design's form, which says what to fix beside the field.
 */

process.env.TZ = "America/Los_Angeles";

const BOT = "sales-desk";
const ORG = "default";
const DRAFTED = getDraftBotRoutineResponseMock().routine as BotRoutineDetail;

let redesign = true;
let botAdmin = true;
let canManage = true;
let triggerSamples = true;
let made: BotRoutineOrTrigger[] = [];
const requests: string[] = [];
const bodies: Record<string, unknown[]> = {};

async function keep(write: string, request: Request) {
  const kept = bodies[write] ?? [];
  kept.push(await request.json());
  bodies[write] = kept;
}

const server = setupServer(
  getListBotRoutinesAndTriggersMockHandler(() => {
    const page = getListBotRoutinesAndTriggersResponseMock();
    return { ...page, items: [...made, ...page.items] };
  }),
  getListBotRoutineOrTriggerRunsMockHandler(),
  getPauseBotRoutineOrTriggerMockHandler(),
  getResumeBotRoutineOrTriggerMockHandler(),
  getDraftBotRoutineMockHandler(async ({ request }) => {
    await keep("draft", request);
    made = [DRAFTED.item];
    return getDraftBotRoutineResponseMock();
  }),
  getGetBotRoutineMockHandler(),
  getTestBotRoutineMockHandler(async ({ request }) => {
    await keep("test", request);
    return getTestBotRoutineResponseMock();
  }),
  getGetBotRoutineTestMockHandler(),
  getGetBotMockHandler(() => ({
    bot: {
      ...getGetBotResponseMock().bot,
      id: BOT,
      name: "Sales desk",
      canManage,
    },
  })),
  getListGoalTriggersMockHandler(),
  getDisableGoalTriggerMockHandler(() => ({
    trigger: { ...getDisableGoalTriggerResponseMock().trigger, enabled: false },
  })),
  getDeleteGoalTriggerMockHandler(),
  getCreateGoalTriggerMockHandler(async ({ request }) => {
    await keep("create", request);
    return getCreateGoalTriggerResponseMock();
  }),
  getGetGoalTriggerSecretMockHandler(),
  getUpdateGoalTriggerMockHandler(async ({ request }) => {
    await keep("update", request);
    return getUpdateGoalTriggerResponseMock();
  }),
  getRunGoalTriggerSampleMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({
      ...deploymentBody(),
      botAdmin,
      redesign,
      triggerSamples,
    }),
  ),
  // Anything else around it (the person's routines and goals, the Bot's proactivity): not this
  // test's business.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}`);
});

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://openbot.invalid/",
    width: 1440,
    height: 900,
  });
  setCurrentOrganization(ORG);
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  redesign = true;
  botAdmin = true;
  canManage = true;
  triggerSamples = true;
  made = [];
  requests.length = 0;
  for (const key of Object.keys(bodies)) delete bodies[key];
  delete document.documentElement.dataset.redesign;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** `content` in the new design's frame, with its side panel, as a Bot's chat draws the plan panel. */
function draw(content: ReactNode) {
  document.documentElement.dataset.redesign = "";
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          {content}
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const drawRoutinesTab = () =>
  draw(<RoutinesTabView bot={{ id: BOT, name: "Sales desk" }} chat={null} />);

const ROUTINES_AND_TRIGGERS = /Routines & triggers/;

async function openGroup(view: ReturnType<typeof draw>) {
  fireEvent.click(
    await view.findByRole("button", { name: ROUTINES_AND_TRIGGERS }),
  );
  return within(
    (await view.findByText(/Everything that starts Sales desk/)).closest(
      "[data-plan-view]",
    ) as HTMLElement,
  );
}

test("whoever sets the Bot up finds everyone's routines and triggers, with who set each up, and pauses one at the API's address", async () => {
  const view = drawRoutinesTab();
  const group = await openGroup(view);

  const routine = (await group.findByText("Monday pipeline review")).closest(
    "[data-item-kind]",
  ) as HTMLElement;
  expect(routine.dataset.itemKind).toBe("routine");
  expect(routine.querySelector("[data-set-up-by]")?.textContent).toContain(
    "Set up by Maya Chen",
  );
  // Every kind the Bot has, the goal and its trigger included.
  expect(group.getByText("Keep the deal desk queue under five")).toBeTruthy();
  expect(
    view.container.querySelector("[data-item-kind=trigger]"),
  ).not.toBeNull();

  fireEvent.click(
    within(routine).getByRole("switch", {
      name: "Pause Monday pipeline review",
    }),
  );
  await waitFor(() =>
    expect(requests).toContain(
      `POST /api/v2/organizations/${ORG}/bots/${BOT}/routines-and-triggers/routine/3c1f9a52-7e2d-4b8a-9f10-6d5e4c3b2a19/pause`,
    ),
  );
});

test("an item opens to its own view: its details and its run history", async () => {
  const view = drawRoutinesTab();
  const group = await openGroup(view);
  const trigger = view.container.querySelector(
    "[data-item-kind=trigger] [data-plan-admin-item]",
  ) as HTMLElement;
  expect(trigger).not.toBeNull();
  fireEvent.click(trigger);

  const item = within(
    (await view.findByText("Its webhook is called")).closest(
      "[data-plan-view]",
    ) as HTMLElement,
  );
  expect(item.getByText("Set up by")).toBeTruthy();
  const history = await item.findByRole("region", {
    name: "Run history of Webhook",
  });
  await waitFor(() =>
    expect(within(history).getAllByRole("listitem").length).toBeGreaterThan(0),
  );
  void group;
});

test("a routine described in the box is drafted paused and opens at once; Test asks simulated or real before it runs", async () => {
  const view = drawRoutinesTab();
  const group = await openGroup(view);
  const box = await group.findByRole("textbox", {
    name: "Describe a routine or trigger",
  });
  const user = userEvent.setup({ document });
  await user.type(
    box,
    "Every weekday at 9, summarize deals that changed overnight",
  );
  fireEvent.submit(box.closest("form") as HTMLFormElement);

  // Its own view, with its draft note and Test right there.
  const note = await view.findByText(
    (_, element) => element?.hasAttribute("data-draft-note") === true,
  );
  const item = note.closest("[data-plan-view]") as HTMLElement;
  expect(item.dataset.itemState).toBe("paused");
  expect(bodies.draft).toHaveLength(1);

  fireEvent.click(within(item).getByRole("button", { name: /^Test$/ }));
  const warning = await view.findByRole("dialog");
  expect(warning.hasAttribute("data-routine-test-warning")).toBe(true);
  // Neither is chosen for the person, and nothing runs before they choose.
  expect(bodies.test).toBeUndefined();
  expect(warning.querySelector("[data-writes=simulated]")).not.toBeNull();
  expect(warning.querySelector("[data-writes=real]")).not.toBeNull();
  fireEvent.click(
    warning.querySelector("[data-writes=simulated]") as HTMLElement,
  );
  await waitFor(() => expect(bodies.test).toEqual([{ writes: "simulated" }]));
});

test("nobody else sees it: not someone who doesn't set the Bot up, not where Bot Admin isn't offered, not without the new design", async () => {
  for (const world of [
    { canManage: false },
    // The personal edition: the server never offers Bot Admin there.
    { botAdmin: false },
    { redesign: false },
  ]) {
    canManage = world.canManage ?? true;
    botAdmin = world.botAdmin ?? true;
    redesign = world.redesign ?? true;
    const view = drawRoutinesTab();
    await view.findByRole("button", { name: /Routines for all Bots/ });
    await settleReactWork();
    expect(
      view.queryByRole("button", { name: ROUTINES_AND_TRIGGERS }),
    ).toBeNull();
    expect(
      requests.some((line) => line.includes("routines-and-triggers")),
    ).toBe(false);
    cleanup();
    queryClient.clear();
    requests.length = 0;
  }
});

/** Today's Bot Admin tab's address, opened through its real `beforeLoad`: where it lands. */
async function adminTabGoes(): Promise<{
  pathname: string;
  search: unknown;
}> {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: routeTreeWith(root, [
      real(AdminRoutinesRoute, {
        take: ["beforeLoad"],
        component: () => <p>Bot Admin, Routines</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/bots/$agentId",
        component: () => <p>The Bot</p>,
      }),
    ]),
    context: { queryClient },
    history: createMemoryHistory({
      initialEntries: [`/bot-admin/${BOT}/routines`],
    }),
  } as never) as unknown as {
    load: () => Promise<void>;
    state: { location: { pathname: string; search: unknown } };
  };
  await router.load();
  const { pathname, search } = router.state.location;
  return { pathname, search };
}

test("under the new design, today's Bot Admin tab sends its address to Routines & triggers in the plan panel; without it, the tab stays", async () => {
  queryClient.setQueryData(deploymentKeys.redesign(ORG), true);
  expect(await adminTabGoes()).toEqual({
    pathname: `/bots/${BOT}`,
    search: { settings: "adminRoutines" },
  });

  queryClient.setQueryData(deploymentKeys.redesign(ORG), false);
  expect((await adminTabGoes()).pathname).toBe(`/bot-admin/${BOT}/routines`);
});

const TRIGGER = getListGoalTriggersResponseMock().triggers[0];
const GOAL: ResponsibilityRecord = {
  id: TRIGGER?.goalId ?? "goal",
  botId: BOT,
  conversationId: "conversation-1",
  threadId: "thread-1",
  title: "Keep the deal desk queue under five",
  instruction: "Work the queue down.",
  successCriteria: "",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [
    // Named wrong: no connector sends an event by this name.
    { source: "connector", eventType: "gmail.new_message" },
    { source: "connector", eventType: "GMAIL_NEW_GMAIL_MESSAGE" },
  ],
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
} as ResponsibilityRecord;

/** A goal's Starts as its view in the plan panel mounts it: Trigger beside it, then its rows. */
const drawStarts = (goal: ResponsibilityRecord = GOAL) =>
  draw(
    <>
      <GoalStartsAdd goal={goal} />
      <GoalTriggerStarts goal={goal} />
    </>,
  );

test("a goal's Starts says when its app event never starts it, and which does", async () => {
  const view = drawStarts();
  await view.findByRole("switch", { name: /^Trigger · Webhook/ });
  const never = view.container.querySelector(
    '[data-event="connector:gmail.new_message"]',
  ) as HTMLElement;
  const starts = view.container.querySelector(
    '[data-event="connector:GMAIL_NEW_GMAIL_MESSAGE"]',
  ) as HTMLElement;
  await waitFor(() => expect(never.dataset.starts).toBe("never"));
  expect(never.querySelector("[data-never-starts]")).not.toBeNull();
  expect(starts.dataset.starts).toBe("yes");
  expect(starts.querySelector("[data-never-starts]")).toBeNull();
});

test("a goal's trigger switches off at the API, and its sheet gives its URL, its key and header, and Remove trigger, asked first", async () => {
  const view = drawStarts();
  const toggle = await view.findByRole("switch", {
    name: /^Trigger · Webhook/,
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(requests).toContain(
      `POST /api/v2/organizations/${ORG}/goals/${GOAL.id}/triggers/${TRIGGER?.id}/disable`,
    ),
  );

  fireEvent.click(
    view.getByRole("button", { name: "Trigger options for Webhook" }),
  );
  const sheet = await view.findByRole("dialog");
  expect(within(sheet).getByText(TRIGGER?.url ?? "")).toBeTruthy();
  expect(within(sheet).getByRole("button", { name: "Copy URL" })).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Show key" }));
  const key = getGetGoalTriggerSecretResponseMock().secret ?? "";
  expect(await within(sheet).findByText(key)).toBeTruthy();
  expect(
    within(sheet).getByRole("button", { name: "Copy header" }),
  ).toBeTruthy();
  expect(
    within(sheet).getByRole("button", { name: "Replace key" }),
  ).toBeTruthy();

  fireEvent.click(
    within(sheet).getByRole("button", { name: /Remove trigger/ }),
  );
  const confirm = await view.findByRole("dialog", { name: "Remove trigger?" });
  // Nothing is removed before the person says so.
  expect(requests.some((line) => line.startsWith("DELETE"))).toBe(false);
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(requests).toContain(
      `DELETE /api/v2/organizations/${ORG}/goals/${GOAL.id}/triggers/${TRIGGER?.id}`,
    ),
  );
});

test("Trigger beside Starts adds one as the goal page does, and its sheet opens at once with its new key", async () => {
  const view = drawStarts();
  fireEvent.click(await view.findByRole("button", { name: "Trigger" }));
  const adding = await view.findByRole("dialog", { name: "Add trigger" });
  fireEvent.submit(adding.querySelector("form") as HTMLFormElement);
  await waitFor(() => expect(bodies.create).toHaveLength(1));
  expect(bodies.create?.[0]).toMatchObject({ config: { kind: "webhook" } });
  const sheet = await view.findByRole("dialog", { name: "Webhook trigger" });
  // The key it was made with, shown once, without reading it again.
  expect(
    await within(sheet).findByText(
      getCreateGoalTriggerResponseMock().secret ?? "",
    ),
  ).toBeTruthy();
});

const TRIGGER_AT = `/api/v2/organizations/${ORG}/goals/${GOAL.id}/triggers/${TRIGGER?.id}`;

async function openSheet(view: ReturnType<typeof draw>) {
  fireEvent.click(
    await view.findByRole("button", { name: "Trigger options for Webhook" }),
  );
  return within(await view.findByRole("dialog", { name: "Webhook trigger" }));
}

test("Run sample starts the goal at the API's sample address; Edit trigger opens what it listens for and Save sends it", async () => {
  const view = drawStarts();
  const sheet = await openSheet(view);
  const sample = await sheet.findByRole("button", { name: /Run sample/ });
  expect(sample.hasAttribute("disabled")).toBe(false);
  fireEvent.click(sample);
  await waitFor(() => expect(requests).toContain(`POST ${TRIGGER_AT}/sample`));
  await waitFor(() =>
    expect(sample.getAttribute("data-sample-state")).toBe("started"),
  );

  fireEvent.click(sheet.getByRole("button", { name: /Edit trigger/ }));
  const editing = await view.findByRole("dialog", { name: "Edit trigger" });
  // A saved trigger's kind never changes, so the form names it instead of asking.
  expect(within(editing).queryByLabelText("Source")).toBeNull();
  const user = userEvent.setup({ document });
  await user.type(
    within(editing).getByLabelText("Events (optional)"),
    "deploy.finished, deploy.failed",
  );
  fireEvent.click(within(editing).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(bodies.update).toHaveLength(1));
  expect(bodies.update?.[0]).toEqual({
    config: {
      kind: "webhook",
      filter: { eventTypes: ["deploy.finished", "deploy.failed"] },
    },
  });
  expect(requests).toContain(`PATCH ${TRIGGER_AT}`);
  // Nothing new is made: the trigger keeps its address and key.
  expect(bodies.create).toBeUndefined();
});

test("Run sample says why it can't run, and an older server's sheet doesn't offer it", async () => {
  const paused = { ...TRIGGER, enabled: false } as NonNullable<typeof TRIGGER>;
  server.use(
    getListGoalTriggersMockHandler({ triggers: [paused], nextCursor: null }),
  );
  const view = drawStarts();
  let sheet = await openSheet(view);
  const sample = await sheet.findByRole("button", { name: /Run sample/ });
  expect(sample.hasAttribute("disabled")).toBe(true);
  expect(sample.getAttribute("data-sample-state")).toBe("blocked");
  expect(sample.textContent).toContain("This trigger is paused.");
  cleanup();
  queryClient.clear();

  triggerSamples = false;
  const older = drawStarts();
  sheet = await openSheet(older);
  expect(sheet.getByRole("button", { name: /Edit trigger/ })).toBeTruthy();
  expect(sheet.queryByRole("button", { name: /Run sample/ })).toBeNull();
  expect(requests.some((line) => line.endsWith("/sample"))).toBe(false);
});

test("Add trigger says what to fix beside the field, and sends nothing until it is fixed", async () => {
  const view = drawStarts();
  fireEvent.click(await view.findByRole("button", { name: "Trigger" }));
  const adding = await view.findByRole("dialog", { name: "Add trigger" });
  const form = within(adding);
  const user = userEvent.setup({ document });
  fireEvent.click(form.getByRole("button", { name: /Match a field/ }));
  await user.type(await form.findByLabelText("Field"), "data.team.key");
  fireEvent.click(form.getByRole("button", { name: "Add trigger" }));
  const equals = form.getByLabelText("Equals");
  await waitFor(() => expect(equals.getAttribute("aria-invalid")).toBe("true"));
  expect(bodies.create).toBeUndefined();

  await user.type(equals, "ENG");
  expect(equals.getAttribute("aria-invalid")).toBeNull();
  fireEvent.click(form.getByRole("button", { name: "Add trigger" }));
  await waitFor(() => expect(bodies.create).toHaveLength(1));
  expect(bodies.create?.[0]).toEqual({
    config: {
      kind: "webhook",
      filter: {
        eventTypes: [],
        field: { path: "data.team.key", equals: "ENG" },
      },
    },
  });
});

test("a completed goal's trigger can only be removed: no Run sample, no Edit trigger", async () => {
  const view = drawStarts({
    ...GOAL,
    status: "completed",
  } as ResponsibilityRecord);
  const sheet = await openSheet(view);
  expect(sheet.getByRole("button", { name: /Remove trigger/ })).toBeTruthy();
  expect(sheet.queryByRole("button", { name: /Run sample/ })).toBeNull();
  expect(sheet.queryByRole("button", { name: /Edit trigger/ })).toBeNull();
});

test("a completed goal's Starts offers no Trigger and no switch that works", async () => {
  const view = drawStarts({
    ...GOAL,
    status: "completed",
  } as ResponsibilityRecord);
  const toggle = await view.findByRole("switch", {
    name: /^Trigger · Webhook/,
  });
  expect(
    toggle.hasAttribute("disabled") ||
      toggle.getAttribute("aria-disabled") === "true",
  ).toBe(true);
  expect(view.queryByRole("button", { name: "Trigger" })).toBeNull();
});
