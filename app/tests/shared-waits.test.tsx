import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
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

const open = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <SharedWaits bots={bots} channelId={CHANNEL} people={people} />
    </QueryClientProvider>,
  );

test("a member who did not ask can answer a Bot's question", async () => {
  waits = [questionWait];
  const view = open();
  fireEvent.input(await view.findByRole("textbox", { name: /answer/i }), {
    target: { value: "Q3" },
  });
  const button = view.getByRole("button", {
    name: "Answer",
  }) as HTMLButtonElement;
  fireEvent.click(button);
  await waitFor(() =>
    expect(sent.find((one) => one.path.endsWith("/respond"))?.body).toEqual({
      response: "Q3",
    }),
  );
  expect(sent.at(-1)?.path).toBe(
    conversationPath(CHANNEL, "/questions/q1/respond"),
  );
  expect(
    view.getByText("Anyone in this conversation can answer."),
  ).not.toBeNull();
});

test("an approval offers once or no, and nothing that lasts", async () => {
  waits = [approvalWait];
  const view = open();
  expect(
    await view.findByRole("button", { name: "Allow once" }),
  ).not.toBeNull();
  expect(view.getByRole("button", { name: "Don't allow" })).not.toBeNull();
  expect(view.queryByText(/always/i)).toBeNull();
  expect(view.queryByText(/for this conversation/i)).toBeNull();
  expect(view.getByText(/^Ada wants to/)).not.toBeNull();
});

test("an answer somebody else gave first just removes the card", async () => {
  waits = [approvalWait];
  answerWith = () => {
    waits = [];
    return problem(
      409,
      "Somebody already answered that.",
      "CONVERSATION_WAIT_ANSWERED",
    );
  };
  const view = open();
  fireEvent.click(await view.findByRole("button", { name: "Allow once" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Allow once" })).toBeNull(),
  );
  expect(view.queryByRole("alert")).toBeNull();
});
