import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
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
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { BotRoutinesAndTriggers } from "@/components/bot-admin/routines-and-triggers";
import {
  getGetBotRoutineMockHandler,
  getGetBotRoutineResponseMock,
  getGetBotRoutineTestMockHandler,
  getGetBotRoutineTestResponseMock,
  getTestBotRoutineMockHandler,
  getTestBotRoutineResponseMock,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getCreateBotRoutineTriggerMockHandler,
  getCreateBotRoutineTriggerResponseMock,
  getListBotRoutineEventsMockHandler,
  getListBotRoutineEventsResponseMock,
} from "@/lib/api/generated/bot-routine-events/bot-routine-events.msw";
import {
  getListBotRoutineOrTriggerRunsMockHandler,
  getListBotRoutinesAndTriggersMockHandler,
  getListBotRoutinesAndTriggersResponseMock,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import type {
  BotRoutineDetail,
  BotRoutineOrTrigger,
} from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's routines an app event starts, on Routines & triggers, talking to the API as the spec
 * serves it (the MSW handlers Orval generates beside the client, with the spec's own examples): More
 * triggers lists the Bot's apps and their events; picking one makes the routine paused, listed first
 * and open, with the note to test it and turn it on, When saying the app and its event, and Posts in
 * a new conversation for each event; an app the person hasn't connected says so and can't be picked;
 * Test runs on the person's newest real item and shows what it used, or the server's refusal; a
 * skipped run says why; and none of it shows where Bot Admin is off.
 */

process.env.TZ = "America/Los_Angeles";

const BOT = "sales-desk";
const ORG = "/api/v2/organizations/default";
const MADE = getCreateBotRoutineTriggerResponseMock()
  .routine as BotRoutineDetail;
const MADE_ID = MADE.item.id;

let botAdmin = true;
let made: BotRoutineOrTrigger[] = [];
const requests: string[] = [];
const keys: string[] = [];
const bodies: Record<string, unknown[]> = {};

async function keep(write: string, request: Request) {
  const kept = bodies[write] ?? [];
  kept.push(await request.json());
  bodies[write] = kept;
}

/** A server that keeps what it was told: a routine made from an event is listed from then on. */
const server = setupServer(
  getListBotRoutinesAndTriggersMockHandler(() => {
    const page = getListBotRoutinesAndTriggersResponseMock();
    return { ...page, items: [...made, ...page.items] };
  }),
  getListBotRoutineOrTriggerRunsMockHandler(),
  getListBotRoutineEventsMockHandler(),
  getCreateBotRoutineTriggerMockHandler(async ({ request }) => {
    keys.push(request.headers.get("Idempotency-Key") ?? "");
    await keep("trigger", request);
    made = [MADE.item];
    return getCreateBotRoutineTriggerResponseMock();
  }),
  getGetBotRoutineMockHandler(({ params }) =>
    params.routineId === MADE_ID
      ? { routine: MADE }
      : getGetBotRoutineResponseMock(),
  ),
  getTestBotRoutineMockHandler(async ({ request }) => {
    await keep("test", request);
    return getTestBotRoutineResponseMock();
  }),
  getGetBotRoutineTestMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ ...deploymentBody(), botAdmin }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  botAdmin = true;
  made = [];
  requests.length = 0;
  keys.length = 0;
  for (const key of Object.keys(bodies)) delete bodies[key];
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw() {
  const root = createRootRoute({
    component: () => <BotRoutinesAndTriggers botId={BOT} />,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const rowOf = (element: HTMLElement) =>
  element.closest<HTMLElement>("[data-slot=item]") as HTMLElement;

/** Opens More triggers; resolves to its panel once the Bot's apps are listed. */
async function openPicker(view: ReturnType<typeof draw>): Promise<HTMLElement> {
  fireEvent.click(await view.findByRole("button", { name: /More triggers/ }));
  const panel = await view.findByRole("dialog", { name: "More triggers" });
  await within(panel).findByRole("tablist", { name: "Connected services" });
  return panel;
}

/** Picks Gmail's new email; resolves to the routine's row once it is listed. */
async function pickedNewEmail(
  view: ReturnType<typeof draw>,
): Promise<HTMLElement> {
  const panel = await openPicker(view);
  fireEvent.click(
    panel.querySelector("[data-event-type=GMAIL_NEW_GMAIL_MESSAGE]") as Element,
  );
  return rowOf(await view.findByText(MADE.item.name));
}

test("picking an app's event makes the routine paused, first and open, starting when the app sends it", async () => {
  const view = draw();
  const panel = await openPicker(view);
  // Each of the Bot's apps is a tab, the first chosen, with its events to pick.
  const tabs = within(panel).getAllByRole("tab");
  expect(tabs.map((tab) => tab.dataset.appId)).toEqual(["gmail", "hubspot"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

  fireEvent.click(
    panel.querySelector("[data-event-type=GMAIL_NEW_GMAIL_MESSAGE]") as Element,
  );
  const row = rowOf(await view.findByText(MADE.item.name));

  // The app and the event, with one key for the press, at the Bot's triggers address.
  expect(requests).toContain(`POST ${ORG}/bots/${BOT}/routine-triggers`);
  expect(bodies.trigger).toEqual([
    { appId: "gmail", eventType: "GMAIL_NEW_GMAIL_MESSAGE" },
  ]);
  expect(keys).toHaveLength(1);
  expect(keys[0]).not.toBe("");
  // The picker closes; the routine is paused, a draft, first in the list, and open.
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "More triggers" })).toBeNull(),
  );
  expect(row.dataset.itemState).toBe("paused");
  expect(row.hasAttribute("data-item-draft")).toBe(true);
  expect(view.container.querySelector("[data-slot=item]")).toBe(row);
  expect(
    within(row)
      .getByRole("button", { name: `Hide details for ${MADE.item.name}` })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  // Its note says where it came from, and When says the app and its event in place of a schedule.
  await waitFor(() =>
    expect(row.querySelector("[data-draft-note]")?.textContent).toContain(
      "Gmail",
    ),
  );
  const when = row.querySelector("[data-starts]") as HTMLElement;
  expect(when.dataset.starts).toBe("app-event");
  expect(when.textContent).toContain("Gmail");
  expect(when.textContent).toContain("new email");
  // Each event posts in its own new conversation, in the server's words; Change is still there.
  expect(row.querySelector("[data-posts-in]")?.textContent).toBe(
    MADE.destination.words,
  );
  expect(
    within(row).getByRole("button", {
      name: `Change where ${MADE.item.name} posts`,
    }),
  ).toBeTruthy();
});

/*
 * Connect another account opens this Bot's own Connectors tab in Bot admin, by the Bot's id. It once went
 * to the old Bot page by an agent id, which forwards to Bot admin only for some people.
 */
test("Manage this Bot's connectors opens its Connectors tab in Bot admin", async () => {
  const view = draw();
  const panel = await openPicker(view);
  const link = within(panel).getByRole("link", {
    name: "Manage this Bot's connectors",
  });
  expect(new URL((link as HTMLAnchorElement).href).pathname).toBe(
    `/bot-admin/${BOT}/connectors`,
  );
});

test("an app the person hasn't connected says so, and its events can't be picked", async () => {
  const view = draw();
  const panel = await openPicker(view);
  const hubspot = within(panel)
    .getAllByRole("tab")
    .find((tab) => tab.dataset.appId === "hubspot") as HTMLElement;
  fireEvent.click(hubspot);
  await waitFor(() =>
    expect(hubspot.getAttribute("aria-selected")).toBe("true"),
  );
  const tabpanel = within(panel).getByRole("tabpanel");
  const expected = getListBotRoutineEventsResponseMock().apps[1];
  expect(tabpanel.querySelector("[data-events-note]")?.textContent).toBe(
    expected?.note ?? "",
  );
  const event = tabpanel.querySelector(
    "[data-event-type=HUBSPOT_DEAL_STAGE_UPDATED_TRIGGER]",
  ) as HTMLButtonElement;
  expect(event.disabled).toBe(true);
  fireEvent.click(event);
  await settleReactWork();
  expect(bodies.trigger).toBeUndefined();
});

test("a Bot with no app that can start a routine says why, from the server", async () => {
  const note = "Connected services aren't set up in this OpenBot.";
  server.use(getListBotRoutineEventsMockHandler({ apps: [], note }));
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: /More triggers/ }));
  const panel = await view.findByRole("dialog", { name: "More triggers" });
  const said = await waitFor(() => {
    const found = panel.querySelector("[data-events-note]");
    if (!found) throw new Error("no note yet");
    return found;
  });
  expect(said.textContent).toBe(note);
  expect(within(panel).queryByRole("tablist")).toBeNull();
});

test("Test runs on your newest real item from the app and shows what it used", async () => {
  const used = "Used your newest Gmail item: Email from Jane Doe: Q3 pricing.";
  server.use(
    getGetBotRoutineTestMockHandler({
      test: { ...getGetBotRoutineTestResponseMock().test, input: used },
    }),
  );
  const view = draw();
  const row = await pickedNewEmail(view);
  // The detail is read before the warning names the app.
  await waitFor(() =>
    expect(row.querySelector("[data-starts]")).not.toBeNull(),
  );

  fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
  const warning = await view.findByRole("dialog");
  expect(warning.textContent).toContain("Gmail");
  fireEvent.click(
    warning.querySelector("[data-writes=simulated]") as HTMLElement,
  );

  await waitFor(() =>
    expect(
      row.querySelector("[data-test-status]")?.getAttribute("data-test-status"),
    ).toBe("succeeded"),
  );
  // No sample is sent: the server reads the newest real item, and says which it used.
  expect(bodies.test).toEqual([{ writes: "simulated" }]);
  expect(requests).toContain(
    `POST ${ORG}/bots/${BOT}/routines/${MADE_ID}/tests`,
  );
  expect(row.querySelector("[data-test-status]")?.textContent).toContain(used);
});

test("a test with nothing to run on is refused in the server's words, and nothing runs", async () => {
  const detail =
    "There's no email in your Gmail to test with. Send yourself one, then test again.";
  server.use(
    http.post(
      "*/api/v2/organizations/:organizationId/bots/:botId/routines/:routineId/tests",
      () =>
        HttpResponse.json(
          {
            type: "https://open.bot/errors/validation-error",
            title: "Request validation failed.",
            status: 400,
            detail,
            code: "VALIDATION_ERROR",
            category: "validation",
            retryable: false,
          },
          {
            status: 400,
            headers: { "Content-Type": "application/problem+json" },
          },
        ),
    ),
  );
  const view = draw();
  const row = await pickedNewEmail(view);
  fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
  const warning = await view.findByRole("dialog");
  fireEvent.click(warning.querySelector("[data-writes=real]") as HTMLElement);
  const said = await within(warning).findByRole("alert");
  expect(said.textContent).toBe(detail);
  // The warning stays open with the reason, and no result is drawn.
  expect(row.querySelector("[data-test-status]")).toBeNull();
});

test("an event's skipped run says why on the run history", async () => {
  const why =
    "Skipped: your routines took 30 events in the last hour, the most an hour allows.";
  made = [{ ...MADE.item, state: "on", draft: false }];
  server.use(
    getListBotRoutineOrTriggerRunsMockHandler({
      runs: [
        {
          id: "run-skipped",
          status: "skipped",
          startedAt: "2026-12-16T15:00:00.000Z",
          finishedAt: "2026-12-16T15:00:00.000Z",
          why,
          source: "event",
        },
      ],
      nextCursor: null,
    }),
  );
  const view = draw();
  const row = rowOf(await view.findByText(MADE.item.name));
  fireEvent.click(
    within(row).getByRole("button", {
      name: `Show details for ${MADE.item.name}`,
    }),
  );
  const history = await within(row).findByRole("region", {
    name: `Run history of ${MADE.item.name}`,
  });
  const run = await waitFor(() => {
    const found = history.querySelector("[data-run-status=skipped]");
    if (!found) throw new Error("no run yet");
    return found;
  });
  expect(run.textContent).toContain(why);
});

test("where Bot Admin is off, there's no More triggers, and the Bot's apps are never read", async () => {
  botAdmin = false;
  made = [MADE.item];
  const view = draw();
  await view.findByText(MADE.item.name);
  await waitFor(() =>
    expect(requests.some((line) => line.endsWith("/deployment"))).toBe(true),
  );
  await settleReactWork();

  expect(view.queryByRole("button", { name: /More triggers/ })).toBeNull();
  expect(requests.filter((line) => line.includes("/routine-events"))).toEqual(
    [],
  );
});
