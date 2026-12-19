import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * FOUND ON STAGING (12 Dec 2026): a "Send draft on Gmail" card showed only the draft's id
 * (`r-3635166802825465024`), and the person opened Gmail to see who it went to before they could
 * answer. The server now describes what an id names, as the app does (`target.item`), and the card
 * shows it first: who it goes to, its subject, and a preview, then the arguments. The same for a file
 * by its id (its name) and an event (its title and time). Both places a person decides one: the card
 * in the conversation, and the row on the Bot's page.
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

const DRAFT_ID = "r-3635166802825465024";
const PREVIEW = "Hi Sam, revenue for Q4 came in at 4.2M, up 12%.";
const CHANNEL_ID = "C0CPQKJ2HTN";
const CHANNEL_NAME = "bot-parity-testing";
const TS = "1797096216.707399";
const FIRST_LINE = "Pipeline update – week 50 (EB)";
const NEW_TEXT = `*${FIRST_LINE}*\n\n*HubSpot S1+ — 81 open deals*`;

/** A pending request as the inbox holds it, its target as the server sends it. */
const request = (
  id: string,
  toolRef: string,
  scope: string,
  args: Record<string, unknown>,
  item?: Record<string, unknown>,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-12T09:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope,
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `call-${id}`,
    actionDigest: `digest-${id}`,
    args,
    target: {
      serverId: scope,
      toolName: toolRef.slice(scope.length + 1),
      effect: "write",
      ...(item ? { item } : {}),
    },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
      kind: "sending",
    },
  },
});

/** A Slack edit asked about as a share, as the server sends it: names, and the message by its first line. */
function shareRequest() {
  const asked = request(
    "edit",
    "openbot/share_private_information",
    `external:${CHANNEL_ID}`,
    {
      audience: `composio-slack: #${CHANNEL_NAME}`,
      recipients: 0,
      contentDigest: "9f2c",
      preview: NEW_TEXT,
    },
  );
  return {
    ...asked,
    action: {
      ...asked.action,
      target: {
        kind: "external",
        id: CHANNEL_ID,
        item: { message: FIRST_LINE },
      },
    },
  };
}

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const approvals = approvalInboxResponse(String(input), {
      enabled: false,
      rules: [],
      teamRules: [],
      questions: [],
      requests: [
        request(
          "draft",
          "composio-gmail/GMAIL_SEND_DRAFT",
          "composio-gmail",
          // `user_id: "me"` as the Bot sends it: Gmail's word for the signed-in account (NX-03).
          { user_id: "me", draft_id: DRAFT_ID },
          {
            to: "sam.okafor@acme.example",
            subject: "Q4 numbers",
            text: PREVIEW,
          },
        ),
        request(
          "file",
          "composio-googledrive/GOOGLEDRIVE_DELETE_FILE",
          "composio-googledrive",
          { fileId: "1AbCdEf0123456789" },
          { name: "Q4 board deck.pdf" },
        ),
        // A server that sends no item: the card is drawn from the arguments, as before.
        request("bare", "composio-gmail/GMAIL_SEND_DRAFT", "composio-gmail", {
          draft_id: "r-1",
        }),
        // A Slack edit, asked about as a share: the channel by name, the message by its first line.
        shareRequest(),
        // A message named only by its timestamp, where no name came back: shown as its time.
        request(
          "reply",
          "composio-slack/SLACK_SEND_MESSAGE",
          "composio-slack",
          {
            channel: `#${CHANNEL_NAME}`,
            thread_ts: TS,
            markdown_text: "Thanks!",
          },
        ),
      ],
    });
    if (approvals) return approvals;
    const bots = answerBotsList(input, init, {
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

/** What each row of a card's details says, in order. */
const definitions = (card: HTMLElement) =>
  within(card)
    .queryAllByRole("definition")
    .map((row) => row.textContent);

test("in the conversation, a draft's send card says who it goes to, its subject and a preview before its id", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-draft" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(definitions(card)).toEqual([
    "sam.okafor@acme.example",
    "Q4 numbers",
    DRAFT_ID,
  ]);
  expect(within(card).getByRole("blockquote").textContent).toContain(PREVIEW);
});

test("a file's delete card names the file", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-file" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(definitions(card)[0]).toBe("Q4 board deck.pdf");
});

test("with nothing described, the card shows the arguments as before", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-bare" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(definitions(card)).toEqual(["r-1"]);
  expect(within(card).queryByRole("blockquote")).toBeNull();
});

test("on the Bot's page, the row shows the same details first", async () => {
  serving();
  const view = draw(<WaitingForYou agentId="assistant" />);
  const lists = await view.findAllByRole("definition");
  const values = lists.map((row) => row.textContent);
  expect(values.indexOf("sam.okafor@acme.example")).toBeGreaterThanOrEqual(0);
  expect(values.indexOf("sam.okafor@acme.example")).toBeLessThan(
    values.indexOf(DRAFT_ID),
  );
  expect(values).toContain("Q4 board deck.pdf");
});

/*
 * FOUND IN CANDIDATE 3 ON STAGING (12 Dec 2026): a send card read "User ID: me", Slack's cards named
 * the channel by its id, and an edit's card showed "channel: … / ts: … / markdown text: …". A card
 * shows names, never raw ids or placeholders, and an edit says which message it changes.
 */
test("a Slack edit's card says which message it changes and shows the new text, with no keys or ids", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-edit" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(definitions(card)).toEqual([FIRST_LINE]);
  const text = within(card).getByRole("blockquote").textContent ?? "";
  expect(text).toContain("HubSpot S1+");
  expect(card.textContent).not.toContain(CHANNEL_ID);
  expect(card.textContent).not.toContain(TS);
  expect(card.textContent).not.toMatch(/\bts:|markdown text:/i);
});

test("a message named only by its timestamp shows when it was sent, never the timestamp", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-reply" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const values = definitions(card);
  expect(values).toContain(`#${CHANNEL_NAME}`);
  expect(values.join(" ")).toMatch(/2026/);
  expect(card.textContent).not.toContain(TS);
});

test("a placeholder for the signed-in account is left off the card", async () => {
  serving();
  const view = draw(<InlineApproval toolCallId="call-draft" fallback={null} />);
  const card = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(definitions(card)).not.toContain("me");
});
