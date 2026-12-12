import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";

/**
 * A turn that reads web pages and a Fireflies meeting too long to show at once, then reads more of
 * each, for read-more-rows-browser.test.ts to bundle and load in a real browser. Drawn as a reopened
 * conversation is, from the messages the server keeps, with the server's notes as it writes them:
 * a part, a range and a search by handle, a search by call id, and one result read back whole.
 *
 * `?theme=dark` draws it in the dark theme.
 */
setCurrentOrganization("default");
if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const FETCH = "mcp__exa__web_fetch_exa";
const TRANSCRIPT = "mcp__fireflies__fireflies_get_transcript";
const PAGE = "res_aaaaaaaaaaaaaaaaaaaaaaaa";
const MEETING = "res_bbbbbbbbbbbbbbbbbbbbbbbb";

const kept = (handle: string, part: number, parts: number, preview = false) =>
  `[OpenBot: this answer is 61,000 characters long (900 lines), more than one result shows, so it is kept whole under handle "${handle}" and comes in ${parts} parts. This is part ${part} of ${parts}: ${preview ? "characters 1 to 8,000 of it are shown here, as a preview." : "characters 29,001 to 58,000."}]`;

const call = (id: string, name: string, args: object): Message => ({
  id: `assistant-${id}`,
  role: "assistant",
  toolCalls: [
    {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});
const result = (id: string, content: string): Message => ({
  id: `result-${id}`,
  role: "tool",
  toolCallId: id,
  content: JSON.stringify(content),
});

const messages: Message[] = [
  {
    id: "asked",
    role: "user",
    content:
      "Brief me on NVIDIA's quarter and what we agreed on the renewal call.",
  },
  call("page", FETCH, { urls: ["https://example.com/nvidia-q3"] }),
  result("page", `NVIDIA's revenue rose.\n${kept(PAGE, 1, 3, true)}`),
  call("meeting", TRANSCRIPT, { transcriptId: "01KBM5H3W2" }),
  result(
    "meeting",
    `[00:00 - 00:05] Dana: Let's start with the renewal.\n${kept(MEETING, 1, 3, true)}`,
  ),
  call("page-2", "recall_earlier_results", {
    handle: PAGE,
    tool: FETCH,
    part: 2,
  }),
  result("page-2", `Data center revenue grew.\n${kept(PAGE, 2, 3)}`),
  call("page-lines", "recall_earlier_results", {
    handle: PAGE,
    tool: FETCH,
    lines: "120-260",
  }),
  result(
    "page-lines",
    `[OpenBot: lines 120 to 260 of the 900 of the answer kept under "${PAGE}" (${FETCH}), numbered.]\n120: Margins held at 75%.`,
  ),
  call("meeting-search", "recall_earlier_results", {
    handle: MEETING,
    tool: TRANSCRIPT,
    search: "owner",
  }),
  result(
    "meeting-search",
    `[OpenBot: 1 of the 640 lines of the answer kept under "${MEETING}" (${TRANSCRIPT}) match "owner".]\n412: [33:10 - 33:14] Mei: I'll own the redlines.`,
  ),
  call("page-search", "recall_earlier_results", {
    call_id: "page",
    search: "guidance",
  }),
  result(
    "page-search",
    `[OpenBot: 1 of the 900 lines of the earlier result of call_id "page" (${FETCH}) match "guidance".]\n512: Guidance raised for Q4.`,
  ),
  call("back", "recall_earlier_results", { call_id: "meeting" }),
  result(
    "back",
    `Result of ${TRANSCRIPT} (call_id "meeting"):\n[00:00 - 00:05] Dana: Let's start with the renewal.`,
  ),
  {
    id: "reply",
    role: "assistant",
    content:
      "Revenue and data center grew, guidance is up, and Mei owns the redlines.",
  },
];

const queryClient = new QueryClient({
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
