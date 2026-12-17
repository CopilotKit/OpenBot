import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
  getListBotRoutineOrTriggerRunsMockHandler,
  getListBotRoutinesAndTriggersMockHandler,
  getListBotRoutinesAndTriggersResponseMock,
  getPauseBotRoutineOrTriggerMockHandler,
  getPauseBotRoutineOrTriggerResponseMock,
  getResumeBotRoutineOrTriggerMockHandler,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's Routines & triggers, talking to the API as the spec serves it: the MSW handlers Orval
 * generates beside the client, answering with the spec's own examples. Every routine, goal and
 * trigger of the Bot is listed in the prototype's words, with who set it up; the switch pauses and
 * resumes it at the API's address; and a row opens to its details and its run history, skipped runs
 * and their reason included. Nothing is read at the person's own routines addresses.
 */

// The prototype's times are a Pacific morning: "Next run Mon Dec 14, 8:00 AM".
process.env.TZ = "America/Los_Angeles";

const BOT = "sales-desk";
const requests: string[] = [];
const keys: string[] = [];
const server = setupServer(
  getListBotRoutinesAndTriggersMockHandler(),
  getListBotRoutineOrTriggerRunsMockHandler(),
  getPauseBotRoutineOrTriggerMockHandler(({ request }) => {
    keys.push(request.headers.get("idempotency-key") ?? "");
    return getPauseBotRoutineOrTriggerResponseMock();
  }),
  getResumeBotRoutineOrTriggerMockHandler(),
  // Whether Bot Admin is offered here: yes, until the server says otherwise.
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ ...deploymentBody(), botAdmin: true }),
  ),
  // Who is signed in, and anything else around it: not this test's business.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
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
  requests.length = 0;
  keys.length = 0;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** What the Bot page asks while it draws the tab: whether Bot Admin is offered here. */
function OfferedHere() {
  useBotAdmin();
  return null;
}

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <OfferedHere />
      <BotRoutinesAndTriggers botId={BOT} />
    </QueryClientProvider>,
  );
}

const deploymentReads = () =>
  requests.filter((line) => line.endsWith("/deployment")).length;

/** A 403 as the spec's examples answer it: problem details, the sentence in `detail`. */
const problem = (code: string, detail: string) =>
  HttpResponse.json(
    {
      type: "https://open.bot/errors/example",
      title: "Authorization required.",
      status: 403,
      detail,
      code,
      category: "permission",
      retryable: false,
      requestId: "req_example",
    },
    { status: 403, headers: { "Content-Type": "application/problem+json" } },
  );

const rowOf = (element: HTMLElement) =>
  element.closest<HTMLElement>("[data-slot=item]") as HTMLElement;

test("every routine, goal and trigger of the Bot is listed in the prototype's words, with who set it up", async () => {
  const view = draw();

  const routine = rowOf(await view.findByText("Monday pipeline review"));
  expect(within(routine).getByText("Routine")).toBeTruthy();
  expect(
    within(routine).getByText(
      "Every Monday at 8:00 AM: Write the weekly review: new, slipped and at-risk deals.",
    ),
  ).toBeTruthy();
  expect(
    within(routine).getByText("Last ran Dec 7 · Next run Mon Dec 14, 8:00 AM"),
  ).toBeTruthy();
  expect(within(routine).getByText("Set up by Maya Chen")).toBeTruthy();
  // Somebody else's conversation is never named.
  expect(
    within(routine).getByText("Posts in Maya Chen's conversation"),
  ).toBeTruthy();
  const on = within(routine).getByRole("switch", {
    name: "Pause Monday pipeline review",
  });
  expect(on.getAttribute("aria-checked")).toBe("true");

  const goal = rowOf(view.getByText("Keep the deal desk queue under five"));
  expect(within(goal).getByText("Goal")).toBeTruthy();
  expect(within(goal).getByText("Hasn't run yet")).toBeTruthy();

  // The goal's webhook trigger, paused, with what it starts.
  const trigger = view
    .getAllByText("Webhook")
    .map(rowOf)
    .find((row) => row.dataset.itemKind === "trigger") as HTMLElement;
  expect(trigger.dataset.itemState).toBe("paused");
  expect(
    within(trigger).getByText(
      'When its webhook is called: work on the goal "Keep the deal desk queue under five".',
    ),
  ).toBeTruthy();
  expect(within(trigger).getByText("Paused")).toBeTruthy();
  expect(
    within(trigger)
      .getByRole("switch", { name: "Turn on Webhook" })
      .getAttribute("aria-checked"),
  ).toBe("false");

  // Read at the Bot's own address, and never at the person's own routines, goals or checks.
  expect(requests).toContain(
    `GET /api/v2/organizations/default/bots/${BOT}/routines-and-triggers?limit=100`,
  );
  expect(
    requests.filter((line) =>
      /\/(routines|responsibilities|check-ins|proactive)(\?|\/|$)/.test(line),
    ),
  ).toEqual([]);
});

test("the switch pauses at the API's address, with its own Idempotency-Key, and the row says Paused at once", async () => {
  // A server that keeps what it was told: once paused, the list answers it paused.
  let paused = false;
  server.use(
    getListBotRoutinesAndTriggersMockHandler(() => {
      const page = getListBotRoutinesAndTriggersResponseMock();
      const answered = getPauseBotRoutineOrTriggerResponseMock().item;
      return {
        ...page,
        items: page.items.map((each) =>
          paused && each.id === answered.id ? answered : each,
        ),
      };
    }),
    getPauseBotRoutineOrTriggerMockHandler(({ request }) => {
      keys.push(request.headers.get("idempotency-key") ?? "");
      paused = true;
      return getPauseBotRoutineOrTriggerResponseMock();
    }),
  );
  const view = draw();
  const routine = rowOf(await view.findByText("Monday pipeline review"));

  fireEvent.click(
    within(routine).getByRole("switch", {
      name: "Pause Monday pipeline review",
    }),
  );

  // The server's answer, not only the press: Paused, and the switch off, once the pause is done.
  expect(await within(routine).findByText("Paused")).toBeTruthy();
  const off = within(routine).getByRole("switch", {
    name: "Turn on Monday pipeline review",
  });
  await waitFor(() => expect(off.getAttribute("aria-checked")).toBe("false"));
  expect(requests).toContain(
    `POST /api/v2/organizations/default/bots/${BOT}/routines-and-triggers/routine/3c1f9a52-7e2d-4b8a-9f10-6d5e4c3b2a19/pause`,
  );
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
});

test("a refused switch goes back and says the server's reason", async () => {
  server.use(
    http.post(
      "*/api/v2/organizations/:organizationId/bots/:botId/routines-and-triggers/:kind/:id/resume",
      () =>
        problem(
          "PERMISSION_DENIED",
          "Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
        ),
    ),
  );
  const view = draw();
  await view.findByText("Monday pipeline review");
  const trigger = view
    .getAllByText("Webhook")
    .map(rowOf)
    .find((row) => row.dataset.itemKind === "trigger") as HTMLElement;

  fireEvent.click(
    within(trigger).getByRole("switch", { name: "Turn on Webhook" }),
  );

  expect((await within(trigger).findByRole("alert")).textContent).toContain(
    "Only this Bot's owner",
  );
  expect(
    within(trigger)
      .getByRole("switch", { name: "Turn on Webhook" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

test("a row opens to its details and its run history, skipped runs and their reason included", async () => {
  const view = draw();
  await view.findByText("Monday pipeline review");
  const row = view
    .getAllByText("Webhook")
    .map(rowOf)
    .find((each) => each.dataset.itemKind === "trigger") as HTMLElement;

  const open = within(row).getByRole("button", {
    name: "Show details for Webhook",
  });
  expect(open.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(open);
  expect(open.getAttribute("aria-expanded")).toBe("true");

  const details = within(row);
  expect(details.getByText("When")).toBeTruthy();
  expect(details.getByText("Its webhook is called")).toBeTruthy();
  expect(details.getByText("Part of")).toBeTruthy();
  expect(details.getByText("Set up by")).toBeTruthy();

  const history = await details.findByRole("region", {
    name: "Run history of Webhook",
  });
  const runs = within(history).getAllByRole("listitem");
  expect(runs.map((run) => run.dataset.runStatus)).toEqual([
    "skipped",
    "succeeded",
  ]);
  expect(within(runs[0] as HTMLElement).getByText("Skipped")).toBeTruthy();
  expect(
    within(runs[0] as HTMLElement).getByText("The condition was no."),
  ).toBeTruthy();
  expect(requests).toContain(
    `GET /api/v2/organizations/default/bots/${BOT}/routines-and-triggers/trigger/1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a/runs?limit=20`,
  );
});

test("where Bot Admin was switched off, the list says the server's sentence, and whether it's offered is read again", async () => {
  server.use(
    http.get(
      "*/api/v2/organizations/:organizationId/bots/:botId/routines-and-triggers",
      () => problem("BOT_ADMIN_OFF", "Bot Admin isn't available to you."),
    ),
  );
  const view = draw();
  expect((await view.findByRole("alert")).textContent).toBe(
    "Bot Admin isn't available to you.",
  );
  expect(view.queryByRole("switch")).toBeNull();
  // Read once as the page drew, and again on the refusal, so the Bot page stops drawing Bot Admin.
  await waitFor(() => expect(deploymentReads()).toBeGreaterThanOrEqual(2));
});

test("a refusal that isn't Bot Admin being off doesn't ask again whether it's offered", async () => {
  server.use(
    http.get(
      "*/api/v2/organizations/:organizationId/bots/:botId/routines-and-triggers",
      () =>
        problem(
          "PERMISSION_DENIED",
          "Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
        ),
    ),
  );
  const view = draw();
  await view.findByRole("alert");
  await settleReactWork();
  expect(deploymentReads()).toBe(1);
});
