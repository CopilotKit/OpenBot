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
 * A CARD OFFERS EXACTLY THE ANSWERS THE SERVER TAKES (dogfooding, 18 Dec 2026). A card for a link a
 * Bot found offered "Always allow for this Bot", and choosing it was refused in red: the app worked
 * its choices out for itself, and an app older than the server's rule offered what it refused. Now
 * every approval names the answers the server takes (`allowedDecisions`), and every card offers those
 * and no others, whatever rule the server has that this app doesn't know: a kind of ask it has never
 * seen, a person without Custom rules, a link. As Claude Code offers "don't ask again" only where it
 * can be granted (code.claude.com/docs/en/permissions, read 18 Dec 2026).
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

/** A request waiting on the person, as the server serves it, with the answers it takes. */
const waiting = (
  id: string,
  url: string,
  policy: Record<string, unknown> | undefined,
  allowedDecisions: string[],
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-18T09:00:00Z",
  allowedDecisions,
  action: {
    botId: "assistant",
    toolRef: "fetch_url",
    effect: "read",
    scope: "*",
    threadId: `thread-${id}`,
    toolCallId: `call-${id}`,
    args: { url },
    target: null,
    ...(policy ? { policy } : {}),
  },
});

const inbox: TestInbox = {
  enabled: false,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    // A link the Bot found: its website for the conversation, never always.
    waiting(
      "link",
      "https://clerk.com/docs/guides/billing/overview",
      {
        behaviour: "ask",
        source: "link",
        reason: "Your Bot wants to open a link it found.",
        site: "clerk.com",
      },
      ["allow_once", "allow_conversation", "deny"],
    ),
    /*
     * An ask whose rule this app has never heard of: worked out here it would offer every answer, but
     * the server takes Allow once and Deny only. A value it sends that this app doesn't know is left off.
     */
    waiting(
      "newer",
      "https://example.org/newer",
      { behaviour: "ask", source: "a_rule_added_later", reason: "Asks." },
      ["allow_once", "allow_for_a_week", "deny"],
    ),
    // A person whose admin switched Custom rules off: no Always allow, on an ask that would offer it.
    waiting("no-rules", "https://example.org/no-rules", undefined, [
      "allow_once",
      "allow_conversation",
      "deny",
    ]),
    // An organization that switched custom rules off: nothing standing, on an ask that would offer both.
    waiting("org-off", "https://example.org/org-off", undefined, [
      "allow_once",
      "deny",
    ]),
    // A member who may only read the conversation it was asked in: they may stop it, not allow it.
    waiting("read-only", "https://example.org/read-only", undefined, ["deny"]),
  ],
};
const CARDS = ["link", "newer", "no-rules", "org-off", "read-only"];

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

const choices = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("radio")
    .map((radio) => radio.getAttribute("aria-label"));

const buttons = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("button")
    .map((button) => button.textContent);

test("in the conversation, each card offers exactly the answers the server takes", async () => {
  serving();
  const view = draw(
    <div>
      {CARDS.map((id) => (
        <section aria-label={id} key={id}>
          <InlineApproval toolCallId={`call-${id}`} fallback={null} />
        </section>
      ))}
    </div>,
  );
  await waitFor(() =>
    expect(
      view.getAllByRole("region", { name: "Waiting for your approval" }),
    ).toHaveLength(CARDS.length),
  );
  const region = (name: string) => view.getByRole("region", { name });
  expect(choices(region("link"))).toEqual([
    "Allow once",
    "Allow all for this website",
    "Deny",
  ]);
  expect(choices(region("newer"))).toEqual(["Allow once", "Deny"]);
  expect(choices(region("no-rules"))).toEqual([
    "Allow once",
    "Allow for this conversation",
    "Deny",
  ]);
  expect(choices(region("org-off"))).toEqual(["Allow once", "Deny"]);
  // Deny alone, picked to start with, and the button says so.
  expect(choices(region("read-only"))).toEqual(["Deny"]);
  expect(
    within(region("read-only")).getByRole("radio", { name: "Deny" }),
  ).toHaveProperty("checked", true);
  expect(buttons(region("read-only"))).toEqual(["Deny"]);
  for (const name of CARDS)
    expect(
      within(region(name)).queryByRole("radio", {
        name: "Always allow for this Bot",
      }),
    ).toBeNull();
});

test("on the Needs you board, the same answers, and nothing in a menu the server refuses", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="assistant" />);
  const row = async (text: string) =>
    (await view.findByText(text, { exact: false })).closest(
      "[data-slot=item]",
    ) as HTMLElement;
  const link = await row("clerk.com/docs/guides/billing/overview");
  expect(buttons(link)).toEqual([
    "Allow once",
    "Allow all for this website",
    "Deny",
  ]);
  expect(buttons(await row("example.org/newer"))).toEqual([
    "Allow once",
    "Deny",
  ]);
  expect(buttons(await row("example.org/no-rules"))).toEqual([
    "Allow once",
    "Allow for this conversation",
    "Deny",
  ]);
  expect(buttons(await row("example.org/org-off"))).toEqual([
    "Allow once",
    "Deny",
  ]);
  expect(buttons(await row("example.org/read-only"))).toEqual(["Deny"]);

  await userEvent
    .setup({ document })
    .click(
      within(link).getByRole("button", { name: "Allow all for this website" }),
    );
  await waitFor(() =>
    expect(decided).toEqual([
      {
        path: approvalDecisionPath("link"),
        body: { decision: "allow_conversation" },
      },
    ]),
  );
});
