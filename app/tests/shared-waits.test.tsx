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
import { SharedWaits } from "@/components/channels/shared-waits";
import { queryClient } from "@/query-client";
import { conversationPath, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-waits";
const bots = [{ id: "ada", name: "Ada" }];
const people = [
  {
    userId: "priya",
    email: "priya@example.test",
    name: "Priya",
    creator: true,
  },
  {
    userId: "marcus",
    email: "marcus@example.test",
    name: "Marcus",
    creator: false,
  },
];
let waits: unknown[] = [];
let answerWith: () => Response = () =>
  Response.json({ id: "q1", continueHere: false });
const sent: { path: string; body: unknown }[] = [];
let originalFetch: typeof fetch;

const questionWait = {
  kind: "question",
  messageId: null,
  botId: "ada",
  askedFor: "priya",
  question: {
    id: "q1",
    botId: "ada",
    conversationBotId: "ada",
    threadId: "t",
    question: "Which quarter?",
    createdAt: "2026-12-02T10:00:00Z",
  },
};
const approvalWait = {
  kind: "approval",
  messageId: "m1:ada",
  botId: "ada",
  askedFor: "priya",
  approval: {
    id: "a1",
    status: "pending",
    decision: null,
    result: null,
    createdAt: "2026-12-02T10:00:00Z",
    decidedAt: null,
    consumedAt: null,
    completedAt: null,
    action: {
      botId: "ada",
      toolRef: "mcp/gmail/send_email",
      effect: "write",
      scope: "gmail",
      threadId: "t",
    },
  },
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL, "/waits"))
      return Response.json({ waits, nextCursor: null });
    sent.push({
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return answerWith();
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  sent.length = 0;
  answerWith = () => Response.json({ id: "q1", continueHere: false });
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const open = (meId: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <SharedWaits
        bots={bots}
        channelId={CHANNEL}
        meId={meId}
        people={people}
        waits={waits as never}
      />
    </QueryClientProvider>,
  );

/*
 * ONLY THE PERSON WHO ASKED ANSWERS, as in Claude in Slack and Microsoft Teams. Everyone else sees
 * which Bot is waiting on whom, and nothing to press.
 */
test("a member who did not ask sees whom the Bot is waiting on, and nothing to press", async () => {
  waits = [questionWait, approvalWait];
  const view = open("marcus");
  const lines = await view.findAllByRole("status");
  expect(lines.map((line) => line.textContent)).toEqual([
    "Ada is waiting on Priya to answer.",
    "Ada is waiting on Priya to approve something.",
  ]);
  expect(view.queryByRole("button")).toBeNull();
  expect(view.queryByRole("textbox")).toBeNull();
});

test("the person who asked gets the approval card: once or no, and nothing that lasts", async () => {
  waits = [approvalWait];
  const view = open("priya");
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(within(card).getByRole("radio", { name: /Allow once/ })).toBeTruthy();
  expect(within(card).getByRole("radio", { name: /Don't allow/ })).toBeTruthy();
  expect(view.queryByText(/always/i)).toBeNull();
  expect(view.queryByText(/for this conversation/i)).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: /Allow once/ }));
  await waitFor(() =>
    expect(sent.at(-1)?.path).toBe(
      conversationPath(CHANNEL, "/approvals/a1/decide"),
    ),
  );
  expect(sent.at(-1)?.body).toEqual({ decision: "allow" });
});

/*
 * FOUND WITH TRAVIS'S P2 (18 Dec 2026): the card offered Allow once to whoever asked, and the server
 * refused it from a member who may only read the conversation. The card offers what the server says
 * it takes from this reader (`allowedDecisions`): Don't allow alone for them, nothing where it takes
 * nothing.
 */
test("the card offers only what the server takes from this reader", async () => {
  waits = [
    {
      ...approvalWait,
      approval: { ...approvalWait.approval, allowedDecisions: ["deny"] },
    },
  ];
  const view = open("priya");
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(
    within(card)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["deny"]);
  fireEvent.click(within(card).getByRole("button", { name: /Don't allow/ }));
  await waitFor(() =>
    expect(sent.at(-1)?.path).toBe(
      conversationPath(CHANNEL, "/approvals/a1/decide"),
    ),
  );
  expect(sent.at(-1)?.body).toEqual({ decision: "deny" });
  cleanup();
  waits = [
    {
      ...approvalWait,
      approval: { ...approvalWait.approval, allowedDecisions: [] },
    },
  ];
  queryClient.clear();
  const none = open("priya");
  await settleReactWork();
  expect(none.queryByRole("region")).toBeNull();
  expect(none.queryByRole("radio")).toBeNull();
});

test("an answer already given elsewhere is taken as done, not an error", async () => {
  waits = [approvalWait];
  answerWith = () => {
    waits = [];
    return problem(
      409,
      "Somebody already answered that.",
      "CONVERSATION_WAIT_ANSWERED",
    );
  };
  const view = open("priya");
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  fireEvent.click(within(card).getByRole("button", { name: /Allow once/ }));
  await waitFor(() => expect(sent.length).toBeGreaterThan(0));
  await settleReactWork();
  expect(view.queryByRole("alert")).toBeNull();
});
