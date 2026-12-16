import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import {
  approvalDecisionPath,
  approvalInboxResponse,
  approvalWriteResponse,
  type TestInbox,
} from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A link the Bot found on its own asks before it opens, and its card allows that link's website for
 * the conversation, never the whole tool and never always. As Claude Cowork asks about a website:
 * Allow once, Allow all for this website, Deny (read 15 Dec 2026). Before, the card offered "Allow
 * for this conversation" and "Always allow", and either one let the Bot open any link from any
 * website without asking again. Where the server names no website (the tool always asks, or it's
 * closed), the card offers Allow once and Deny alone.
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

/** A link the Bot found, waiting on the person, as the inbox holds it. */
const linkRequest = (id: string, url: string, site: string | undefined) => ({
  id,
  status: "pending",
  createdAt: "2026-12-15T09:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef: "fetch_url",
    effect: "read",
    scope: "*",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `call-${id}`,
    actionDigest: `digest-${id}`,
    args: { url },
    target: null,
    policy: {
      behaviour: "ask",
      source: "link",
      reason: "The Bot found this link itself, so it asks before opening it.",
      ...(site ? { site } : {}),
    },
  },
});

const inbox: TestInbox = {
  enabled: false,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    linkRequest("found", "https://docs.example.com/guide", "docs.example.com"),
    linkRequest("asks", "https://other.example.org/page", undefined),
  ],
};

let decided: { path: string; body: unknown }[] = [];

function serving() {
  decided = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const written = approvalWriteResponse(path, init, inbox);
    if (written) {
      decided.push({
        path: new URL(path, "http://openbot.test").pathname,
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return written;
    }
    const approvals = approvalInboxResponse(path, inbox);
    if (approvals) return approvals;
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

const names = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("radio")
    .map((radio) => radio.getAttribute("aria-label"));

const buttons = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("button")
    .map((button) => button.textContent);

test("in the conversation, a found link's card allows its website for the conversation, and never always", async () => {
  serving();
  const view = draw(
    <>
      <section aria-label="found">
        <InlineApproval toolCallId="call-found" fallback={null} />
      </section>
      <section aria-label="asks">
        <InlineApproval toolCallId="call-asks" fallback={null} />
      </section>
    </>,
  );
  await view.findAllByRole("region", { name: "Waiting for your approval" });
  expect(names(view.getByRole("region", { name: "found" }))).toEqual([
    "Allow once",
    "Allow all for this website",
    "Deny",
  ]);
  expect(
    within(view.getByRole("region", { name: "found" })).getByText(
      "docs.example.com",
      { exact: false },
    ),
  ).toBeTruthy();
  // No website named: the tool asks every time, so nothing standing is offered.
  expect(names(view.getByRole("region", { name: "asks" }))).toEqual([
    "Allow once",
    "Deny",
  ]);
});

test("on the Bot's page, the same, and the press allows the conversation, which the server keeps to the website", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="assistant" />);
  const row = async (text: string) =>
    (await view.findByText(text, { exact: false })).closest(
      "[data-slot=item]",
    ) as HTMLElement;
  const found = await row("docs.example.com/guide");
  expect(buttons(found)).toEqual([
    "Allow once",
    "Allow all for this website",
    "Deny",
  ]);
  expect(buttons(await row("other.example.org/page"))).toEqual([
    "Allow once",
    "Deny",
  ]);

  await userEvent
    .setup({ document })
    .click(
      within(found).getByRole("button", { name: "Allow all for this website" }),
    );
  await waitFor(() =>
    expect(decided).toEqual([
      {
        path: approvalDecisionPath("found"),
        body: { decision: "allow_conversation" },
      },
    ]),
  );
});
