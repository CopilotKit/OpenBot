import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ArtifactMarkdown } from "@/components/artifacts/kinds/markdown";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { A2UIMarkdown } from "@/lib/copilot/a2ui-markdown";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A Bot's table, as a page of its own for table-export-browser.test.tsx to bundle and load in a
 * browser.
 *
 *   ?surface=transcript   the reply in a conversation, as a person sees it
 *   ?surface=ours         the reply's markdown with OpenBot's table
 *   ?surface=streamdown   the same markdown with Streamdown's own table, to compare the look with,
 *                         drawn in OpenBot's look by the styles a conversation's reply once laid
 *                         over it (`OPENBOT_LOOK`), which now live in OpenBot's table itself
 *   ?surface=gallery      the markdown in a card's text, as a Bot's card draws it
 *   ?surface=a2ui         the markdown in an interface a Bot generates
 *   ?surface=readonly     the reply in a conversation drawn read-only (its stored copy)
 *   ?surface=sheet        the markdown as a document, in the details sheet of a narrow window
 *   ?reply=wrapping       a table with one cell that wraps to many lines, rather than links
 *   ?reply=app-links      a table with a link to a page of the app (`/routines`) and a full address
 *   ?theme=dark           the dark theme
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const surface = params.get("surface") ?? "transcript";

const LINKS = [
  "Here are the links.",
  "",
  "| Item | Link |",
  "|---|---|",
  "| Release | [OpenBot release notes](https://github.com/CopilotKit/OpenBot/releases/tag/v1.2.0-rc.4) |",
  "| Guide | See [the guide](<https://docs.example.com/guide_(beta)>) first |",
  "| Plan | [Q3 plan](https://docs.google.com/document/d/q3-plan) |",
  "| Plain | no link here |",
].join("\n");

const WRAPPING = [
  "Here is who works where.",
  "",
  "| Company | Employees | People |",
  "|---|---|---|",
  "| Northwind | 200 in your team's | Ada Lovelace (founder), Grace Hopper (engineering), Alan Turing (research), Katherine Johnson (flight), Edsger Dijkstra (platform), Barbara Liskov (systems), Donald Knuth (typesetting), Frances Allen (compilers), John Backus (languages), Margaret Hamilton (software), Ken Thompson (operating systems), Radia Perlman (networking), Leslie Lamport (distributed systems), Tim Berners-Lee (the web) |",
  "| Fabrikam | 12 | Linus Pauling |",
].join("\n");

/** A link to a page of the app beside the same page's full address on OpenBot Cloud. */
const APP_LINKS = [
  "Here are your routines.",
  "",
  "| Where | Link |",
  "|---|---|",
  "| In the app | [Routines](/routines) |",
  "| On the web | [Routines on the web](https://my.open.bot/routines) |",
  "| Plain | no link here |",
].join("\n");

const REPLY =
  params.get("reply") === "wrapping"
    ? WRAPPING
    : params.get("reply") === "app-links"
      ? APP_LINKS
      : LINKS;

const messages: Message[] = [
  { id: "u1", role: "user", content: "A table, please." },
  { id: "a1", role: "assistant", content: REPLY },
];

/** Streamdown's own table: every component of ours but the table and its heading row. */
const { table: _ours, thead: _oursHead, ...withoutTable } = markdownComponents;

/*
 * OpenBot's look, laid over Streamdown's table as a conversation's reply used to lay it (styles.css,
 * `[data-reply-prose]`, before the look moved into lib/markdown-table.tsx): no box, no fill, flush
 * edges, figures in even widths, headings that wrap, cells at the top of their row, and full screen a
 * line under the heading row as the table has inline, on the view's own ground so the rows scroll
 * under it. Inline and full screen, so the comparison finds any other difference.
 */
const OPENBOT_LOOK = `
  [data-streamdown="table-wrapper"] { min-width: 0; gap: 0; border: 0; background: transparent; padding: 0; }
  [data-streamdown="table-wrapper"] > div:has(> table) { border: 0; border-radius: 0; background: transparent; }
  [data-streamdown="table-header"] { background: transparent; }
  [data-streamdown="table-fullscreen"] [data-streamdown="table-header"] { border-bottom: 1px solid var(--color-border); }
  [data-streamdown="table-fullscreen"] [data-streamdown="table-header"] th { background: var(--background); background-clip: padding-box; }
  [data-streamdown="table"] { font-variant-numeric: tabular-nums; border: 0; }
  [data-streamdown="table"] :is(th, td):first-child { padding-inline-start: 0; }
  [data-streamdown="table"] :is(th, td):last-child { padding-inline-end: 0; }
  [data-streamdown="table"] th { white-space: normal; vertical-align: bottom; }
  [data-streamdown="table-wrapper"]:not([data-streamdown="table-fullscreen"] *) > div:has(> table) th { padding-block-start: 0.125rem; }
  :is([data-streamdown="table-wrapper"], [data-streamdown="table-fullscreen"]) button:has(> svg) { display: inline-grid; min-width: 1.75rem; min-height: 1.75rem; place-items: center; }
  :is([data-streamdown="table-wrapper"], [data-streamdown="table-fullscreen"]) button { border-radius: var(--radius-md); }
  td { vertical-align: top; }
`;

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Surface() {
  if (surface === "transcript")
    return <ChatTranscript messages={messages} restoring={false} />;
  if (surface === "readonly")
    return <ChatTranscript messages={messages} readOnly restoring={false} />;
  if (surface === "sheet")
    return (
      <Sheet open>
        <SheetContent>
          <SheetTitle>Details</SheetTitle>
          <div className="flex-1 min-h-0 overflow-y-auto">
            <ArtifactMarkdown page>{REPLY}</ArtifactMarkdown>
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <div className="mx-auto w-full max-w-xl p-4 text-sm">
      {surface === "streamdown" ? <style>{OPENBOT_LOOK}</style> : null}
      {surface === "gallery" ? (
        <GalleryMarkdown>{REPLY}</GalleryMarkdown>
      ) : surface === "a2ui" ? (
        <A2UIMarkdown text={REPLY} />
      ) : (
        <BotMarkdown
          components={surface === "ours" ? markdownComponents : withoutTable}
          plugins={markdownPlugins}
        >
          {REPLY}
        </BotMarkdown>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <div
            className="flex h-svh flex-col bg-background text-foreground"
            data-surface={surface}
          >
            <Surface />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
