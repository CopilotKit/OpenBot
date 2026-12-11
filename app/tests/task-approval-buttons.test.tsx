import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * An approval a task started from a check-in raised offers Allow once and Deny, never "Always allow
 * here": tasks ask before every change whatever the person's rules say, so a rule saved from one
 * would be ignored the next time. Any other approval still offers it. Both places a person decides
 * one in the browser: the card in the conversation, and the row on the Bot's page.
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

/** A pending request as the inbox the screens read holds it. */
const request = (
  id: string,
  toolCallId: string,
  path: string,
  policy: { behaviour: "ask"; source: string; reason: string },
) => ({
  id,
  status: "pending",
  createdAt: "2026-10-30T22:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "workspace",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId,
    actionDigest: `digest-${id}`,
    args: { path },
    target: null,
    policy,
  },
});

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    {
      const approvals = approvalInboxResponse(path, {
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          request("task-request", "task-call", "deno-rollback-note.md", {
            behaviour: "ask",
            source: "task",
            reason: "Tasks started from a check-in ask before every change.",
          }),
          request("own-request", "own-call", "notes.md", {
            behaviour: "ask",
            source: "personal_rule",
            reason: "A rule asks before this kind of action.",
          }),
        ],
      });
      if (approvals) return approvals;
    }
    const bots = answerBotsList(path, init, {
      visible: [{ id: "assistant", name: "General Assistant" }],
    });
    if (bots) return bots;
    return Response.json({ error: "not served" }, { status: 404 });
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

/** The answers a row on the Bot's page offers, as its buttons name them. */
const buttons = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("button")
    .map((button) => button.textContent);

/** The answers a card offers, as its rows name them. */
const names = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("radio")
    .map((radio) => radio.getAttribute("aria-label"));

test("in the conversation, a check-in task's approval offers Allow once and Deny, and no standing rule", async () => {
  serving();
  const view = draw(
    <>
      <section aria-label="task">
        <InlineApproval toolCallId="task-call" fallback={null} />
      </section>
      <section aria-label="own">
        <InlineApproval toolCallId="own-call" fallback={null} />
      </section>
    </>,
  );
  await view.findAllByRole("region", { name: "Waiting for your approval" });
  expect(names(view.getByRole("region", { name: "task" }))).toEqual([
    "Allow once",
    "Deny",
  ]);
  expect(
    within(view.getByRole("region", { name: "task" })).getByText(
      "Tasks started from a check-in ask before every change.",
    ),
  ).toBeTruthy();
  expect(names(view.getByRole("region", { name: "own" }))).toEqual([
    "Allow once",
    "Allow for this conversation",
    APPROVAL_CHOICES.allow_always.label,
    "Deny",
  ]);
});

test("on the Bot's page, the same: the task's row has no Always allow for this Bot, the other row keeps it", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="assistant" />);
  const row = async (path: string) =>
    (await view.findByText(path, { exact: false })).closest(
      "[data-slot=item]",
    ) as HTMLElement;
  expect(buttons(await row("deno-rollback-note.md"))).toEqual([
    "Allow once",
    "Deny",
  ]);
  expect(buttons(await row("notes.md"))).toEqual([
    "Allow once",
    "Allow for this conversation",
    APPROVAL_CHOICES.allow_always.label,
    "Deny",
  ]);
});
