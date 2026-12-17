import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import {
  APPROVALS_PATH,
  approvalInboxResponse,
  approvalWriteResponse,
  conversationApprovalsPath,
  conversationApprovalsResponse,
  problemResponse,
} from "./approvals-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's own pause (an AG-UI interrupt) that the server holds as an approval is drawn as OpenBot's
 * approval card, with the same rules, in the conversation where the Bot paused.
 *
 * Before, a connected Bot's pause was a small notice that knew only yes or no: a question to fill in
 * could only be let go, nothing was listed under Needs you, and the answer went from this page as the
 * next run's `resume`. Now the server turns each pause into an approval (`Approval.interrupt`) and
 * marks the interrupt the browser receives as its own; the browser draws the approval's card and
 * decides it through the API, and the server carries the conversation on.
 *
 * The real provider, ChannelChat, the real AG-UI agent and the real cards; only HTTP is synthetic,
 * answered as api/openapi.yaml says (approvals-api.ts checks every answer against the contract).
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "pause-channel",
  name: "Quarterly report",
  agentIds: ["finance-agent"],
  threadId: "pause-thread",
  active: true,
  lastMessageAt: "2026-12-17T09:00:00.000Z",
};
const ask = {
  id: "ask",
  role: "user",
  content: "Write the quarterly report",
} satisfies Message;
const called = {
  id: "asked-to-send",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-send",
      type: "function",
      function: {
        name: "send_report",
        arguments: '{"to":"board@example.com"}',
      },
    },
  ],
} satisfies Message;

/** The run the conversation replays: it ended on the Bot's pauses, as the server passes them on. */
let interrupts: Record<string, unknown>[] = [];
let messages: Message[] = [ask];
/** What waits on the person, as the server lists it. */
let requests: Record<string, unknown>[] = [];
/** What the server answers a decision with, when it refuses one. */
let refuse: string | null = null;
const decided: { path: string; body: unknown }[] = [];
let runs: RunAgentInput[] = [];
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register();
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
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.pathname.startsWith(`${APPROVALS_PATH}/`)) {
        decided.push({
          path: url.pathname,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        if (refuse) return problemResponse(400, refuse);
        return (
          approvalWriteResponse(url.pathname, init, { requests }) ??
          new NativeResponse(null, { status: 404 })
        );
      }
      // The inbox lists what waits; the conversation's own list keeps what was decided too.
      const inbox = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: requests.filter((request) => request.status === "pending"),
        questions: [],
      });
      if (inbox) return inbox;
      if (url.pathname === conversationApprovalsPath(channel.threadId))
        return conversationApprovalsResponse(requests);
      if (url.pathname === botGrantsPath("finance-agent"))
        return botGrantsResponse();
      if (url.pathname === botPath("finance-agent"))
        return NativeResponse.json({
          bot: { id: "finance-agent", visibility: "public", canManage: true },
        });
      if (url.pathname === botComponentsPath("finance-agent"))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "finance-agent": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "task" },
          { type: "MESSAGES_SNAPSHOT", messages },
          {
            type: "RUN_FINISHED",
            threadId: channel.threadId,
            runId: "task",
            outcome: { type: "interrupt", interrupts },
          },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        runs.push(body);
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages });
      // Everything else the conversation reads around it is beside the point here.
      return new NativeResponse(null, { status: 204 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function mounting() {
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: "Which quarter?",
            lastMessageAgentId: "finance-agent",
            createdAt: "2026-12-17T08:50:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId="finance-agent" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** The interrupt as the browser receives it once the server holds it: marked as the server's own. */
function held(id: string, reason: string, approvalId: string, extra = {}) {
  return {
    id,
    reason,
    ...extra,
    metadata: {
      [OPENBOT_WAITING_METADATA]: {
        kind: "approval",
        approvalId,
        requestId: approvalId,
      },
    },
  };
}

/** A pause the server holds as an approval, as the API lists it (`Approval.interrupt`). */
function pauseApproval(
  id: string,
  interrupt: Record<string, unknown>,
  action: Record<string, unknown> = {},
) {
  return {
    id,
    status: "pending",
    createdAt: "2026-12-17T09:00:00.000Z",
    action: {
      botId: "finance-agent",
      toolRef: `interrupt/${String(interrupt.reason)}`,
      effect: "write",
      scope: "finance-agent",
      threadId: channel.threadId,
      policy: {
        behaviour: "ask",
        source: "default",
        reason: "The Bot paused to ask you.",
      },
      ...action,
    },
    interrupt,
  };
}

const reportForm = {
  id: "int_report_scope",
  reason: "input_required",
  title: "Which report?",
  message: "Which quarter should I report on?",
  responseSchema: {
    type: "object",
    required: ["quarter"],
    properties: {
      quarter: { type: "string", enum: ["Q1", "Q2", "Q3", "Q4"] },
      includeDrafts: { type: "boolean" },
      pages: { type: "integer", minimum: 1, maximum: 20 },
    },
  },
  fieldLabels: { quarter: "Quarter", includeDrafts: "Include drafts" },
};

function reset() {
  decided.length = 0;
  runs = [];
  refuse = null;
  messages = [ask];
  interrupts = [];
  requests = [];
}

async function cardIn(view: ReturnType<typeof render>) {
  return within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
}

test("a pause that asks for an answer is a form drawn from its schema, checked before it is sent", async () => {
  reset();
  interrupts = [held(reportForm.id, "input_required", "pause-form")];
  requests = [pauseApproval("pause-form", reportForm)];
  const view = mounting();
  const card = await cardIn(view);
  const user = userEvent.setup({ document: view.container.ownerDocument });

  // The Bot's own words label the form, and its fields carry its labels.
  const form = card.getByRole("form", { name: "Which report?" });
  expect(
    within(form).getByRole("radiogroup", { name: /Quarter/ }),
  ).toBeTruthy();
  expect(
    within(form).getByRole("checkbox", { name: "Include drafts" }),
  ).toBeTruthy();
  expect(within(form).getByRole("spinbutton", { name: "Pages" })).toBeTruthy();
  // Send or don't: never Allow for this conversation or Always allow, which no rule can answer.
  expect(
    card.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
  ).toContain("allow_once");
  expect(
    card.queryByRole("radio", { name: /Allow for this conversation/ }),
  ).toBeNull();
  // The server holds this pause: the old notice that answered from this page is not drawn too.
  expect(view.container.querySelector("[data-bot-approval]")).toBeNull();

  // Nothing chosen for a required field: the card says so, and nothing is sent.
  await user.click(card.getByRole("button", { name: "Send answer" }));
  await waitFor(() =>
    expect(
      within(form)
        .getByRole("radio", { name: "Q1" })
        .getAttribute("aria-invalid"),
    ).toBe("true"),
  );
  // A number past what the Bot takes is refused before it goes.
  await user.click(within(form).getByRole("radio", { name: "Q4" }));
  await user.type(
    within(form).getByRole("spinbutton", { name: "Pages" }),
    "40",
  );
  await user.click(card.getByRole("button", { name: "Send answer" }));
  await waitFor(() =>
    expect(
      within(form)
        .getByRole("spinbutton", { name: "Pages" })
        .getAttribute("aria-invalid"),
    ).toBe("true"),
  );
  expect(decided).toHaveLength(0);

  await user.clear(within(form).getByRole("spinbutton", { name: "Pages" }));
  await user.type(within(form).getByRole("spinbutton", { name: "Pages" }), "3");
  await user.click(
    within(form).getByRole("checkbox", { name: "Include drafts" }),
  );
  await user.click(card.getByRole("button", { name: "Send answer" }));

  await waitFor(() => expect(decided).toHaveLength(1));
  expect(decided[0]).toEqual({
    path: `${APPROVALS_PATH}/pause-form/decide`,
    body: {
      decision: "allow_once",
      response: { quarter: "Q4", includeDrafts: true, pages: 3 },
    },
  });
  // The server answers the Bot and carries the conversation on: nothing is resumed from here.
  expect(runs).toHaveLength(0);
});

test("a pause the server refuses an answer to says why, and stays to answer again", async () => {
  reset();
  interrupts = [held(reportForm.id, "input_required", "pause-form")];
  requests = [pauseApproval("pause-form", reportForm)];
  refuse =
    "This answer doesn't fit what the Bot asked for: quarter is required.";
  const view = mounting();
  const card = await cardIn(view);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(card.getByRole("radio", { name: "Q2" }));
  await user.click(card.getByRole("button", { name: "Send answer" }));
  await waitFor(() => expect(decided).toHaveLength(1));
  expect(await card.findByRole("alert")).toBeTruthy();
  expect(card.getByRole("button", { name: "Send answer" })).toBeTruthy();
});

test("Don't answer lets the pause go without an answer", async () => {
  reset();
  interrupts = [held(reportForm.id, "input_required", "pause-form")];
  requests = [pauseApproval("pause-form", reportForm)];
  const view = mounting();
  const card = await cardIn(view);
  fireEvent.click(card.getByRole("radio", { name: "Don't answer" }));
  fireEvent.click(card.getByRole("button", { name: "Don't answer" }));
  await waitFor(() => expect(decided).toHaveLength(1));
  expect(decided[0]?.body).toEqual({ decision: "deny" });
});

// An older LangGraph pause gives no schema, or a plain string one: its answer is a line of text.
for (const [shape, responseSchema] of [
  ["no schema", undefined],
  ["a string schema", { type: "string" }],
] as const)
  test(`a pause that asks for input with ${shape} takes a line of text`, async () => {
    reset();
    const plain = {
      id: "int_plain",
      reason: "input_required",
      message: "Which quarter should I report on?",
      ...(responseSchema ? { responseSchema } : {}),
    };
    interrupts = [held(plain.id, "input_required", "pause-plain")];
    requests = [pauseApproval("pause-plain", plain)];
    const view = mounting();
    const card = await cardIn(view);
    const user = userEvent.setup({ document: view.container.ownerDocument });
    const box = card.getByRole("textbox");
    // Empty is no answer: the card says so, and nothing is sent.
    await user.click(card.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(box.getAttribute("aria-invalid")).toBe("true"));
    expect(decided).toHaveLength(0);
    await user.type(box, "Q4");
    await user.click(card.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(decided).toHaveLength(1));
    expect(decided[0]?.body).toEqual({
      decision: "allow_once",
      response: "Q4",
    });
  });

test("a confirmation is a yes or no on the Bot's question: Allow once and Deny", async () => {
  reset();
  const confirm = {
    id: "int_confirm",
    reason: "confirmation",
    message: "Archive last quarter's drafts?",
    responseSchema: {
      type: "object",
      required: ["confirmed"],
      properties: { confirmed: { type: "boolean" } },
    },
  };
  interrupts = [held(confirm.id, "confirmation", "pause-confirm")];
  requests = [pauseApproval("pause-confirm", confirm)];
  const view = mounting();
  const card = await cardIn(view);
  expect(card.getByText("Archive last quarter's drafts?")).toBeTruthy();
  const radios = card
    .getAllByRole("radio")
    .map((radio) => radio.getAttribute("value"));
  expect(radios).toEqual(["allow_once", "deny"]);
  expect(card.queryByRole("form")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Allow once" }));
  await waitFor(() => expect(decided).toHaveLength(1));
  // A yes or no is the decision itself: no response goes with it.
  expect(decided[0]?.body).toEqual({ decision: "allow_once" });
});

test("what the Bot sent with its question is on the card, a line per step, never as JSON", async () => {
  reset();
  const plan = {
    id: "int_plan",
    reason: "input_required",
    message: "Shall I go ahead with these steps?",
  };
  interrupts = [held(plan.id, "input_required", "pause-plan")];
  requests = [
    pauseApproval("pause-plan", plan, {
      // As the server sends it: what the Bot paused with, as `value` on the action's arguments.
      args: {
        value: {
          message: "Shall I go ahead with these steps?",
          steps: [
            { description: "Pick a date", status: "enabled" },
            { description: "Book the room", status: "enabled" },
            { description: "Send the invites", status: "disabled" },
          ],
        },
      },
    }),
  ];
  const view = mounting();
  const card = await cardIn(view);
  const details = card.getByRole("definition");
  expect(details.textContent).toBe(
    "Pick a date (enabled)\nBook the room (enabled)\nSend the invites (disabled)",
  );
  expect(card.getByRole("term").textContent).toBe("Steps");
  // The question is said once, as the Bot's words, not again as a detail.
  expect(card.getAllByText("Shall I go ahead with these steps?")).toHaveLength(
    1,
  );
  expect(card.queryByText(/[{}[\]"]/)).toBeNull();
});

test("a pause about one of the Bot's tool calls is that call's approval card, with the policy's answers", async () => {
  reset();
  messages = [ask, called];
  const pause = {
    id: "int_send",
    reason: "tool_call",
    title: "Send the report to the board?",
    message: 'Approve "send_report"? Input: {"to":"board@example.com"}',
  };
  interrupts = [
    held(pause.id, "tool_call", "pause-tool", { toolCallId: "call-send" }),
  ];
  requests = [
    pauseApproval("pause-tool", pause, {
      toolRef: "send_report",
      toolCallId: "call-send",
      args: { to: "board@example.com" },
    }),
  ];
  const view = mounting();
  const card = await cardIn(view);
  // Its title, and what the call would be run with, as any tool's card shows it.
  expect(card.getByText("Send the report to the board?")).toBeTruthy();
  expect(card.getByText("board@example.com")).toBeTruthy();
  // A harness's terminal wording is not shown: the call itself is.
  expect(card.queryByText(/Approve "send_report"/)).toBeNull();
  expect(
    card.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
  ).toEqual(["allow_once", "allow_conversation", "allow_always", "deny"]);
  fireEvent.click(
    card.getByRole("radio", { name: "Allow for this conversation" }),
  );
  fireEvent.click(
    card.getByRole("button", { name: "Allow for this conversation" }),
  );
  await waitFor(() => expect(decided).toHaveLength(1));
  expect(decided[0]?.body).toEqual({ decision: "allow_conversation" });
  expect(view.container.querySelector("[data-bot-approval]")).toBeNull();
});

test("a pause past the time the Bot gave says so and offers only Deny", async () => {
  reset();
  const late = { ...reportForm, expiresAt: "2020-01-01T00:00:00.000Z" };
  interrupts = [held(late.id, "input_required", "pause-late")];
  requests = [pauseApproval("pause-late", late)];
  const view = mounting();
  const card = await cardIn(view);
  expect(
    card.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
  ).toEqual(["deny"]);
  expect(card.queryByRole("form")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Deny" }));
  await waitFor(() => expect(decided).toHaveLength(1));
  expect(decided[0]?.body).toEqual({ decision: "deny" });
});

test("a schema too complex to draw shows the question and offers only to let it go", async () => {
  reset();
  const nested = {
    id: "int_nested",
    reason: "input_required",
    message: "Fill in the line items.",
    responseSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { sku: { type: "string" } } },
        },
      },
    },
  };
  interrupts = [held(nested.id, "input_required", "pause-nested")];
  requests = [pauseApproval("pause-nested", nested)];
  const view = mounting();
  const card = await cardIn(view);
  expect(card.getByText("Fill in the line items.")).toBeTruthy();
  expect(card.queryByRole("form")).toBeNull();
  expect(
    card.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
  ).toEqual(["deny"]);
});

test("opened again, the pause is drawn again from the server's list", async () => {
  reset();
  interrupts = [held(reportForm.id, "input_required", "pause-form")];
  requests = [pauseApproval("pause-form", reportForm)];
  const first = mounting();
  await cardIn(first);
  first.unmount();
  queryClient.clear();

  const again = mounting();
  const card = await cardIn(again);
  expect(card.getByRole("form", { name: "Which report?" })).toBeTruthy();
});

/** The Bot's message the run ended on when it paused, and the turn the conversation went on with. */
const asking = {
  id: "a-ask",
  role: "assistant",
  content: "I can start the report once I know which quarter it covers.",
} satisfies Message;
const wentOn = [
  { id: "u2", role: "user", content: "Thanks. Now draft the cover note." },
  { id: "a-done", role: "assistant", content: "Here is the cover note." },
] satisfies Message[];

/** Where a drawn pause sits: the transcript row it is drawn in. */
const rowOf = (element: Element | null) =>
  element?.closest("[data-message-id]")?.getAttribute("data-message-id");

test("a waiting pause sits right after the message it followed, and only there", async () => {
  reset();
  messages = [ask, asking];
  interrupts = [held(reportForm.id, "input_required", "pause-form")];
  requests = [
    pauseApproval("pause-form", { ...reportForm, afterMessageId: "a-ask" }),
  ];
  const view = mounting();
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(rowOf(card)).toBe("a-ask");
  expect(
    view.getAllByRole("region", { name: "Waiting for your approval" }),
  ).toHaveLength(1);
});

test("opened again after it was answered, a pause stays folded where it was asked", async () => {
  reset();
  // The conversation went on after the answer; the pause is long decided.
  messages = [ask, asking, ...wentOn];
  requests = [
    {
      ...pauseApproval("pause-form", {
        ...reportForm,
        afterMessageId: "a-ask",
      }),
      status: "completed",
      decision: "allow_once",
      decidedAt: "2026-12-17T09:02:00.000Z",
      completedAt: "2026-12-17T09:03:00.000Z",
    },
  ];
  const view = mounting();
  await view.findByText("Here is the cover note.");
  await waitFor(() =>
    expect(
      view.container.querySelectorAll('[data-slot="decision-card"]'),
    ).toHaveLength(1),
  );
  const drawn = view.container.querySelector('[data-slot="decision-card"]');
  // Under the message it followed, not at the end of the conversation.
  expect(rowOf(drawn)).toBe("a-ask");
  // Answered: folded, nothing left to answer.
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
  expect(drawn?.querySelectorAll('input[type="radio"]')).toHaveLength(0);
});

test("a server that doesn't hold the pause still gets the notice that answers it from here", async () => {
  reset();
  // An older server: the interrupt is the Bot's own, unmarked, and no approval stands for it.
  interrupts = [
    {
      id: "bot-wait",
      reason: "confirmation",
      message: "Archive last quarter's drafts?",
      responseSchema: {
        type: "object",
        properties: { approved: { type: "boolean" } },
        required: ["approved"],
      },
    },
  ];
  const view = mounting();
  await waitFor(() =>
    expect(view.container.querySelector("[data-bot-approval]")).not.toBeNull(),
  );
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
});
