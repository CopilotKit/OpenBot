import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { WaitingForYou } from "@/components/approvals/waiting";
import { BotNeedsYou } from "@/components/needs-you/board";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, TASKS_PATH } from "./conversations-api";
import { CHECK_IN_ITEMS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * FOUND IN THE 1.0 RC1 MAC PASS: a pending click's "Needs you" card read "Click / en.wikipedia.org"
 * over a raw block, `{ "ref": "f3e43", "snapshotId": 4 }`. Those are the handles the model cites for
 * an element on a page snapshot, and nobody deciding can read them. The card names the link from the
 * label the server resolved, and shows only what the action would send.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** A pending computer action as the inbox the screens read holds it (`publicApproval`). */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  element: { ref: string; role: string; name: string },
) => ({
  id,
  status: "pending",
  createdAt: "2026-11-08T10:00:00Z",
  action: {
    botId: "researcher",
    toolRef,
    effect: "write",
    scope: "en.wikipedia.org",
    threadId: `thread-${id}`,
    toolCallId: `call-${id}`,
    args,
    target: {
      pageUrl: "https://en.wikipedia.org/wiki/Main_Page",
      element: { ...element, type: "" },
      snapshotId: 4,
    },
  },
});

/*
 * FOUND IN THE END-TO-END TEST (9 Dec 2026): a Bot asking to add a memory source was listed by its
 * arguments, "Bot ID agent_…", "Action add_source", "Source composio-github/GITHUB_LIST_…". A change
 * to OpenBot's own settings carries its words (`target.change`), which its card in the conversation
 * already shows.
 */
const addSource = {
  id: "source",
  status: "pending",
  createdAt: "2026-11-08T10:00:00Z",
  action: {
    botId: "researcher",
    toolRef: "openbot-settings/manage_memory",
    effect: "write",
    scope: "openbot-settings",
    threadId: "thread-source",
    toolCallId: "call-source",
    args: {
      action: "add_source",
      botId: "agent_7f3a",
      source:
        "composio-github/GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER",
    },
    target: {
      change: {
        summary: "Let Researcher learn from GitHub: Issues assigned to you",
        changes: [
          {
            label: "What to read",
            before: null,
            after: "GitHub: Issues assigned to you",
          },
          {
            label: "Source name",
            before: null,
            after: "GitHub: Issues assigned to you",
          },
        ],
      },
    },
  },
};

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    {
      const approvals = approvalInboxResponse(url, {
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          request(
            "click",
            "computer_click",
            { ref: "f3e43", snapshotId: 4 },
            {
              ref: "f3e43",
              role: "link",
              name: "Python (programming language)",
            },
          ),
          request(
            "type",
            "computer_type",
            { ref: "f7", snapshotId: 4, text: "monty python" },
            { ref: "f7", role: "searchbox", name: "Search Wikipedia" },
          ),
          addSource,
        ],
      });
      if (approvals) return approvals;
    }
    if (pathOf(url) === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (url.split("?")[0] === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (url.split("?")[0] === CONVERSATIONS_PATH)
      return Response.json({ conversations: [], nextCursor: null });
    return (
      answerBotsList(input, init, {
        visible: [{ id: "researcher", name: "Researcher" }],
      }) ?? Response.json({})
    );
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

/** Nothing the model cites, and no raw JSON, anywhere a person reads. */
function expectNoInternals(text: string) {
  expect(text).not.toContain("snapshotId");
  expect(text).not.toContain("f3e43");
  expect(text).not.toContain('"ref"');
  expect(text).not.toContain("computer_");
  expect(text).not.toContain("{");
}

test("on the Needs you board, a click names the link and shows no raw JSON", async () => {
  serving();
  const view = draw(<BotNeedsYou agentId="researcher" />);
  expect(
    await view.findByText("Click the link “Python (programming language)”"),
  ).toBeTruthy();
  expect(view.getByText("Fill in “Search Wikipedia”")).toBeTruthy();
  // What a typing step would send is still shown whole, by its label.
  expect(view.getByText("Text")).toBeTruthy();
  expect(view.getByText("monty python")).toBeTruthy();
  expect(view.getAllByText("en.wikipedia.org").length).toBeGreaterThan(0);
  expectNoInternals(view.container.textContent ?? "");
});

test("on the Bot's page, a click says what the Bot wants to do and shows no raw JSON", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="researcher" />);
  expect(
    await view.findByText(
      "Researcher wants to click the link “Python (programming language)”",
    ),
  ).toBeTruthy();
  expect(view.getByText("monty python")).toBeTruthy();
  expectNoInternals(view.container.textContent ?? "");
});

test("a change to OpenBot's settings is listed in its own words, never by its arguments", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="researcher" />);
  const changed = await view.findByLabelText("What it would change");
  expect(changed.textContent).toContain("What to read");
  expect(changed.textContent).toContain("GitHub: Issues assigned to you");
  const text = view.container.textContent ?? "";
  expect(text).not.toContain("add_source");
  expect(text).not.toContain("GITHUB_");
  expect(text).not.toContain("agent_7f3a");
});
