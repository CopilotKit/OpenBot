import type { Message } from "@ag-ui/core";
import { CopilotKitProvider, useRenderTool } from "@copilotkit/react-core/v2";
import { SEND_FILE_TOOL } from "@openbot/shared/send-file";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ActivityLog } from "@/components/computer/activity-log";
import { FormCard, FormCardArgs } from "@/components/gallery/form";
import { showInChat } from "@/lib/channels/show-in-chat";
import { useConversationActivity } from "@/lib/computers/activity";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A conversation with a Bot's work in it, as a page of its own for work-folded-layout.test.tsx to
 * bundle and load in a real browser: the transcript the app draws, through the renderers it
 * registers, from a conversation as a reload has it.
 *
 * `?state=done`: asked for the day's top articles, the Bot browsed the site, ran three commands on
 * its computer (the first printed a screen of output), used Gmail, sent the person a file and
 * answered; asked to invite somebody, it is waiting for the person's approval. `?state=running`: the
 * first command done and the second still running, in a turn that is still going.
 *
 * Beside the conversation, the Computer panel's activity as the side rail draws it, fed from the same
 * conversation.
 */

const COMMAND =
  "curl -s \"https://dev.to/api/articles?top=1&per_page=5\" | python3 -c \"import json,sys; [print(i, a['title'], '|', a['user']['name'], '|', a['url']) for i, a in enumerate(json.load(sys.stdin), 1)]\"";
const PRINTED = [
  "1 The Price You Pay for Passion | Sylwia Laskowska | https://dev.to/thethirdcup/the-price-you-pay-for-passion-3h5l",
  "2 The mental toll of working in tech | Klaudia Grzondziel | https://dev.to/klaudiagrz/the-mental-toll-of-working-in-tech-2m6k",
  "3 Lazy Senior Dev Mode Made My App Smaller. Was It Better? | Earl Grey | https://dev.to/necoz/lazy-senior-dev-mode-made-my-app-smaller-was-it-better-90i",
  "4 Why Your AI Release Notes Hallucinate | John | https://dev.to/necoz/why-your-ai-release-notes-hallucinate-5ch0",
  "5 The Third Cup: You Don't Have to Fly That High | xulingfeng | https://dev.to/thethirdcup/the-third-cup-you-dont-have-to-fly-that-high-3ehd",
  ...Array.from(
    { length: 20 },
    (_, line) =>
      `debug: fetched page ${line + 1} of the feed in ${40 + line} ms`,
  ),
].join("\n");

type Call = { id: string; name: string; args: unknown; result?: unknown };

function call(index: number, { id, name, args, result }: Call): Message[] {
  return [
    {
      id: `a-${index}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `t-${index}`,
            role: "tool" as const,
            toolCallId: id,
            content:
              typeof result === "string" ? result : JSON.stringify(result),
          },
        ]),
  ];
}

const ASKED: Message = {
  id: "u1",
  role: "user",
  content:
    "Hello, can you look at Dev.to today, and tell me what the top 5 articles of the day are?",
};

const BROWSED: Call[] = [
  {
    id: "nav-1",
    name: "computer_navigate",
    args: { url: "https://dev.to" },
    result: { ok: true, url: "https://dev.to/", title: "DEV Community" },
  },
  {
    id: "snap-1",
    name: "computer_snapshot",
    args: {},
    result: { ok: true, elements: [{ ref: "e1" }, { ref: "e2" }] },
  },
];

const RAN: Call = {
  id: "run-1",
  name: "computer_run_command",
  args: { command: COMMAND },
  result: { ok: true, exitCode: 0, stdout: PRINTED, stderr: "" },
};

/** Two more commands after the first: the run is three commands on the computer. */
const RAN_MORE: Call[] = [
  {
    id: "run-2",
    name: "computer_run_command",
    args: { command: "python3 save_csv.py top-articles.csv" },
    result: {
      ok: true,
      exitCode: 0,
      stdout: "Wrote 5 rows to top-articles.csv",
      stderr: "",
    },
  },
  {
    id: "run-3",
    name: "computer_run_command",
    args: { command: "wc -l top-articles.csv" },
    result: { ok: true, exitCode: 0, stdout: "6 top-articles.csv", stderr: "" },
  },
];

const GMAIL: Call[] = [1, 2].map((n) => ({
  id: `gmail-${n}`,
  name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
  args: { query: "from:dev.to", page: n },
  result: '{"messages":[{"subject":"DEV Community Digest"}]}',
}));

const SENT: Call = {
  id: "send-1",
  name: SEND_FILE_TOOL,
  args: { path: "top-articles.csv" },
  result: {
    ok: true,
    file: {
      attachmentId: "7f1c2a9e-0b5d-4c41-9a37-2f8e6d4b1c01",
      name: "top-articles.csv",
      mimeType: "text/csv",
      sizeBytes: 1843,
      url: "/api/attachments/7f1c2a9e-0b5d-4c41-9a37-2f8e6d4b1c01",
    },
  },
};

const INVITE: Call = {
  id: "invite-1",
  name: "mcp__arcade-GoogleCalendar__CreateEvent",
  args: {
    summary: "Read the top 5 together",
    attendee_emails: ["sam@example.com"],
  },
};

const ANSWER =
  "Here are today's top 5 articles on Dev.to:\n\n1. **The Price You Pay for Passion** by Sylwia Laskowska\n2. **The mental toll of working in tech** by Klaudia Grzondziel\n3. **Lazy Senior Dev Mode Made My App Smaller. Was It Better?** by Earl Grey\n4. **Why Your AI Release Notes Hallucinate** by John\n5. **The Third Cup: You Don't Have to Fly That High** by xulingfeng\n\nI've put them in a spreadsheet for you too.";

const state = new URLSearchParams(location.search).get("state") ?? "done";

const done: Message[] = [
  ASKED,
  ...[...BROWSED, RAN, ...RAN_MORE, ...GMAIL, SENT].flatMap((step, index) =>
    call(index, step),
  ),
  { id: "answer", role: "assistant", content: ANSWER },
  {
    id: "u2",
    role: "user",
    content: "Invite Sam to read them with me on Friday.",
  },
  ...call(20, INVITE),
];

// Earlier work and unanswered cards in a long conversation.
const scrolling = state === "scroll";
if (scrolling) {
  document.documentElement.dataset.redesign = "";
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  done.push(
    { id: "plan", role: "user", content: "Help me plan the follow-up." },
    ...call(21, {
      id: "ask-project",
      name: "requestProject",
      args: {
        title: "Plan a project",
        fields: [{ id: "project", label: "Project name", type: "text" }],
      },
    }),
    ...Array.from(
      { length: 200 },
      (_, i): Message => ({
        id: `later-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Another message ${i}`,
      }),
    ),
  );
  showInChat("work", { messageId: "u1" });
}

// A connected Bot's tool can draw the same FormCard through CopilotKit.
function ProjectForm() {
  const [answer, setAnswer] = useState<unknown>();
  useRenderTool({
    name: "requestProject",
    parameters: FormCardArgs,
    render: ({ parameters }) => (
      <FormCard
        status={answer ? "complete" : "executing"}
        args={parameters}
        result={answer}
        respond={async (result: unknown) => setAnswer(result)}
      />
    ),
  });
  return null;
}

const running: Message[] = [
  ASKED,
  ...[...BROWSED, RAN, { ...RAN_MORE[0], result: undefined } as Call].flatMap(
    (step, index) => call(index, step),
  ),
];

/** The server, as far as this conversation asks it anything. */
const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [
      {
        id: "approval-1",
        status: "pending",
        createdAt: "2026-11-25T10:00:00.000Z",
        action: {
          botId: "general-assistant",
          toolRef: "arcade-GoogleCalendar/CreateEvent",
          effect: "write",
          scope: "arcade-GoogleCalendar",
          threadId: "thread-1",
          toolCallId: INVITE.id,
          args: INVITE.args,
          target: {},
          policy: {
            behaviour: "ask",
            source: "safety",
            reason: "Sending something to other people asks you first.",
            kind: "sending",
          },
        },
      },
    ],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.pathname.includes("/attachments/"))
    return new Response(null, { status: 200 });
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

/** The Bot whose computer it is: the one the conversation's renderers act for when none is chosen. */
const BOT = "default";

/**
 * The Computer panel's activity, beside the conversation as the side rail has it, fed from the
 * conversation by the hook the app's own panel uses. Here a command's output stays in full view.
 */
function SideRail({ messages }: { messages: Message[] }) {
  useConversationActivity(BOT, messages);
  return (
    <aside
      aria-label="Computer activity"
      className="min-w-0 border-border border-t p-4 lg:border-t-0 lg:border-l"
    >
      <ActivityLog computerId={BOT} />
    </aside>
  );
}

function Page() {
  const messages = state === "running" ? running : done;
  return (
    <main
      className={
        scrolling
          ? "flex h-svh bg-background text-foreground"
          : "grid bg-background text-foreground lg:grid-cols-[minmax(0,1fr)_400px]"
      }
      data-state={state}
    >
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="/api/copilotkit">
          <ComputerTools />
          {scrolling && <ProjectForm />}
          <section
            aria-label="Conversation"
            className="flex min-w-0 flex-1 flex-col"
          >
            <ChatTranscript
              conversationId="work"
              busy={state === "running"}
              messages={messages}
              restoring={false}
            />
          </section>
          {!scrolling && <SideRail messages={messages} />}
        </CopilotKitProvider>
      </QueryClientProvider>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
