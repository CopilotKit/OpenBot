import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { ranResult } from "./settings-tool-cards-admin.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * `manage_shared_conversation`'s card in the conversation, drawn from history as after a reload (the
 * live transcript draws the same calls the same way): a shared conversation started, a person added,
 * and the asker's stop, answer and approve, each with what is true now, and a refusal in the
 * server's own words. Every Bot gets the card, built-in or connected over AG-UI: it is drawn from the
 * tool's arguments and output alone.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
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

const MARA = { id: "user-mara", name: "Mara Lind", email: "mara@example.test" };
const SAM = { id: "user-sam", name: "Sam Ortiz", email: "sam@example.test" };

type Call = {
  id: string;
  args: Record<string, unknown>;
  result: string;
};

const change = (
  summary: string,
  label: string,
  before: string,
  after: string,
) => ({
  before: {},
  after: {},
  summary,
  changes: [{ label, before, after }],
});

const CALLS: Call[] = [
  {
    id: "call-start",
    args: { action: "start", bots: ["Planner"], people: [MARA.email] },
    result: ranResult({
      action: "start",
      conversation: {
        id: "conv-offsite",
        title: "Offsite plan",
        botIds: ["bot-planner"],
        bots: ["Planner"],
        people: [MARA],
      },
      ...change(
        "Started a shared conversation with Planner and Mara Lind",
        "Shared conversation",
        "None",
        "Offsite plan",
      ),
    }),
  },
  {
    id: "call-add",
    args: { action: "add_person", person: SAM.email },
    result: ranResult({
      action: "add_person",
      person: SAM,
      people: [MARA, SAM],
      ...change("Added Sam Ortiz", "Sam Ortiz", "Not in it", "In it"),
    }),
  },
  {
    id: "call-stop",
    args: { action: "stop" },
    result: ranResult({
      action: "stop",
      stopped: { messageId: "m-1", botId: "bot-planner", botName: "Planner" },
    }),
  },
  {
    id: "call-answer",
    args: { action: "answer", question: "q-1", response: "Lisbon" },
    result: ranResult({
      action: "answer",
      question: {
        id: "q-1",
        botId: "bot-planner",
        botName: "Planner",
        question: "Which city should I look at first?",
      },
      answered: true,
    }),
  },
  {
    id: "call-approve",
    args: { action: "approve", approval: "a-1", decision: "allow" },
    result: ranResult({
      action: "approve",
      approval: {
        id: "a-1",
        botId: "bot-planner",
        botName: "Planner",
        summary: "Send the venue shortlist to Mara Lind",
        status: "allowed",
      },
    }),
  },
  {
    id: "call-refused",
    args: { action: "stop" },
    result: "Refused. Only the person who asked that Bot can do this.",
  },
];

function messagesOf(calls: readonly Call[]): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: "Go on." },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: "mcp__openbot-settings__manage_shared_conversation",
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    {
      id: `${call.id}-result`,
      role: "tool" as const,
      toolCallId: call.id,
      content: call.result,
    },
  ]);
}

function draw() {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(CALLS)}
        restoring={false}
      />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

test("each shared conversation job draws its own card with what is true now, and a refusal in the server's words", async () => {
  const view = draw();
  await view.findByText("The new conversation");
  const [started, added, stopped, answered, approved, refused] = cardsOf(
    view.container,
  );
  if (!started || !added || !stopped || !answered || !approved || !refused)
    throw new Error("missing cards");

  // Started: the new conversation opens at its group address, with its people.
  const link = started.querySelector<HTMLAnchorElement>("[data-conversation]");
  expect(link?.getAttribute("href")).toBe("/group/conv-offsite");
  expect(started.querySelector(`[data-person="${MARA.email}"]`)).toBeTruthy();

  // Added: who is in it now.
  expect(within(added).getByText("Who's in it now")).toBeTruthy();
  expect(added.querySelector(`[data-person="${SAM.email}"]`)).toBeTruthy();

  // The asker's stop, answer and approve say what came of them.
  expect(within(stopped).getByRole("status").textContent).toContain(
    "Stopped Planner's turn",
  );
  expect(
    within(answered).getByText("Which city should I look at first?"),
  ).toBeTruthy();
  expect(within(answered).getByRole("status").textContent).toContain(
    "Answered",
  );
  expect(within(approved).getByRole("status").textContent).toContain(
    "Allowed once",
  );

  // Refused, the card is not changed and says why in the server's own words.
  expect(refused.dataset.state).toBe("refused");
  expect(
    within(refused).getByText(
      "Only the person who asked that Bot can do this.",
    ),
  ).toBeTruthy();
});
