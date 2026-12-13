import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { TURN } from "./answer-after-steps.replay";
import {
  approvalInboxResponse,
  CONVERSATION_GRANTS_PATH,
} from "./approvals-api";

/**
 * A conversation of two turns, the second ending on a long answer after folded steps, with every
 * card the conversation screen draws over its composer: the actions allowed in it and the offer to
 * turn on notifications. As a page of its own for conversation-banners-layout.test.tsx to bundle
 * and load in a real browser.
 *
 * The allowed actions arrive a moment after the transcript is drawn, as they do from the server, so
 * the cards over the composer appear under a conversation already standing at its end.
 *
 * `?theme=dark` draws it in the dark theme.
 */
setCurrentOrganization("default");

if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

/** The last words of the Bot's answer: what must never sit under a card. */
export const LAST_LINE = "Reply here and I'll send the summary to the team.";

const FIRST: Message[] = [
  { id: "first-ask", role: "user", content: "What's on my calendar today?" },
  {
    id: "first-answer",
    role: "assistant",
    content:
      "Three meetings: standup at 9, design review at 11, and a 1:1 at 3.",
  },
];

const LONG_ANSWER = [
  "Here is everything the receipts add up to, and what I checked on the way.",
  "The three amounts are 12.50, 7.25 and 3.10. Added together they come to 22.85. I checked the sum twice, once by hand and once by grouping the cents, and both came to the same total.",
  "The skill's script was not in the workspace, so the total above is my own arithmetic rather than the script's output. If you add the script to the skill, I can run it and show you exactly what it prints.",
  "Nothing was sent anywhere and nothing was changed on the computer: every step was a read or a search.",
  LAST_LINE,
].join("\n\n");

const SO_FAR: Message[] = [
  ...FIRST,
  ...TURN,
  { id: "answer", role: "assistant", content: LONG_ANSWER },
];

/** The same conversation before its last line was said, for a turn that ends on a short answer. */
const EARLIER: Message[] = [
  ...FIRST,
  ...TURN,
  {
    id: "long-answer",
    role: "assistant",
    content: LONG_ANSWER.replace(LAST_LINE, "Tell me if you want it sent."),
  },
];
const NEXT_ASK = "Send that to the team.";
const SHORT_ANSWER = `Sent the total and the note about the script to #design.\n\n${LAST_LINE}`;

const grant = (id: string, toolRef: string, scope: string) => ({
  id,
  threadId: "thread-1",
  botId: "assistant",
  toolRef,
  effect: "write",
  scope,
  kind: "sending",
  createdAt: "2026-12-02T10:00:00.000Z",
});
const GRANTED = [
  grant("grant-slack", "composio-slack/SLACK_SEND_MESSAGE", "composio-slack"),
  grant("grant-gmail", "composio-gmail/GMAIL_SEND_EMAIL", "composio-gmail"),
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
  if (url.pathname === CONVERSATION_GRANTS_PATH) {
    // A moment after the transcript, as from a real server; live, once the turn is over, as when
    // the person allows an action for the conversation after reading the answer.
    await new Promise((resolve) => setTimeout(resolve, 600));
    while (live && !("turnOver" in document.documentElement.dataset))
      await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 300));
    return Response.json({ conversationGrants: GRANTED, nextCursor: null });
  }
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

/**
 * `?live=first`: the conversation as a person has it while they use it. It opens with nothing said,
 * the person sends the first message (the offer to turn on notifications comes in with it), the Bot
 * works through its steps and writes its answer a few words at a time, and the turn ends.
 * `?live=next`: it opens on the conversation so far, and the person's next message gets a short
 * answer, one that fits under it in the view. Either way `data-turn-over` on the page says when the
 * turn is over, and the allowed actions arrive after it. `?live=reading`: opened from its history,
 * and the allowed actions arrive once the test, having scrolled back a little as a reader does, sets
 * `data-turn-over` itself. Without `live`, the conversation is opened from its history, already over.
 */
const live = new URLSearchParams(location.search).get("live") as
  | "first"
  | "next"
  | "reading"
  | null;

function Conversation() {
  const [shown, setShown] = useState<{ messages: Message[]; busy: boolean }>(
    () =>
      live === "first"
        ? { messages: [], busy: false }
        : live === "next"
          ? { messages: EARLIER, busy: false }
          : { messages: SO_FAR, busy: false },
  );
  useEffect(() => {
    if (live !== "first" && live !== "next") return;
    let stopped = false;
    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const before = live === "first" ? [] : EARLIER;
    const sent: Message[] =
      live === "first"
        ? [...FIRST, ...TURN]
        : [{ id: "next-ask", role: "user", content: NEXT_ASK }];
    const answer = live === "first" ? LONG_ANSWER : SHORT_ANSWER;
    void (async () => {
      await wait(300);
      // The person's message, then each of the Bot's steps.
      for (let at = 1; at <= sent.length && !stopped; at++) {
        setShown({ messages: [...before, ...sent.slice(0, at)], busy: true });
        await wait(60);
      }
      // The answer, a few words at a time.
      const words = answer.split(" ");
      const said = (content: string): Message => ({
        id: "answer",
        role: "assistant",
        content,
      });
      for (let at = 4; at <= words.length + 3 && !stopped; at += 4) {
        setShown({
          messages: [...before, ...sent, said(words.slice(0, at).join(" "))],
          busy: true,
        });
        await wait(40);
      }
      setShown({ messages: [...before, ...sent, said(answer)], busy: false });
      await wait(100);
      document.documentElement.dataset.turnOver = "";
    })();
    return () => {
      stopped = true;
    };
  }, []);
  return (
    <ConversationView
      busy={shown.busy}
      channelId="channel-1"
      threadId="thread-1"
      messages={shown.messages}
      notice={<ConversationAllowances threadId="thread-1" />}
      onSubmit={async () => {}}
    />
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <ComputerTools />
        <CodingTools />
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <Conversation />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
