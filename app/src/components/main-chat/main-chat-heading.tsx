import { Link } from "@tanstack/react-router";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronDown,
} from "@/components/icons";
import type { AgentChannel } from "@/lib/channels/queries";
import { useMainChats } from "@/lib/deployment/queries";
import { chatPlaceOf } from "./use-main-chat-view";

/*
 * The design's phone layout: up to 820px wide, or 950px wide when no taller than 500px. Written out
 * per class, as Tailwind needs whole class names.
 */

/** `#pageHeading`: 15px at 610 on a 1.5 line, 16px on a 1.3 line on a phone. */
const HEADING =
  "ms-[2px] min-w-0 text-[15px]/[1.5] font-[610] tracking-[-.028em] focus:outline-none max-[820px]:text-[16px]/[1.3] max-[820px]:tracking-[-.02em] [@media(max-width:950px)_and_(max-height:500px)]:text-[16px]/[1.3] [@media(max-width:950px)_and_(max-height:500px)]:tracking-[-.02em]";

/**
 * The top of a Bot's main chat and of its subthreads, in the redesign, in place of the conversation's
 * avatar and name. Null anywhere else, where the screen draws its own heading as before.
 *
 * - A main chat is headed "Chat with {Bot}" for a screen reader. What shows is the Bot's name, a
 *   button to its settings ("{Bot} settings"), with its 21px orb on a phone.
 * - A subthread shows "Back to {Bot}" (the Bot's 18px orb and name; an arrow alone on a phone or a
 *   narrow conversation), an arrow, then the subthread's title as its heading.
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
        className={HEADING}
        data-slot="main-chat-heading"
        id="pageHeading"
        tabIndex={-1}
      >
        <Link
          aria-label={`${bot.name} settings`}
          className="flex h-[34px] max-w-full items-center justify-start gap-[7px] rounded-md px-[7px] font-[610] hover:bg-muted max-[820px]:min-h-11 max-[820px]:min-w-11 max-[820px]:gap-2 max-[820px]:px-[5px] max-[820px]:text-[16px] max-[820px]:font-[590] max-[820px]:tracking-[-.022em] [@media(max-width:950px)_and_(max-height:500px)]:min-h-11 [@media(max-width:950px)_and_(max-height:500px)]:gap-2 [@media(max-width:950px)_and_(max-height:500px)]:px-[5px] [@media(max-width:950px)_and_(max-height:500px)]:text-[16px] [@media(max-width:950px)_and_(max-height:500px)]:font-[590]"
          params={{ agentId: bot.id }}
          title="Bot settings"
          to="/bots/$agentId/settings"
        >
          {/* Beside the Bot list the orb is already there; on a phone it is the only one. */}
          <span className="hidden shrink-0 max-[820px]:inline-flex [@media(max-width:950px)_and_(max-height:500px)]:inline-flex">
            <BotOrb name={bot.name} seed={bot.seed} size={21} />
          </span>
          <span className="min-w-0 truncate">
            <bdi>{bot.name}</bdi>
          </span>
          <IconChevronDown
            aria-hidden
            className="size-3.5 shrink-0 text-soft"
          />
        </Link>
      </h1>
    );
  const title = channel.name;
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-[5px]"
      data-slot="main-chat-heading"
    >
      {channel.originConversationId ? (
        <>
          <Link
            aria-label={`Back to ${bot.name}`}
            className="inline-flex h-8 min-w-8 max-w-[38%] flex-[0_1_auto] items-center gap-1.5 rounded-md ps-1.5 pe-2 text-[13px] font-[520] text-foreground hover:bg-muted @max-[735px]/conversation-header:gap-0 max-[820px]:min-h-11 max-[820px]:min-w-11 max-[820px]:justify-center max-[820px]:gap-0 max-[820px]:p-0 [@media(max-width:950px)_and_(max-height:500px)]:min-h-11 [@media(max-width:950px)_and_(max-height:500px)]:min-w-11 [@media(max-width:950px)_and_(max-height:500px)]:p-0"
            params={{ channelId: channel.originConversationId }}
            title={`Back to ${bot.name}`}
            to="/channel/$channelId"
          >
            {/* An arrow where there is no room for the orb and name. */}
            <IconArrowLeft
              aria-hidden
              className="hidden size-4 text-muted-foreground @max-[735px]/conversation-header:block max-[820px]:block max-[820px]:size-5 [@media(max-width:950px)_and_(max-height:500px)]:block"
            />
            <span className="inline-flex shrink-0 @max-[735px]/conversation-header:hidden max-[820px]:hidden [@media(max-width:950px)_and_(max-height:500px)]:hidden">
              <BotOrb name={bot.name} seed={bot.seed} size={18} />
            </span>
            <span className="min-w-0 truncate max-[820px]:hidden [@media(max-width:950px)_and_(max-height:500px)]:hidden">
              <bdi>{bot.name}</bdi>
            </span>
          </Link>
          <span
            aria-hidden
            className="inline-flex shrink-0 max-[820px]:hidden [@media(max-width:950px)_and_(max-height:500px)]:hidden"
          >
            <IconArrowRight className="size-3.5 text-soft" />
          </span>
        </>
      ) : null}
      <h1
        aria-label={title}
        className={HEADING}
        data-slot="subthread-heading"
        id="pageHeading"
        tabIndex={-1}
      >
        <span className="block truncate" title={title}>
          {title}
        </span>
      </h1>
    </div>
  );
}
