import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation with the interface a Bot drew for "Find me the top 10 Hacker News stories and build
 * me an interactive visual", its Table's cells written as the Bot wrote them: markdown links, with
 * the addresses in angle brackets. A page of its own for a2ui-table-links.test.tsx to bundle and load
 * in a real browser. The interface arrives the way the runtime delivers it, as a
 * `generative-ui-surface` activity, and CopilotKit's renderer draws it from OpenBot's catalog.
 */
const THREAD = "thread-a2ui-table-links";
const SURFACE = "hn-top10-dec4";

type Component = Record<string, unknown> & { id: string; component: string };

const story = (title: string, url: string, id: number) =>
  `[${title}](<${url}>) · [discuss](<https://news.ycombinator.com/item?id=${id}>)`;

const COMPONENTS: Component[] = [
  {
    id: "root",
    component: "Column",
    children: ["heading", "stories", "notes"],
  },
  {
    id: "heading",
    component: "Text",
    text: "Top 10 on Hacker News",
    size: "lg",
    strong: true,
  },
  {
    id: "stories",
    component: "Table",
    caption: "Top stories",
    columns: [{ label: "#", align: "end" }, "Story", "Points", "Notes"],
    rows: [
      [
        1,
        story(
          "Claude still falls for old jailbreak exploits",
          "https://spectrum.ieee.org/claude-jailbreak",
          50764475,
        ),
        412,
        "Ask HN thread",
      ],
      [
        2,
        story(
          "A guide to parsers (beta)",
          "https://docs.example.com/guide_(beta)",
          50764476,
        ),
        388,
        "**Hot** in `rust` circles",
      ],
      [
        3,
        "1. Not a list, just words",
        201,
        "[a trap](javascript:alert(1)) and https://example.com/bare",
      ],
    ],
  },
  { id: "notes", component: "Table", children: ["notes-row"] },
  { id: "notes-row", component: "TableRow", children: ["note-cell"] },
  {
    id: "note-cell",
    component: "TableCell",
    text: "Source: [Hacker News](https://news.ycombinator.com/)",
  },
];

const messages: Message[] = [
  {
    id: "u1",
    role: "user",
    content:
      "Find me the top 10 Hacker News stories and build me an interactive visual.",
  },
  {
    id: `activity-${SURFACE}`,
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId: SURFACE,
      target: "chat",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      rejected: [],
      operations: [
        {
          version: "1.0",
          createSurface: { surfaceId: SURFACE, catalogId: OPENBOT_UI.id },
        },
        {
          version: "1.0",
          updateComponents: { surfaceId: SURFACE, components: COMPONENTS },
        },
      ],
    },
  },
];

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="/api/copilotkit"
        {...generativeUiProviderOptions(true)}
      >
        <CopilotChatConfigurationProvider agentId="default" threadId={THREAD}>
          <TooltipProvider>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                height: "100vh",
              }}
            >
              <ChatTranscript messages={messages} restoring={false} />
            </div>
          </TooltipProvider>
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
