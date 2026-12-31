import { Link } from "@tanstack/react-router";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronDown, IconChevronLeft } from "@/components/icons";
import type { AgentChannel } from "@/lib/channels/queries";
import { useMainChats } from "@/lib/deployment/queries";
import { chatPlaceOf } from "./use-main-chat-view";

/**
 * The top of a Bot's main chat and of its subthreads, in the redesign, in place of the conversation's
 * avatar and name.
 *
 * - The main chat is named "Chat with {Bot}" for a screen reader; what shows is the Bot's 21px orb and
 *   its name, a button to its settings ("{Bot} settings").
 * - A subthread shows "Back to {Bot}", the way to its main chat, then its own title.
 *
 * The handoff's `#pageHeading`: 15px at weight 610 on a 22.5px line. Null anywhere else, where the
 * screen draws its own heading as before.
 */
export function MainChatHeading({
  channel,
  bot,
}: {
  channel: AgentChannel;
  bot: { id: string; name: string; seed: string } | undefined;
}) {
  const on = useMainChats();
  const place = on ? chatPlaceOf(channel) : null;
  if (!place || !bot) return null;
  if (place.kind === "main")
    return (
      <h1
        aria-label={`Chat with ${bot.name}`}
        className="min-w-0 text-[15px]/[22.5px] font-[610]"
        data-slot="main-chat-heading"
        id="pageHeading"
        tabIndex={-1}
      >
        <Link
          aria-label={`${bot.name} settings`}
          className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-muted"
          params={{ agentId: bot.id }}
          to="/bots/$agentId/settings"
        >
          <BotOrb name={bot.name} seed={bot.seed} size={21} />
          <bdi className="min-w-0 truncate">{bot.name}</bdi>
          <IconChevronDown
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </Link>
      </h1>
    );
  return (
    <div
      className="flex min-w-0 items-center gap-1"
      data-slot="main-chat-heading"
    >
      {channel.originConversationId ? (
        <Link
          aria-label={`Back to ${bot.name}`}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-muted-foreground text-sm hover:bg-muted"
          params={{ channelId: channel.originConversationId }}
          to="/channel/$channelId"
        >
          <IconChevronLeft aria-hidden className="size-4" />
          <BotOrb name={bot.name} seed={bot.seed} size={21} />
        </Link>
      ) : null}
      <h1
        className="min-w-0 truncate text-[15px]/[22.5px] font-[610]"
        id="pageHeading"
        tabIndex={-1}
      >
        {channel.name}
      </h1>
    </div>
  );
}
