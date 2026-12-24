import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IconArrowUp, IconPlus } from "@/components/icons";
import { BotSwitcher } from "@/components/channels/composer/bot-switcher";
import { MESSAGE_BOX_FRAME } from "@/components/channels/composer/frame";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ModelPick } from "@/lib/models/effort";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ModelCatalogue } from "@/lib/models/queries";
import { channelKeys } from "@/lib/channels/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";

/**
 * The composer of a conversation with its Bot switcher, as a page of its own for
 * composer-bot-switcher-layout.test.tsx to bundle and load in a browser: the compact composer's
 * frame and controls row as composer.tsx draws it, the plus, then the Bot and the model, and the
 * send button at the row's end. The server's answers come from a fetch here, as the API gives them:
 * the person's Bots, and updateConversation answering a change of Bot with the conversation's new
 * Bot, name and thread, which the screen then reads as the conversation.
 *
 * `?long=1` gives the conversation's Bot a long name, as a connected agent's often is.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const long = new URLSearchParams(location.search).get("long") === "1";
const CHANNEL = "conversation-lisbon";
const BOTS = [
  {
    id: "general",
    name: long
      ? "Travel desk for the whole Lisbon office and its partners"
      : "General Assistant",
    title: "Helps with anything",
    avatarSeed: "general",
    systemOwned: true,
  },
  {
    id: "stock-agent",
    name: "Trip Planner",
    title: "Plans trips",
    avatarSeed: "stock-agent",
    mine: true,
  },
  {
    id: "research",
    name: "Research",
    title: "Reads the web",
    avatarSeed: "research",
    mine: true,
  },
];

/** The conversation as the server has it now: a change of Bot moves it to the new Bot's thread. */
let conversation = {
  id: CHANNEL,
  name: BOTS[0].name,
  agentIds: [BOTS[0].id],
  threadId: "thread-1",
  active: true,
};
/** What updateConversation was sent, for the test to read. */
const sent: unknown[] = [];
(window as unknown as { sent: unknown[] }).sent = sent;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (
    path === `/api/v2/organizations/default/conversations/${CHANNEL}` &&
    method === "PATCH"
  ) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { botId: string };
    sent.push(body);
    const bot = BOTS.find((one) => one.id === body.botId);
    if (!bot)
      return Response.json(
        { code: "BOT_NOT_FOUND", detail: "That Bot isn't there any more." },
        { status: 404 },
      );
    conversation = {
      ...conversation,
      name: bot.name,
      agentIds: [bot.id],
      threadId: `thread-${sent.length + 1}`,
    };
    return Response.json({
      id: CHANNEL,
      botIds: conversation.agentIds,
      name: conversation.name,
      threadId: conversation.threadId,
    });
  }
  const bots = answerBotsList(input, init, { visible: BOTS, hidden: [] });
  if (bots) return bots;
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "allowed",
  default: "gpt-6.1-terra",
  choosable: true,
  models: [
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
    { id: "gpt-4.1-mini", label: "GPT-4.1 Mini", vendor: "openai" },
  ],
};

function Composer() {
  // The conversation as the screen reads it: the change's answer is written here (mutations.ts).
  const channel = useQuery({
    queryKey: channelKeys.detail(CHANNEL),
    queryFn: async () => conversation,
    initialData: conversation,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;
  const [pick, setPick] = useState<ModelPick>({
    model: "gpt-6.1-terra",
    effort: null,
  });
  return (
    <div className="flex min-h-svh flex-col justify-end bg-background px-4 pb-24 text-foreground">
      <div className="mx-auto w-full max-w-3xl">
        <form
          className={`flex flex-col px-3 py-3 ${MESSAGE_BOX_FRAME}`}
          data-slot="composer"
        >
          <div className="h-12 text-muted-foreground text-sm">
            What about Sunday?
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1">
              <Button
                aria-label="Attach a file"
                size="icon"
                type="button"
                variant="ghost"
              >
                <IconPlus className="size-5" />
              </Button>
              {/* As channel-chat.tsx hands it to the composer, the Bot and then the model. */}
              <BotSwitcher
                botId={channel.agentIds[0]}
                channelId={channel.id}
                key={channel.threadId}
              />
              <ModelPicker
                catalogue={catalogue}
                onChange={setPick}
                value={pick}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                aria-label="Send"
                className="rounded-full"
                data-slot="composer-send"
                size="icon"
                type="button"
              >
                <IconArrowUp className="size-5" />
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Composer />
      </TooltipProvider>
    </QueryClientProvider>,
  );
