import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotApprovalNotice } from "@/components/approvals/bot-approval-notice";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { useShowInChat } from "@/lib/channels/show-in-chat";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { offerCard } from "@/lib/requests/live-cards";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY CONTROL THE DECISION DOCK DRAWS DOES SOMETHING, FOR EVERY KIND OF REQUEST.
 *
 * Found on staging: a card a Bot drew, and a connected Bot's own interrupt, showed in the dock as
 * "Waiting for your answer" with one button, "Answer in the conversation", and pressing it did
 * nothing at all. So this draws the dock for each kind of request the server lists (a question and an
 * approval answered here, a run at its limit, a card a Bot drew in this conversation and in another,
 * a paused run's interrupt here and elsewhere, one saved for Later, one the person can't answer here)
 * and presses every button it shows, each in a fresh dock. A press must do something a person would
 * see or the server would get: an answer or a Later sent, a drawn card answered its own way, the
 * conversation taken to the card, another conversation opened, a reply begun, or the dock itself
 * changed. One that does none of these fails, whatever it is called.
 *
 * Everything below `fetch` is real: the dock, its cards, the hooks, the generated client, the query
 * cache, the router and the show-in-chat channel the transcript answers.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-here";
const ELSEWHERE = "conv-elsewhere";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

type Served = Record<string, unknown> & { id: string };

let served: Served[] = [];
/** Every write the server was sent: an answer, a Later, a bring back. */
let writes: { method: string; path: string; body: unknown }[] = [];
/** Every place the transcript was asked to show that names something in it. */
let shown: unknown[] = [];
/** Every answer a drawn card was sent from the dock. */
let cardAnswers: unknown[] = [];
/** Every reply sent as the conversation's next message. */
let said: string[] = [];
/** Every resume the Bot's own approval card sent, as the next run carries it. */
let resumed: unknown[] = [];

/** A stock AG-UI agent stopped on its own approval: what BotApprovalNotice reads. */
const heldAgent = {
  pendingInterrupts: [
    {
      id: "int-weekly",
      reason: "tool_approval",
      message: "May I send the weekly summary to team@example.com?",
      toolCallId: "call-weekly",
      responseSchema: {
        type: "object",
        properties: { approved: { type: "boolean" } },
        required: ["approved"],
      },
    },
  ],
  messages: [
    {
      id: "m-weekly",
      role: "assistant" as const,
      toolCalls: [
        {
          id: "call-weekly",
          type: "function" as const,
          function: {
            name: "send_weekly_summary",
            arguments: JSON.stringify({ to: "team@example.com" }),
          },
        },
      ],
    },
  ],
  isRunning: false,
  subscribe: () => ({ unsubscribe: () => undefined }),
};
/** Long past: a wait whose time to be answered is over, whatever today is. */
const LONG_AGO = "2026-01-01T00:00:00.000Z";
/** The same approval, past its time: the Bot no longer takes Allow, only Continue without it. */
const lateAgent = {
  ...heldAgent,
  pendingInterrupts: heldAgent.pendingInterrupts.map((one) => ({
    ...one,
    expiresAt: LONG_AGO,
  })),
};
/** A Bot's own wait that asks no yes or no (a graph's `interrupt()`): only let go of here. */
const pickAgent = {
  ...heldAgent,
  pendingInterrupts: [
    {
      id: "int-pick",
      reason: "input_required",
      message: "Which region should the report cover?",
      responseSchema: {
        type: "object",
        properties: { region: { type: "string" } },
        required: ["region"],
      },
    },
  ],
  messages: [],
};
/** The agent the conversation holds for each kind, when its own card is drawn on screen. */
const HELD: Record<string, typeof heldAgent | typeof pickAgent> = {
  "a connected Bot's own approval, drawn on screen": heldAgent,
  "a connected Bot's own approval past its time, drawn on screen": lateAgent,
  "a connected Bot's own wait with no yes or no, drawn on screen": pickAgent,
};
/** Whether the next run the Bot's own card starts fails on the way, as a dropped connection does. */
let runFails = false;
let originalFetch: typeof fetch;

let raised = 0;
function request(over: Partial<Served> & { id: string }): Served {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const card = (id: string, conversationId: string) =>
  request({
    id,
    conversationId,
    answeredIn: "conversation",
    canAnswer: false,
    subject: "Refund the customer?",
    message: "The customer was charged twice.",
    options: ["Refund", "Decline"],
    toolCallId: `call-${id}`,
    source: { kind: "card", id: `thread:call-${id}` },
  });

const interrupt = (id: string, conversationId: string) =>
  request({
    id,
    conversationId,
    answeredIn: "conversation",
    canAnswer: false,
    subject: "Go ahead with the migration?",
    interruptId: `interrupt-${id}`,
    source: { kind: "interrupt", id: `thread:run:interrupt-${id}` },
  });

/**
 * A stock AG-UI agent's own approval, as the server lists it: an interrupt that asks yes or no
 * (`{ approved: boolean }`) about the tool call it names, drawn in the conversation by
 * BotApprovalNotice, which offers the dock its Allow and Don't allow.
 */
const APPROVED_SCHEMA = {
  type: "object",
  properties: { approved: { type: "boolean" } },
  required: ["approved"],
};
const approvalInterrupt = () =>
  request({
    id: "ia",
    kind: "approval",
    answeredIn: "conversation",
    canAnswer: false,
    subject: "May I send the weekly summary to team@example.com?",
    interruptId: "int-weekly",
    toolCallId: "call-weekly",
    responseSchema: APPROVED_SCHEMA,
    source: { kind: "interrupt", id: "thread:run:int-weekly" },
  });

/** A run paused at its limit, with the run the Tasks list gives (`pausedRun`). */
const limitWithRun = () =>
  request({
    id: "rr",
    kind: "run_limit",
    subject: "Keep reading the invoices?",
    message: "Read 40 of 120 invoices.",
    allowedChoices: ["keep_going", "stop"],
    source: { kind: "paused_run", id: "interrupt-rr" },
    pausedRun: {
      id: "0123456789abcdef0123456789abcdef",
      reason: "step_limit",
      verdict: "progressing",
      steps: 25,
      host: { kind: "conversation", title: null },
      summary: "Read 40 of the 120 invoices and matched 38 of them.",
    },
  });

/** Each kind of request the server lists, as the dock is given it. */
const KINDS: Record<string, () => Served[]> = {
  "a question answered here": () => [
    request({ id: "q", options: ["Yes", "No"] }),
  ],
  "an approval answered here": () => [
    request({
      id: "a",
      kind: "approval",
      subject: "Send the invite to Sam",
      message: "Sending something to other people asks you first.",
      allowedDecisions: ["allow_once", "allow_conversation", "deny"],
      source: { kind: "approval", id: "a" },
    }),
  ],
  "a run at its limit": () => [
    request({
      id: "r",
      kind: "run_limit",
      subject: "Keep reading the invoices?",
      allowedChoices: ["keep_going", "stop"],
      source: { kind: "paused_run", id: "interrupt-r" },
    }),
  ],
  // As the server lists it today: with its run, answered on the Keep going? card.
  "a run at its limit, with its run": () => [limitWithRun()],
  "a card drawn in this conversation, on screen": () => [card("c", HERE)],
  "a card drawn in this conversation, not drawn yet": () => [
    card("c-unseen", HERE),
  ],
  "a card drawn in another conversation": () => [card("c-far", ELSEWHERE)],
  "a connected Bot's interrupt here": () => [interrupt("i", HERE)],
  "a connected Bot's interrupt in another conversation": () => [
    interrupt("i-far", ELSEWHERE),
  ],
  "a connected Bot's own approval, drawn on screen": () => [
    approvalInterrupt(),
  ],
  "a connected Bot's own approval past its time, drawn on screen": () => [
    { ...approvalInterrupt(), expiresAt: LONG_AGO },
  ],
  "a connected Bot's own wait with no yes or no, drawn on screen": () => [
    request({
      id: "ip",
      answeredIn: "conversation",
      canAnswer: false,
      subject: "Which region should the report cover?",
      interruptId: "int-pick",
      source: { kind: "interrupt", id: "thread:run:int-pick" },
    }),
  ],
  "one saved for Later": () => [
    request({ id: "l", later: { at: "2026-12-31T11:00:00.000Z" } }),
  ],
  "one whose work is stopping": () => [
    request({
      id: "n",
      canAnswer: false,
      subject: "Which quarter?",
      job: {
        taskId: "t",
        runId: null,
        title: "Quarterly report",
        state: "stopping",
        canStop: true,
      },
    }),
  ],
  "two at once": () => [
    request({ id: "two-a", subject: "First?" }),
    request({ id: "two-b", subject: "Second?" }),
  ],
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS && method === "GET")
        return NativeResponse.json({
          requests: served,
          counts: {
            open: served.filter((one) => !one.later).length,
            later: served.filter((one) => one.later).length,
          },
          nextCursor: null,
        });
      const one = /\/requests\/([^/]+)/.exec(url.pathname);
      const found = served.find((each) => each.id === one?.[1]);
      if (url.pathname.startsWith(REQUESTS) && found) {
        if (method !== "GET")
          writes.push({
            method,
            path: url.pathname,
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
        return NativeResponse.json(found);
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  writes = [];
  shown = [];
  cardAnswers = [];
  said = [];
  resumed = [];
  runFails = false;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** A conversation's screen, as far as the dock goes: the dock, the reply it begins, the transcript. */
function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const path = useRouterState({ select: (state) => state.location.pathname });
  // The transcript's half of show-in-chat: only a place that names something in it counts.
  useShowInChat(channelId, (place) => {
    if (place.toolCallId || place.approvalId || place.messageId)
      shown.push(place);
  });
  const dock = useRequestDock({
    conversationId: channelId,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async (_request, text) => {
      said.push(text);
    },
  });
  return (
    <div>
      <p data-testid="where">{path}</p>
      {/*
       * The conversation's card for the Bot's own wait, as the conversation mounts it under the dock:
       * drawn by the dock, with the card's answers (`docked`).
       */}
      {held ? (
        <BotApprovalNotice
          agent={held}
          botName="Ledger"
          docked={dock.on}
          ready
          run={async (input) => {
            if (runFails) throw new Error("Couldn't reach Ledger. Try again.");
            resumed.push(input.resume);
          }}
        />
      ) : null}
      {dock.dock}
      {dock.reply ? (
        <p data-testid="reply">
          {dock.reply.label} · {dock.reply.placeholder}
        </p>
      ) : null}
    </div>
  );
}

/** The agent the conversation holds, stopped on its own wait, for the kind drawn. */
let held: (typeof HELD)[string] | null = null;

function draw(kind: string) {
  served = KINDS[kind]?.() ?? [];
  held = HELD[kind] ?? null;
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  const root = createRootRoute({ component: Outlet });
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: Conversation,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The card drawn on screen for `c`, answered its own way: what the DecisionCard offers the dock. */
function drawnCard() {
  return offerCard("call-c", {
    options: [
      { value: "refund", label: "Refund" },
      { value: "decline", label: "Decline" },
    ],
    takesWords: true,
    submit: (answer) => {
      cardAnswers.push(answer);
    },
  });
}

async function drawn(kind: string) {
  const view = draw(kind);
  const dock = await view.findByRole("region", { name: "Pending requests" });
  // Open at its request, or folded to one line when all it holds was saved for Later.
  await within(dock).findAllByRole("button");
  return { view, dock };
}

/** Everything a press can change, read before and after it. */
function state() {
  return JSON.stringify({
    page: document.body.innerHTML,
    writes,
    shown,
    cardAnswers,
    said,
    resumed,
  });
}

for (const kind of Object.keys(KINDS)) {
  test(`every control the dock draws for ${kind} does something`, async () => {
    const forget = kind.includes("on screen") ? drawnCard() : () => undefined;
    try {
      const first = await drawn(kind);
      const names = within(first.dock)
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        );
      expect(names.length).toBeGreaterThan(0);
      cleanup();
      queryClient.clear();

      for (let index = 0; index < names.length; index += 1) {
        const { dock } = await drawn(kind);
        const button = within(dock).getAllByRole("button")[index];
        if (!button || (button as HTMLButtonElement).disabled) continue;
        const before = state();
        await userEvent.setup({ document }).click(button);
        await act(() => settleReactWork());
        expect({
          kind,
          control: names[index],
          changed: state() !== before,
        }).toEqual({
          kind,
          control: names[index],
          changed: true,
        });
        cleanup();
        queryClient.clear();
        writes = [];
        shown = [];
        cardAnswers = [];
      }
    } finally {
      forget();
    }
  });
}

test("a card drawn on screen is answered from the dock its own way, with the words it offers", async () => {
  const forget = drawnCard();
  try {
    const { view, dock } = await drawn(
      "a card drawn in this conversation, on screen",
    );
    // What it asks, in the Bot's own words, never only that something waits.
    within(dock).getByRole("heading", { name: "Refund the customer?" });
    within(dock).getByText("The customer was charged twice.");
    await userEvent
      .setup({ document })
      .click(within(dock).getByRole("button", { name: "Refund" }));
    expect(cardAnswers).toEqual([{ value: "refund" }]);
    // Nothing goes to the server by id: the card's answer is the conversation's.
    expect(writes).toEqual([]);
    expect(view.queryByTestId("reply")).toBeNull();
  } finally {
    forget();
  }
});

test("a card not drawn on screen takes the person to it, in this conversation or in its own", async () => {
  const here = await drawn("a card drawn in this conversation, not drawn yet");
  await userEvent
    .setup({ document })
    .click(
      within(here.dock).getByRole("button", { name: "Show in conversation" }),
    );
  expect(shown).toEqual([{ messageId: null, toolCallId: "call-c-unseen" }]);
  cleanup();
  queryClient.clear();

  const far = await drawn("a card drawn in another conversation");
  await userEvent
    .setup({ document })
    .click(within(far.dock).getByRole("button", { name: "Open conversation" }));
  expect(await far.view.findByText(`/channel/${ELSEWHERE}`)).toBeTruthy();
});

test("a connected Bot's interrupt here is answered by a reply, sent as the conversation's next message", async () => {
  const { view, dock } = await drawn("a connected Bot's interrupt here");
  within(dock).getByRole("heading", { name: "Go ahead with the migration?" });
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Write a reply" }));
  expect((await view.findByTestId("reply")).textContent).toBe(
    "Reply to Go ahead with the migration? · Write your answer",
  );
});

/*
 * A connected Bot's own approval (a stock AG-UI agent's interrupt asking `{ approved: boolean }`) is
 * answered from the dock as its card in the chat answers it: Allow and Don't allow, sent as the next
 * run's `resume`. Found on staging 1 Jan 2027: the chat drew Allow and Don't allow, and the dock had
 * nothing to answer it with.
 */
test("a connected Bot's own approval is answered from the dock with Allow, sent as the next run's resume", async () => {
  const { dock } = await drawn(
    "a connected Bot's own approval, drawn on screen",
  );
  within(dock).getByRole("heading", {
    name: "May I send the weekly summary to team@example.com?",
  });
  within(dock).getByRole("button", { name: "Don't allow" });
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Allow" }));
  await act(() => settleReactWork());
  expect(resumed).toEqual([
    [
      {
        interruptId: "int-weekly",
        status: "resolved",
        payload: { approved: true },
      },
    ],
  ]);
  // Nothing goes to the server by id: the answer is the conversation's next run.
  expect(writes).toEqual([]);
});

/*
 * THE DOCK CARRIES EVERYTHING THE CARD DID, and the card stands down. Found in the new design: the
 * Bot's own wait was drawn twice, the old card beside the dock, and the dock lacked the card's call,
 * its failure and its Continue without it, so a wait past its time, or one asking no yes or no, was
 * in the dock with only "Write a reply", a message the agent refuses while the wait stands.
 */
test("a connected Bot's own approval shows its call in the dock, and its old card draws nothing", async () => {
  const { view, dock } = await drawn(
    "a connected Bot's own approval, drawn on screen",
  );
  // The call it is about and what it would be given, as the card named them.
  expect(within(dock).getByText(/^Use/).textContent).toBe(
    "Use send weekly summary",
  );
  within(dock).getByText("team@example.com");
  // One wait, drawn once: no second card beside the dock.
  expect(view.container.querySelector("[data-bot-approval]")).toBeNull();
  expect(view.queryAllByRole("button", { name: "Allow" })).toHaveLength(1);
});

test("a connected Bot's own approval past its time is let go of from the dock, as the next run's resume", async () => {
  const { dock } = await drawn(
    "a connected Bot's own approval past its time, drawn on screen",
  );
  within(dock).getByText(
    "Ledger waited too long for this answer and no longer takes it",
  );
  expect(within(dock).queryByRole("button", { name: "Allow" })).toBeNull();
  expect(
    within(dock).queryByRole("button", { name: "Write a reply" }),
  ).toBeNull();
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Continue without it" }));
  await act(() => settleReactWork());
  expect(resumed).toEqual([
    [{ interruptId: "int-weekly", status: "cancelled" }],
  ]);
});

test("a connected Bot's own wait with no yes or no is let go of from the dock, as the next run's resume", async () => {
  const { dock } = await drawn(
    "a connected Bot's own wait with no yes or no, drawn on screen",
  );
  within(dock).getByRole("heading", {
    name: "Which region should the report cover?",
  });
  within(dock).getByText("Ledger is waiting for an answer this app can't give");
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Continue without it" }));
  await act(() => settleReactWork());
  expect(resumed).toEqual([[{ interruptId: "int-pick", status: "cancelled" }]]);
});

test("an answer to a connected Bot's own wait that fails on the way is said in the dock, with the answers back", async () => {
  runFails = true;
  const { dock } = await drawn(
    "a connected Bot's own approval, drawn on screen",
  );
  await userEvent
    .setup({ document })
    .click(within(dock).getByRole("button", { name: "Allow" }));
  await act(() => settleReactWork());
  expect((await within(dock).findByRole("alert")).textContent).toContain(
    "Couldn't reach Ledger. Try again.",
  );
  // Answered again once the run goes.
  runFails = false;
  const allow = within(dock).getByRole("button", { name: "Allow" });
  expect((allow as HTMLButtonElement).disabled).toBe(false);
  await userEvent.setup({ document }).click(allow);
  await act(() => settleReactWork());
  expect(resumed).toEqual([
    [
      {
        interruptId: "int-weekly",
        status: "resolved",
        payload: { approved: true },
      },
    ],
  ]);
});

/*
 * A run paused at its limit is answered in the dock on the same Keep going? card its conversation and
 * the Tasks list draw: how far it got, the answers as a radio group saying what each does, and one
 * button named for the one picked. Its heading takes the dock's focus, as any request's title does.
 */
test("a run at its limit is answered on the Keep going? card, and the one picked is sent", async () => {
  const { dock } = await drawn("a run at its limit, with its run");
  const heading = within(dock).getByRole("heading", { name: "Keep going?" });
  expect(heading.id).toBe("request-title-rr");
  expect(within(dock).getByText("25 steps")).toBeTruthy();
  expect(
    within(dock).getByText(
      "Read 40 of the 120 invoices and matched 38 of them.",
    ),
  ).toBeTruthy();
  const answers = within(dock).getAllByRole("radio");
  expect(answers.map((one) => (one as HTMLInputElement).value)).toEqual([
    "keep_going",
    "stop",
  ]);
  // No plain two-button row beside it.
  expect(
    within(dock).queryByRole("button", { name: "Keep going" }),
  ).not.toBeNull();
  expect(within(dock).queryByRole("button", { name: "Stop" })).toBeNull();

  const user = userEvent.setup({ document });
  await user.click(within(dock).getByRole("radio", { name: /Stop here/ }));
  const send = within(dock).getByRole("button", { name: "Stop here" });
  await user.click(send);
  await act(() => settleReactWork());
  expect(writes).toEqual([
    {
      method: "POST",
      path: `${REQUESTS}/rr/answer`,
      body: expect.objectContaining({ choice: "stop" }),
    },
  ]);
});

test("one saved for Later comes back with Bring back, and the server is told", async () => {
  const { dock } = await drawn("one saved for Later");
  const user = userEvent.setup({ document });
  await user.click(within(dock).getByRole("button", { expanded: false }));
  await user.click(
    await within(dock).findByRole("button", { name: /Bring back/ }),
  );
  await act(() => settleReactWork());
  expect(writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `DELETE ${REQUESTS}/l/later`,
  ]);
});
