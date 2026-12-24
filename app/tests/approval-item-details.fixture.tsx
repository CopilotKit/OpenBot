import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation that stops on two approvals, for approval-item-details-browser.test.ts to bundle
 * and load in a real browser: the Bot sends a Gmail draft by its id, and deletes a Drive file by its
 * id. Each call waits on its card, drawn where the transcript draws it, from the inbox the server
 * answers. The server describes what each id names (`target.item`); `?item=0` answers as a server
 * that doesn't, which is how the cards read before.
 *
 * `?theme=dark` draws it in the dark theme.
 */
setCurrentOrganization("default");
const query = new URLSearchParams(location.search);
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const described = query.get("item") !== "0";

const DRAFT_ID = "r-3635166802825465024";
const CHANNEL_ID = "C0CPQKJ2HTN";
const CHANNEL_NAME = "bot-parity-testing";
const TS = "1797096216.707399";
const FIRST_LINE = "Pipeline update – week 50 (EB)";
const NEW_TEXT = `*${FIRST_LINE}*\n\n*HubSpot S1+ — 81 open deals*\n\n- S1 — Alignment (SQL): 35\n- S2 — Engaged: 26\n- S3 — POC: 18`;

const request = (
  id: string,
  toolRef: string,
  scope: string,
  args: Record<string, unknown>,
  item: Record<string, unknown>,
  reason: string,
  kind: string,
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
    threadId: "thread",
    runId: "run",
    toolCallId: `call-${id}`,
    actionDigest: `digest-${id}`,
    args,
    target: {
      serverId: scope,
      toolName: toolRef.slice(scope.length + 1),
      effect: "write",
      ...(described ? { item } : {}),
    },
    policy: { behaviour: "ask", source: "safety", reason, kind },
  },
});

const inbox = {
  enabled: false,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    request(
      "draft",
      "composio-gmail/GMAIL_SEND_DRAFT",
      "composio-gmail",
      // As the Bot sends it: Gmail's "me" for the signed-in account, which the card leaves off.
      { user_id: "me", draft_id: DRAFT_ID },
      {
        to: "sam.okafor@acme.example",
        subject: "Q4 numbers",
        text: "Hi Sam, revenue for Q4 came in at 4.2M, up 12% on Q3. Margins held at 31%. I'll send the full deck before Tuesday's board review.",
      },
      "Sending something to other people asks you first.",
      "sending",
    ),
    request(
      "file",
      "composio-googledrive/GOOGLEDRIVE_DELETE_FILE",
      "composio-googledrive",
      { fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789" },
      { name: "Q4 board deck (old).pdf" },
      "Deleting something asks you first.",
      "deleting",
    ),
    // A Slack post: the server names the channel (`names`), as it is sent in the card's arguments.
    request(
      "post",
      "composio-slack/SLACK_SEND_MESSAGE",
      "composio-slack",
      {
        channel: described ? `#${CHANNEL_NAME}` : CHANNEL_ID,
        markdown_text: "*EA51 — EPAM Systems, Dec 10*\nQuestions by topic.",
      },
      {},
      "Sending something to other people asks you first.",
      "sending",
    ),
    // A Slack edit, asked about as a share: the channel by name, the message by its first line.
    {
      id: "edit",
      status: "pending",
      createdAt: "2026-12-12T09:00:00Z",
      action: {
        actorId: "me",
        botId: "assistant",
        toolRef: "openbot/share_private_information",
        effect: "write",
        scope: `external:${CHANNEL_ID}`,
        threadId: "thread",
        runId: "run",
        toolCallId: "call-edit",
        actionDigest: "digest-edit",
        args: {
          audience: `composio-slack: ${described ? `#${CHANNEL_NAME}` : CHANNEL_ID}`,
          recipients: 0,
          contentDigest: "9f2c",
          // Before: the call's keys and ids around the words, as staging's card read (PX-36).
          preview: described
            ? NEW_TEXT
            : `channel: ${CHANNEL_ID}\nts: ${TS}\nmarkdown text: ${NEW_TEXT}`,
        },
        target: {
          kind: "external",
          id: CHANNEL_ID,
          ...(described ? { item: { message: FIRST_LINE } } : {}),
        },
        policy: {
          behaviour: "ask",
          source: "default",
          reason:
            "Sharing private information with other people asks you first.",
        },
      },
    },
  ],
};

const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    String(input instanceof Request ? input.url : input),
    location.href,
  );
  const answer = approvalInboxResponse(url.pathname, inbox);
  if (answer) return answer;
  const bots = answerBotsList(input, init, {
    visible: [{ id: "assistant", name: "General Assistant" }],
  });
  if (bots) return bots;
  return realFetch(input, init);
}) as typeof fetch;

const call = (id: string, name: string, args: object) => ({
  id: `m-${id}`,
  role: "assistant" as const,
  content: "",
  toolCalls: [
    {
      id: `call-${id}`,
      type: "function" as const,
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

/*
 * Two calls a conversation waits on at once, as the latest turn draws them: Gmail and Drive, or with
 * `?set=slack` a Slack post and an edit. More calls in one turn fold into one "Used N apps" line.
 */
const messages: Message[] =
  query.get("set") === "slack"
    ? [
        {
          id: "asked",
          role: "user",
          content:
            "Post the EPAM questions to #bot-parity-testing, and update the pipeline post there.",
        },
        call("post", "mcp__composio-slack__SLACK_SEND_MESSAGE", {
          channel: CHANNEL_ID,
          markdown_text: "*EA51 — EPAM Systems, Dec 10*\nQuestions by topic.",
        }),
        call("edit", "mcp__composio-slack__SLACK_UPDATES_A_SLACK_MESSAGE", {
          channel: CHANNEL_ID,
          ts: TS,
          markdown_text: NEW_TEXT,
        }),
      ]
    : [
        {
          id: "asked",
          role: "user",
          content:
            "Send Sam the Q4 draft I wrote this morning, and delete the old board deck from Drive.",
        },
        call("draft", "mcp__composio-gmail__GMAIL_SEND_DRAFT", {
          user_id: "me",
          draft_id: DRAFT_ID,
        }),
        call("file", "mcp__composio-googledrive__GOOGLEDRIVE_DELETE_FILE", {
          fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        }),
      ];

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <ChatTranscript
              busy={false}
              messages={messages}
              restoring={false}
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
