import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { showInChat } from "@/lib/channels/show-in-chat";
import { readableTurns, withOlderPage } from "@/lib/copilot/thread-messages";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A long conversation, for long-conversation-browser.test.tsx to bundle and load in a real browser:
 * `?total=` messages stored (1,000 by default), the newest 100 held as the conversation opens, and
 * each older page of 100 read as the transcript asks for it (`older`), after `?delay=` ms (600 by
 * default). `?fail=1` has the first older page fail. The page counts its reads on `window.olderReads`.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
if (search.has("redesign")) {
  document.documentElement.dataset.redesign = "";
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
}
const total = Number(search.get("total") ?? "1000");
const delay = Number(search.get("delay") ?? "600");
let failNext = search.get("fail") === "1";
const PAGE = 100;

/** A working conversation: questions, answers of a few lines, now and then a longer one. */
const stored = readableTurns(
  Array.from({ length: total }, (_, index) =>
    index % 2 === 0
      ? {
          id: `m${index}`,
          role: "user",
          content: `Question ${index}: what changed in the numbers this week?`,
        }
      : {
          id: `m${index}`,
          role: "assistant",
          content:
            index % 7 === 1
              ? `Answer ${index}. Here is what I found.\n\n- Revenue is up 4% on last week.\n- Two invoices are still open.\n- The forecast holds.`
              : `Answer ${index}. The numbers held steady this week.`,
        },
  ),
).messages;

declare global {
  interface Window {
    olderReads: number;
    /** A test measuring a loading page can answer once the reader has stopped scrolling. */
    waitForOlder?: () => Promise<void>;
    showGroupLink: () => void;
    /** With `?notice=1`: show or take away the notice under the transcript. */
    showNotice: (shown: boolean) => void;
  }
}
window.olderReads = 0;
window.showNotice = () => {};
window.showGroupLink = () =>
  showInChat("group-long", {
    messageId: null,
    url: "https://example.test/errands",
  });

/*
 * `?notice=1`: a notice line under the transcript, as the conversation's column draws one above its
 * box (a history notice, a model notice): shown as it opens, and taken away or put back by the test.
 */
const withNotice = search.get("notice") === "1";

function Notice() {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    window.showNotice = setShown;
  }, []);
  // Its height inline, so it is the same before the stylesheet goes in and after.
  return shown ? (
    <p role="status" style={{ height: 27, margin: 0 }}>
      Couldn’t load voice calls. Try again in a moment.
    </p>
  ) : null;
}

/*
 * `?opening=late`: the conversation opens as one whose store is slow does. Its history placeholder
 * comes down with nothing read yet (the opening's read gave up at its deadline), and the newest page
 * arrives a moment later, from the read after it.
 */
const late = search.get("opening") === "late";
const LATE_MS = 400;

function Conversation() {
  const [held, setHeld] = useState<Message[]>(() =>
    late ? [] : stored.slice(-PAGE),
  );
  const [restoring, setRestoring] = useState(late);
  useEffect(() => {
    if (!late) return;
    const placeholderDown = setTimeout(() => setRestoring(false), LATE_MS);
    const pageIn = setTimeout(() => setHeld(stored.slice(-PAGE)), 2 * LATE_MS);
    return () => {
      clearTimeout(placeholderDown);
      clearTimeout(pageIn);
    };
  }, []);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const more = held.length < stored.length;
  const load = () => {
    if (reading || !more) return;
    setReading(true);
    setFailed(false);
    window.olderReads += 1;
    const arrive = () => {
      setReading(false);
      if (failNext) {
        failNext = false;
        setFailed(true);
        return;
      }
      setHeld((now) => {
        const from = Math.max(0, stored.length - now.length - PAGE);
        return withOlderPage(
          now,
          stored.slice(from, stored.length - now.length),
        );
      });
    };
    if (window.waitForOlder) void window.waitForOlder().then(arrive);
    else setTimeout(arrive, delay);
  };
  const transcript = (
    <ChatTranscript
      busy={false}
      messages={held}
      threadId={search.has("reactions") ? "thread-long" : undefined}
      restoring={restoring}
      {...(more && held.length > 0
        ? {
            older: {
              reading,
              failed,
              before: held[0]?.id ?? "",
              load,
            },
          }
        : {})}
    />
  );
  // As the conversation lays it out: the transcript takes what the column under it leaves.
  return withNotice ? (
    <>
      <div className="flex min-h-0 flex-1">{transcript}</div>
      <Notice />
    </>
  ) : (
    transcript
  );
}

/* `?screen=group`: a group conversation instead, read from the API the test plays. */
const group = search.get("screen") === "group";

/*
 * `?readThrough=<line>`: the person last read the group when line <line> was the newest, so every
 * line after it is unread. The roster says so, as the server's list does, and opening the group
 * marks it read, as its route does.
 */
const readThrough = search.get("readThrough");
const lineTime = (index: number) =>
  new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString();
if (readThrough !== null)
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "group-long",
            name: "Errand Helper",
            agentIds: ["errands"],
            threadId: "group-long-thread",
            active: true,
            lastMessageAt: lineTime(999),
            lastMessage: "Line 999. The errands are booked for Thursday.",
            lastMessageAgentId: "errands",
            createdAt: lineTime(0),
            pinned: false,
            lastReadAt: lineTime(Number(readThrough)),
            group: true,
          } as unknown as ChannelSummary,
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });

/** A group as its route draws it: opening it marks it read. */
function Group() {
  useMarkOpenChannelRead("group-long");
  return <GroupChat channelId="group-long" />;
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      {group ? <Group /> : <Conversation />}
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
