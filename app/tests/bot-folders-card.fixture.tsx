import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BotAdminSidebar } from "@/components/bot-admin/bot-admin-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  BOT_FOLDERS_CALLS,
  type BotFoldersCall,
} from "./bot-folders-card.calls";
import { answerBotsList } from "./bots-api";

/**
 * `manage_bot_folders`' card in a real conversation, beside Bot admin's own sidebar showing the
 * folders as the scene leaves them, for bot-folders-card-layout.test.tsx to load in a browser. This
 * page plays the server.
 */
setCurrentOrganization("default");

const ORGANIZATION = "/api/v2/organizations/default";
const at = "2026-12-16T09:00:00.000Z";

const folder = (
  id: string,
  space: string,
  parentId: string | null,
  name: string,
  botCount: number,
) => ({
  id,
  space,
  parentId,
  name,
  botCount,
  canEdit: true,
  createdAt: at,
  updatedAt: at,
});

/** The folders as the scene's changes leave them. */
const FOLDERS = [
  folder("bfd-company", "library", null, "Company", 1),
  folder("bfd-sales", "library", "bfd-company", "Sales", 1),
  folder("bfd-experiments", "mine", null, "Experiments", 1),
  folder("bfd-archive", "mine", null, "Archive", 2),
  folder("bfd-q3", "mine", "bfd-archive", "Q3 drafts", 0),
];

const BOTS = [
  { id: "bot-coach", name: "Pipeline Coach", mine: true },
  { id: "bot-handbook", name: "Handbook", mine: false },
  { id: "bot-draft", name: "Draft Writer", mine: true },
  { id: "bot-notes", name: "Meeting Notes", mine: true },
  { id: "bot-ledger", name: "Ledger", mine: true },
  { id: "bot-research", name: "Research Desk", mine: true },
  { id: "bot-team", name: "Teammate Bot", mine: false },
].map((bot) => ({
  ...bot,
  title: "",
  roleDescription: "",
  avatarSeed: bot.id,
  visibility: bot.mine ? ("private" as const) : ("public" as const),
}));

const PLACES = [
  { botId: "bot-coach", space: "library", folderId: "bfd-sales" },
  { botId: "bot-handbook", space: "library", folderId: null },
  { botId: "bot-draft", space: "mine", folderId: "bfd-experiments" },
  { botId: "bot-notes", space: "mine", folderId: "bfd-archive" },
  { botId: "bot-ledger", space: "mine", folderId: "bfd-archive" },
].map((place) => {
  const bot = BOTS.find((one) => one.id === place.botId);
  return { ...place, name: bot?.name ?? "", avatarSeed: place.botId };
});

function answer(path: string): unknown {
  if (path === DEPLOYMENT_PATH) return { ...deploymentBody(), botAdmin: true };
  if (path === `${ORGANIZATION}/bot-folders`)
    return { folders: FOLDERS, canAddToLibrary: true, nextCursor: null };
  if (path === `${ORGANIZATION}/bot-places`)
    return { places: PLACES, nextCursor: null };
  return undefined;
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, { requests: [] });
  if (approvals) return approvals;
  const bots = answerBotsList(url.href, init, { visible: BOTS });
  if (bots) return bots;
  const body = answer(path);
  return body === undefined
    ? Response.json({ detail: "Not found." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

function turn(call: BotFoldersCall): Message[] {
  return [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    {
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    },
  ];
}

function Page() {
  return (
    <div className="flex h-svh overflow-hidden bg-background text-foreground">
      <aside className="hidden w-64 shrink-0 overflow-y-auto border-border border-r bg-sidebar text-sidebar-foreground md:block">
        <BotAdminSidebar
          currentBotId="bot-coach"
          onHome={() => {}}
          onNewBot={() => {}}
          onPickBot={() => {}}
        />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <ChatTranscript
          busy={false}
          messages={BOT_FOLDERS_CALLS.flatMap(turn)}
          restoring={false}
        />
      </main>
    </div>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <Page />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
