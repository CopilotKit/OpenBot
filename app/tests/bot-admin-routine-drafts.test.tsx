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
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { BotRoutinesAndTriggers } from "@/components/bot-admin/routines-and-triggers";
import {
  getDraftBotRoutineMockHandler,
  getDraftBotRoutineResponseMock,
  getGetBotRoutineMockHandler,
  getGetBotRoutineTestMockHandler,
  getGetBotRoutineTestResponseMock,
  getTestBotRoutineMockHandler,
  getTestBotRoutineResponseMock,
  getUpdateBotRoutineMockHandler,
  getUpdateBotRoutineResponseMock,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getListBotRoutineOrTriggerRunsMockHandler,
  getListBotRoutinesAndTriggersMockHandler,
  getListBotRoutinesAndTriggersResponseMock,
  getResumeBotRoutineOrTriggerMockHandler,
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
 * Bot Admin's routine drafts on Routines & triggers, talking to the API as the spec serves it (the
 * MSW handlers Orval generates beside the client, with the spec's own examples): describe one and the
 * Bot drafts it paused, open, with its draft note; Test warns before it runs and sends the choice of
 * real or simulated writes; the test is followed to its result; Change on Posts in sends where each
 * run posts; switching it on clears the note; and none of it shows where Bot Admin is off.
 */

process.env.TZ = "America/Los_Angeles";

const BOT = "sales-desk";
const ROUTINES = `/api/v2/organizations/default/bots/${BOT}/routines`;
const DRAFTED = getDraftBotRoutineResponseMock().routine as BotRoutineDetail;
const DRAFT_ID = DRAFTED.item.id;

let botAdmin = true;
let made: BotRoutineOrTrigger[] = [];
const requests: string[] = [];
const bodies: Record<string, unknown[]> = {};

/** Keeps a request's body under the write it was. */
async function keep(write: string, request: Request) {
  const kept = bodies[write] ?? [];
  kept.push(await request.json());
  bodies[write] = kept;
}

/** A server that keeps what it was told: a drafted routine is listed from then on. */
const server = setupServer(
  getListBotRoutinesAndTriggersMockHandler(() => {
    const page = getListBotRoutinesAndTriggersResponseMock();
    return { ...page, items: [...made, ...page.items] };
  }),
  getListBotRoutineOrTriggerRunsMockHandler(),
  getDraftBotRoutineMockHandler(async ({ request }) => {
    await keep("draft", request);
    made = [DRAFTED.item];
    return getDraftBotRoutineResponseMock();
  }),
  getGetBotRoutineMockHandler(),
  getUpdateBotRoutineMockHandler(async ({ request }) => {
    await keep("update", request);
    return getUpdateBotRoutineResponseMock();
  }),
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

/** Types as a person does: clears the field, then types the words, braces and all. */
async function typeInto(field: HTMLElement, words: string) {
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(
    field,
    words.replace(/[{[]/g, (bracket) => bracket + bracket),
  );
}

const composer = (view: ReturnType<typeof draw>) =>
  view.findByRole("textbox", { name: "Describe a routine or trigger" });

/** Describe a routine and press Create; resolves to its row once it is listed. */
async function drafted(view: ReturnType<typeof draw>): Promise<HTMLElement> {
  const box = await composer(view);
  await typeInto(
    box,
    "Every weekday at 9, summarize deals that changed overnight",
  );
  fireEvent.submit(box.closest("form") as HTMLFormElement);
  return rowOf(await view.findByText(DRAFTED.item.name));
}

test("describing a routine drafts it paused, listed first and open, with the note to test it and turn it on", async () => {
  const view = draw();
  const row = await drafted(view);

  expect(row.dataset.itemKind).toBe("routine");
  expect(row.dataset.itemState).toBe("paused");
  expect(row.hasAttribute("data-item-draft")).toBe(true);
  expect(row.querySelector("[data-draft-note]")).not.toBeNull();
  // Open at once, with Test right there and where it posts, from the server's own words.
  expect(
    within(row)
      .getByRole("button", { name: `Hide details for ${DRAFTED.item.name}` })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(within(row).getByRole("button", { name: /^Test$/ })).toBeTruthy();
  expect(within(row).getByText(DRAFTED.destination.words)).toBeTruthy();
  expect(
    within(row).getByRole("button", {
      name: `Change where ${DRAFTED.item.name} posts`,
    }),
  ).toBeTruthy();
  // The draft is first in the list, above everything already there.
  const first = view.container.querySelector("[data-slot=item]");
  expect(first).toBe(row);
  // The words as typed, with the person's own time zone, at the Bot's drafts address.
  expect(requests).toContain(`POST ${ROUTINES}/drafts`);
  expect(bodies.draft).toEqual([
    {
      description: "Every weekday at 9, summarize deals that changed overnight",
      timezone: "America/Los_Angeles",
    },
  ]);
  // The box is cleared for the next one.
  expect(((await composer(view)) as HTMLInputElement).value).toBe("");
});

test("a description that leaves something out, or isn't a routine, makes nothing and says so under the box", async () => {
  for (const reading of [
    {
      outcome: "needsMore",
      routine: null,
      detail: "Say when it runs, such as every weekday at 9.",
    },
    { outcome: "notRoutine", routine: null, detail: null },
  ]) {
    server.use(getDraftBotRoutineMockHandler(reading));
    const view = draw();
    const box = await composer(view);
    await typeInto(box, "Summarize deals");
    fireEvent.submit(box.closest("form") as HTMLFormElement);

    const said = await view.findByRole("alert");
    expect(said.dataset.draftOutcome).toBe(reading.outcome);
    if (reading.detail) expect(said.textContent).toBe(reading.detail);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toBe(said.id);
    // The words stay, to be fixed, and nothing new is listed.
    expect((box as HTMLInputElement).value).toBe("Summarize deals");
    expect(view.container.querySelector("[data-item-draft]")).toBeNull();
    cleanup();
    queryClient.clear();
  }
});

test("Test warns first, then runs with the writes simulated, and the result shows when it ends", async () => {
  const view = draw();
  const row = await drafted(view);

  fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
  const warning = await view.findByRole("dialog");
  expect(warning.hasAttribute("data-routine-test-warning")).toBe(true);
  // Nothing runs before a choice is made.
  expect(requests).not.toContain(`POST ${ROUTINES}/${DRAFT_ID}/tests`);
  const choices = within(warning)
    .getAllByRole("button")
    .map((button) => button.dataset.writes ?? button.textContent);
  expect(choices).toContain("simulated");
  expect(choices).toContain("real");

  fireEvent.click(
    warning.querySelector("[data-writes=simulated]") as HTMLElement,
  );

  // The test as it ends, read again at its own address while it ran.
  const result = await within(row).findByRole("status");
  await waitFor(() =>
    expect(
      row.querySelector("[data-test-status]")?.getAttribute("data-test-status"),
    ).toBe("succeeded"),
  );
  expect(bodies.test).toEqual([{ writes: "simulated" }]);
  const ended = getGetBotRoutineTestResponseMock().test;
  expect(requests).toContain(`GET ${ROUTINES}/${DRAFT_ID}/tests/${ended.id}`);
  const panel = row.querySelector("[data-test-status]") as HTMLElement;
  expect(panel.textContent).toContain(ended.input);
  expect(panel.textContent).toContain(ended.gate.words);
  expect(panel.querySelector("[data-simulated-writes]")?.textContent).toContain(
    "2",
  );
  expect(
    panel.querySelector("[data-test-conversation]")?.getAttribute("href"),
  ).toBe(`/channel/${ended.conversationId}`);
  expect(result).toBeTruthy();
  // The warning closed, and Test now offers to test again.
  expect(view.queryByRole("dialog")).toBeNull();
  expect(within(row).getByRole("button", { name: /Test again/ })).toBeTruthy();
});

test("Run for real sends real writes; Cancel sends nothing", async () => {
  const view = draw();
  const row = await drafted(view);

  fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Cancel",
    }),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(bodies.test).toBeUndefined();

  fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
  fireEvent.click(
    (await view.findByRole("dialog")).querySelector(
      "[data-writes=real]",
    ) as HTMLElement,
  );
  await waitFor(() => expect(bodies.test).toEqual([{ writes: "real" }]));
});

test("a test that waits on you, or fails, says so with the reason", async () => {
  for (const [status, why] of [
    ["waiting", "Waiting for you to approve sending the summary."],
    ["failed", "HubSpot needs reconnecting."],
  ] as const) {
    server.use(
      getGetBotRoutineTestMockHandler({
        test: {
          ...getGetBotRoutineTestResponseMock().test,
          status,
          why,
          finishedAt: null,
        },
      }),
    );
    const view = draw();
    const row = await drafted(view);
    fireEvent.click(within(row).getByRole("button", { name: /^Test$/ }));
    fireEvent.click(
      (await view.findByRole("dialog")).querySelector(
        "[data-writes=simulated]",
      ) as HTMLElement,
    );
    await waitFor(() =>
      expect(
        row
          .querySelector("[data-test-status]")
          ?.getAttribute("data-test-status"),
      ).toBe(status),
    );
    expect(row.querySelector("[data-test-status]")?.textContent).toContain(why);
    cleanup();
    queryClient.clear();
    made = [];
    for (const key of Object.keys(bodies)) delete bodies[key];
  }
});

test("Change on Posts in sends where each run posts: one conversation per event, keyed and titled", async () => {
  const view = draw();
  const row = await drafted(view);

  fireEvent.click(
    within(row).getByRole("button", {
      name: `Change where ${DRAFTED.item.name} posts`,
    }),
  );
  const choices = await view.findByRole("radiogroup", {
    name: "Where each run posts",
  });
  const radios = within(choices).getAllByRole("radio");
  expect(radios).toHaveLength(3);
  // The routine's own choice, a new conversation each run, is the one picked.
  expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual([
    "false",
    "true",
    "false",
  ]);

  fireEvent.click(radios[2] as HTMLElement);
  const key = await view.findByRole("textbox", { name: "Event key" });
  const title = view.getByRole("textbox", { name: "New conversation title" });
  expect((title as HTMLInputElement).value).toBe("{routine} · {date}");
  // Save waits for a key with a field in it.
  const save = view.getByRole("button", { name: "Save" });
  expect(save.hasAttribute("disabled")).toBe(true);
  await typeInto(key, "{deal.id}");
  await typeInto(title, "Deal: {deal.name}");
  fireEvent.click(save);

  await waitFor(() =>
    expect(bodies.update).toEqual([
      {
        destination: {
          mode: "per_event",
          titleTemplate: "Deal: {deal.name}",
          eventKey: "{deal.id}",
        },
      },
    ]),
  );
  expect(requests).toContain(`PATCH ${ROUTINES}/${DRAFT_ID}`);
  await waitFor(() => expect(view.queryByRole("radiogroup")).toBeNull());
});

test("switching a draft on clears its note", async () => {
  const on = { ...DRAFTED.item, state: "on", draft: false };
  server.use(
    getResumeBotRoutineOrTriggerMockHandler(() => {
      made = [on];
      return { item: on };
    }),
  );
  const view = draw();
  const row = await drafted(view);
  expect(row.querySelector("[data-draft-note]")).not.toBeNull();

  fireEvent.click(
    within(row).getByRole("switch", { name: `Turn on ${DRAFTED.item.name}` }),
  );

  await waitFor(() =>
    expect(row.querySelector("[data-draft-note]")).toBeNull(),
  );
  expect(requests).toContain(
    `POST /api/v2/organizations/default/bots/${BOT}/routines-and-triggers/routine/${DRAFT_ID}/resume`,
  );
});

test("where Bot Admin is off, there's no box, no Test and no Change, and nothing is read for them", async () => {
  botAdmin = false;
  made = [DRAFTED.item];
  const view = draw();
  const row = rowOf(await view.findByText(DRAFTED.item.name));
  await waitFor(() =>
    expect(requests.some((line) => line.endsWith("/deployment"))).toBe(true),
  );
  await settleReactWork();

  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("button", { name: /^Test/ })).toBeNull();
  expect(row.querySelector("[data-draft-note]")).toBeNull();
  fireEvent.click(
    within(row).getByRole("button", {
      name: `Show details for ${DRAFTED.item.name}`,
    }),
  );
  await settleReactWork();
  expect(view.queryByRole("button", { name: /^Change where/ })).toBeNull();
  expect(
    requests.filter((line) => line.startsWith(`GET ${ROUTINES}/`)),
  ).toEqual([]);
});
