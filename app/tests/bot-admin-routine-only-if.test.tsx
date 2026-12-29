import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { NO_BREAK } from "@openbot/shared/time-text";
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
import { RoutineTestResult } from "@/components/bot-admin/routine-test-result";
import { BotRoutinesAndTriggers } from "@/components/bot-admin/routines-and-triggers";
import {
  getGetBotRoutineMockHandler,
  getGetBotRoutineResponseMock,
  getGetBotRoutineTestResponseMock,
  getUpdateBotRoutineMockHandler,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import { getCreateBotRoutineTriggerResponseMock } from "@/lib/api/generated/bot-routine-events/bot-routine-events.msw";
import {
  getListBotRoutineOrTriggerRunsMockHandler,
  getListBotRoutinesAndTriggersMockHandler,
  getListBotRoutinesAndTriggersResponseMock,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import type {
  BotRoutineDetail,
  BotRoutineOnlyIf,
  BotRoutineOrTrigger,
} from "@/lib/api/generated/model";
import { previewWords } from "@/lib/bot-routines/test-words";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's Only if on a routine an app event starts, on Routines & triggers, talking to the API
 * as the spec serves it: it reads "Every event" until set; Change sets a rule (field, comparison,
 * value) or lets the Bot decide from words, and Remove condition clears it, each saved at once with
 * `updateBotRoutine`; the saved condition shows in words with how it's checked; the server's refusal
 * shows in its own words; a routine on a schedule has no Only if; a run its condition skipped says
 * why on the status line; and a test its condition stopped gives the answer and posts no preview.
 */

process.env.TZ = "America/Los_Angeles";

const BOT = "sales-desk";
const ORG = "/api/v2/organizations/default";
const MADE = getCreateBotRoutineTriggerResponseMock()
  .routine as BotRoutineDetail;
const MADE_ID = MADE.item.id;
const SCHEDULED = getGetBotRoutineResponseMock().routine as BotRoutineDetail;

const RULE: BotRoutineOnlyIf = {
  words: 'Subject contains "redline"',
  checkedBy: "rule",
  checkedByWords: "Checked by a rule. Exact, and costs nothing.",
  rules: [{ field: "subject", operator: "contains", value: "redline" }],
};

let saved: BotRoutineOnlyIf | null = null;
let listed: BotRoutineOrTrigger[] = [];
const patches: unknown[] = [];
const requests: string[] = [];

/** The event routine as the server keeps it: its condition is whatever was saved last. */
const detail = (): BotRoutineDetail => ({
  ...MADE,
  item: { ...MADE.item, onlyIf: saved?.words ?? null },
  onlyIf: saved,
});

const server = setupServer(
  getListBotRoutinesAndTriggersMockHandler(() => {
    const page = getListBotRoutinesAndTriggersResponseMock();
    return { ...page, items: [...listed, ...page.items] };
  }),
  getListBotRoutineOrTriggerRunsMockHandler({ runs: [], nextCursor: null }),
  getGetBotRoutineMockHandler(({ params }) =>
    params.routineId === MADE_ID
      ? { routine: detail() }
      : getGetBotRoutineResponseMock(),
  ),
  getUpdateBotRoutineMockHandler(async ({ request }) => {
    const body = (await request.json()) as {
      onlyIf?: { checkedBy: string; words?: string } | null;
    };
    patches.push(body);
    if (body.onlyIf === null) saved = null;
    else if (body.onlyIf?.checkedBy === "bot")
      saved = {
        words: body.onlyIf.words ?? "",
        checkedBy: "bot",
        checkedByWords:
          "The Bot decides. One quick yes or no on the event alone, before the run.",
        rules: [],
      };
    else if (body.onlyIf) saved = RULE;
    return { routine: detail() };
  }),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ ...deploymentBody(), botAdmin: true }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  requests.push(`${request.method} ${new URL(request.url).pathname}`);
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
  saved = null;
  listed = [];
  patches.length = 0;
  requests.length = 0;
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

/** Types as a person does: clears the field, then types the words. */
async function typeInto(field: HTMLElement, words: string) {
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, words);
}

/** Opens a routine's row; resolves to the row once its detail is read. */
async function opened(view: ReturnType<typeof draw>, name: string) {
  const row = rowOf(await view.findByText(name));
  fireEvent.click(
    within(row).getByRole("button", { name: `Show details for ${name}` }),
  );
  await waitFor(() =>
    expect(row.querySelector("[data-posts-in]")).not.toBeNull(),
  );
  return row;
}

/** Opens Only if's Change; resolves to its form. */
async function changeOnlyIf(row: HTMLElement) {
  fireEvent.click(
    within(row).getByRole("button", {
      name: `Change when ${MADE.item.name} runs`,
    }),
  );
  return (await waitFor(() => {
    const form = document.querySelector("[data-only-if-form]");
    if (!form) throw new Error("no form yet");
    return form;
  })) as HTMLElement;
}

test("a rule set from Change is saved at once, and Only if then says it in words with how it's checked", async () => {
  listed = [MADE.item];
  const view = draw();
  const row = await opened(view, MADE.item.name);
  // None set: every event runs it.
  const onlyIf = row.querySelector("[data-only-if]") as HTMLElement;
  expect(onlyIf.querySelector("[data-checked-by]")).toBeNull();

  const form = await changeOnlyIf(row);
  // A rule is the default way to check it, so Save waits for a whole rule.
  const ways = within(form).getByRole("radiogroup", {
    name: "How it's checked",
  });
  expect(
    within(ways).getAllByRole("radio")[0]?.getAttribute("aria-checked"),
  ).toBe("true");
  const save = within(form).getByRole("button", { name: "Save" });
  expect(save.hasAttribute("disabled")).toBe(true);
  await typeInto(
    within(form).getByRole("textbox", { name: "Field of rule 1" }),
    "subject",
  );
  await typeInto(
    within(form).getByRole("textbox", { name: "Value of rule 1" }),
    "redline",
  );
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.submit(form);

  await waitFor(() =>
    expect(row.querySelector("[data-checked-by=rule]")).not.toBeNull(),
  );
  expect(patches).toEqual([
    {
      onlyIf: {
        checkedBy: "rule",
        rules: [{ field: "subject", operator: "contains", value: "redline" }],
      },
    },
  ]);
  expect(requests).toContain(`PATCH ${ORG}/bots/${BOT}/routines/${MADE_ID}`);
  expect(row.querySelector("[data-only-if]")?.textContent).toContain(
    RULE.words,
  );
  expect(document.querySelector("[data-only-if-form]")).toBeNull();
});

test("See the code behind it shows the condition exactly as it is stored, read-only, and none is shown with no condition", async () => {
  listed = [MADE.item];
  saved = RULE;
  const view = draw();
  const row = await opened(view, MADE.item.name);
  const code = await waitFor(() => {
    const found = row.querySelector<HTMLElement>("[data-only-if-code]");
    if (!found) throw new Error("no code disclosure yet");
    return found;
  });
  const disclosure = within(code).getByRole("button", {
    name: "See the code behind it",
  });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(disclosure);
  await waitFor(() =>
    expect(disclosure.getAttribute("aria-expanded")).toBe("true"),
  );
  const stored = await within(code).findByLabelText(
    "The condition as it is stored",
  );
  // Field for field what the server keeps and checks; the screen's own words for how it's checked are not stored.
  expect(JSON.parse(stored.textContent ?? "")).toEqual({
    words: RULE.words,
    checkedBy: "rule",
    rules: [{ field: "subject", operator: "contains", value: "redline" }],
  });
  // Read-only: nothing in it can be typed into.
  expect(within(code).queryByRole("textbox")).toBeNull();
  cleanup();
  queryClient.clear();

  saved = null;
  const none = draw();
  const plain = await opened(none, MADE.item.name);
  expect(plain.querySelector("[data-only-if-code]")).toBeNull();
});

test("Let the Bot decide saves the words alone, and Remove condition clears it", async () => {
  listed = [MADE.item];
  saved = RULE;
  const view = draw();
  const row = await opened(view, MADE.item.name);
  await waitFor(() =>
    expect(row.querySelector("[data-checked-by=rule]")).not.toBeNull(),
  );

  let form = await changeOnlyIf(row);
  // The saved rule opens filled in.
  expect(
    (
      within(form).getByRole("textbox", {
        name: "Field of rule 1",
      }) as HTMLInputElement
    ).value,
  ).toBe("subject");
  const ways = within(form).getAllByRole("radio");
  fireEvent.click(ways[1] as HTMLElement);
  const words = await within(form).findByRole("textbox", { name: "Condition" });
  await typeInto(words, "  The email is about a contract  ");
  fireEvent.submit(form);
  await waitFor(() =>
    expect(row.querySelector("[data-checked-by=bot]")).not.toBeNull(),
  );

  form = await changeOnlyIf(row);
  fireEvent.click(form.querySelector("[data-only-if-remove]") as HTMLElement);
  await waitFor(() =>
    expect(row.querySelector("[data-checked-by]")).toBeNull(),
  );
  expect(patches).toEqual([
    { onlyIf: { checkedBy: "bot", words: "The email is about a contract" } },
    { onlyIf: null },
  ]);
});

test("the server's refusal shows in its words, and nothing changes", async () => {
  const said = "Only an admin of this Bot can change its routines.";
  listed = [MADE.item];
  server.use(
    http.patch(
      "*/api/v2/organizations/:organizationId/bots/:botId/routines/:routineId",
      () =>
        HttpResponse.json(
          {
            type: "https://open.bot/errors/forbidden",
            title: "Forbidden.",
            status: 403,
            detail: said,
            code: "NOT_ALLOWED",
            category: "permission",
            retryable: false,
          },
          {
            status: 403,
            headers: { "Content-Type": "application/problem+json" },
          },
        ),
    ),
  );
  const view = draw();
  const row = await opened(view, MADE.item.name);
  const form = await changeOnlyIf(row);
  await typeInto(
    within(form).getByRole("textbox", { name: "Field of rule 1" }),
    "subject",
  );
  await typeInto(
    within(form).getByRole("textbox", { name: "Value of rule 1" }),
    "redline",
  );
  fireEvent.submit(form);
  const alert = await within(form).findByRole("alert");
  expect(alert.textContent).toBe(said);
  expect(row.querySelector("[data-checked-by]")).toBeNull();
});

test("a routine on a schedule has no Only if to change", async () => {
  listed = [SCHEDULED.item];
  const view = draw();
  const row = await opened(view, SCHEDULED.item.name);
  expect(row.querySelector("[data-only-if]")).toBeNull();
  expect(row.querySelector("[data-only-if-change]")).toBeNull();
});

test("a run its condition skipped says why on the status line", async () => {
  listed = [
    {
      ...MADE.item,
      state: "on",
      draft: false,
      onlyIf: RULE.words,
      lastRun: {
        at: "2026-12-11T17:00:00.000Z",
        status: "skipped",
        why: 'The condition was no: the subject doesn\'t contain "redline".',
      },
    },
  ];
  const view = draw();
  const row = rowOf(await view.findByText(MADE.item.name));
  const line = row.querySelector("[data-status-line]")?.textContent ?? "";
  // The prototype's words: "Skipped Dec 11, the condition was no", with the rule it failed.
  // The day never breaks inside (@openbot/shared/time-text).
  expect(line).toStartWith(`Skipped Dec${NO_BREAK}11, the condition was no`);
  expect(line).toContain("redline");
});

test("a test its condition stopped gives the answer and posts no preview", async () => {
  const ended = getGetBotRoutineTestResponseMock().test;
  const stopped = {
    ...ended,
    status: "skipped",
    finishedAt: new Date().toISOString(),
    // Drawn on its own, outside the app's router: no link to a test conversation.
    conversationId: null,
    gate: {
      condition: RULE.words,
      answer: "no",
      words:
        'Only if: no, so a real run would stop here. The subject doesn\'t contain "redline".',
    },
  };
  const view = render(<RoutineTestResult test={stopped} />);
  const panel = view.container.querySelector(
    "[data-test-status=skipped]",
  ) as HTMLElement;
  expect(panel.querySelector("[data-gate=no]")?.textContent).toBe(
    stopped.gate.words,
  );
  expect(panel.textContent).not.toContain(previewWords(stopped));

  // One that ran posts its preview, with the condition's yes.
  view.rerender(
    <RoutineTestResult
      test={{
        ...stopped,
        status: "succeeded",
        gate: { ...stopped.gate, answer: "yes" },
      }}
    />,
  );
  const ran = view.container.querySelector(
    "[data-test-status=succeeded]",
  ) as HTMLElement;
  expect(ran.querySelector("[data-gate=yes]")).not.toBeNull();
  expect(ran.textContent).toContain(previewWords(stopped));
});
