import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { frameFiring } from "@openbot/shared/routine-firing";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A routine's conversation as it is opened again, for transcript-table-end.test.tsx to bundle and
 * load in a real browser: the shape of a daily briefing that ended in screens of empty space.
 *
 * Each earlier firing's answer is a long table, one row per meeting, each row linking the meeting's
 * deck in Google Slides and its notes in Google Docs. The newest firing has not answered yet: its
 * work is one folded row, the last thing in the conversation, its command still waiting.
 *
 * `?theme=dark` draws it in the dark theme.
 */
if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

/** As many as the test counts links for. */
const MEETINGS = 40;

const INSTRUCTION =
  "Brief tomorrow's customer calls: one row per meeting, with the deck and the notes.";

const TABLE = [
  "| Time | Company | Deck | Notes | Next steps |",
  "| --- | --- | --- | --- | --- |",
  ...Array.from(
    { length: MEETINGS },
    (_, row) =>
      `| ${9 + Math.floor(row / 4)}:${(row % 4) * 15 || "00"} | Company ${row + 1} | [Deck ${row + 1}](https://docs.google.com/presentation/d/deck-${row + 1}/edit) | [Notes ${row + 1}](https://docs.google.com/document/d/notes-${row + 1}/edit) | Send the proposal and book the follow-up for the week after. |`,
  ),
].join("\n");

const ANSWER = `## Tomorrow's calls\n\n${TABLE}\n\nEverything else is unchanged since this morning.`;

function call(
  id: string,
  name: string,
  args: unknown,
  result?: unknown,
): Message[] {
  return [
    {
      id: `${id}-call`,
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
            id: `${id}-result`,
            role: "tool" as const,
            toolCallId: id,
            content: JSON.stringify(result),
          },
        ]),
  ];
}

const MESSAGES: Message[] = [
  // Three earlier briefings, so the conversation runs past the window at any size.
  ...[1, 2, 3].flatMap((day): Message[] => [
    { id: `firing-${day}`, role: "user", content: frameFiring(INSTRUCTION) },
    { id: `briefing-${day}`, role: "assistant", content: ANSWER },
  ]),
  { id: "firing-newest", role: "user", content: frameFiring(INSTRUCTION) },
  ...call(
    "calendar",
    "mcp__composio-googlecalendar__GOOGLECALENDAR_EVENTS_LIST",
    { timeMin: "tomorrow" },
    { items: [] },
  ),
  ...call(
    "slides",
    "mcp__composio-googleslides__GOOGLESLIDES_PRESENTATIONS_GET",
    { presentationId: "deck-1" },
    { ok: true },
  ),
  ...call("command", "computer_run_command", { command: "ls reports" }),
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
              messages={MESSAGES}
              restoring={false}
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
