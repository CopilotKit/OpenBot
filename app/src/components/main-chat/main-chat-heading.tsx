import { CHECKS_SAID } from "@openbot/shared/coordinator";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  BOT_SETTINGS_PANEL,
  openBotSettings,
} from "@/components/bot-settings/open-bot-settings";
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronDown,
} from "@/components/icons";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { subthreadTitle } from "@/lib/channels/label";
import type { AgentChannel } from "@/lib/channels/queries";
import { useTitledChannel } from "@/lib/channels/use-titled-channel";
import { useMainChats } from "@/lib/deployment/queries";
import { COORDINATOR_WORDS } from "@/lib/inbox/design-words";
import { BACK_TYPE, BOT_DETAILS_TYPE, HEADING_TYPE } from "./type";
import { chatPlaceOf } from "./use-main-chat-view";

/** `#pageHeading`. */
const HEADING = `ms-[2px] min-w-0 focus:outline-none ${HEADING_TYPE}`;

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
  /**
   * The Bot as `Listed.shown` names it. `finish`: the one the Bot saved, so its orb here is the one
   * it has everywhere. `checks`: the coordinator's Bot in the new design, headed as the checks across
   * Bots, whose settings are Checks across Bots and whose subthreads go back to the Inbox.
   */
  bot:
    | {
        id: string;
        name: string;
        seed: string | null;
        finish: string | null;
        checks?: boolean;
      }
    | undefined;
}) {
  const on = useMainChats();
  const panel = useSidePanelIfAny();
  // Its title as the list names it, or as the read itself says on a direct visit.
  const titled = useTitledChannel(channel) ?? channel;
  const place = on ? chatPlaceOf(channel) : null;
  if (!place || !bot) return null;
  if (bot.checks) return <ChecksHeading channel={channel} title={titled} />;
  if (place.kind === "main") {
    const look = `flex h-[34px] max-w-full items-center justify-start gap-[7px] rounded-md px-[7px] hover:bg-muted phone:min-h-11 phone:min-w-11 phone:gap-2 phone:px-[5px] ${BOT_DETAILS_TYPE}`;
    const face = (
      <>
        {/* Beside the Bot list the orb is already there; on a phone it is the only one. */}
        <span className="hidden shrink-0 phone:inline-flex">
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.seed}
            size={21}
          />
        </span>
        {/* On a narrow phone it may take two lines before it is cut (conversation-head.css). */}
        {/* The name the head keeps room for before it folds a control (head-fold.tsx). */}
        <span
          className="min-w-0 truncate"
          data-head-title=""
          data-slot="main-chat-bot-name"
        >
          <bdi>{bot.name}</bdi>
        </span>
        <IconChevronDown aria-hidden className="size-3.5 shrink-0 text-soft" />
      </>
    );
    const settingsOpen =
      panel?.current?.name === BOT_SETTINGS_PANEL &&
      panel.current.bot === bot.id;
    return (
      <h1
        aria-label={`Chat with ${bot.name}`}
        className={HEADING}
        data-slot="main-chat-heading"
        id="pageHeading"
        tabIndex={-1}
      >
        {panel ? (
          // The design's Bot settings: the panel beside this chat, as the rail's sliders open it.
          <button
            aria-expanded={settingsOpen}
            aria-label={`${bot.name} settings`}
            className={look}
            onClick={() =>
              openBotSettings(panel, { botId: bot.id, chatId: channel.id })
            }
            title="Bot settings"
            type="button"
          >
            {face}
          </button>
        ) : (
          // Drawn outside the new design's frame: the Bot's settings page, as before.
          <Link
            aria-label={`${bot.name} settings`}
            className={look}
            params={{ agentId: bot.id }}
            title="Bot settings"
            to="/bots/$agentId/settings"
          >
            {face}
          </Link>
        )}
      </h1>
    );
  }
  const origin = channel.originConversationId;
  return (
    <SubthreadHeading
      back={
        origin ? (
          <Link
            aria-label={`Back to ${bot.name}`}
            className={BACK}
            // A phone's swipe in from the left edge goes where this goes (lib/phone/edge-back.ts).
            data-phone-back=""
            params={{ channelId: origin }}
            title={`Back to ${bot.name}`}
            to="/channel/$channelId"
          >
            <BackFace bot={bot} />
          </Link>
        ) : null
      }
      title={subthreadTitle(titled)}
    />
  );
}

/**
 * A conversation the checks across Bots run, in the new design: no Bot heads it. Its main chat (an
 * old link to it) is headed "Checks across Bots", going to their settings; a subthread, a finding they
 * work on, goes Back to the Inbox, where what they found is. Never the Bot's own name or settings.
 */
function ChecksHeading({
  channel,
  title,
}: {
  channel: AgentChannel;
  title: AgentChannel;
}) {
  if (channel.main === true)
    return (
      <h1
        className={HEADING}
        data-slot="main-chat-heading"
        id="pageHeading"
        tabIndex={-1}
      >
        <Link
          className={`flex h-[34px] max-w-full items-center rounded-md px-[7px] hover:bg-muted phone:min-h-11 ${BOT_DETAILS_TYPE}`}
          to={COORDINATOR_WORDS.openPath}
        >
          <span className="min-w-0 truncate" data-head-title="">
            {CHECKS_SAID.from}
          </span>
        </Link>
      </h1>
    );
  return (
    <SubthreadHeading
      back={
        <Link
          aria-label={CHECKS_SAID.back}
          className={BACK}
          data-phone-back=""
          title={CHECKS_SAID.back}
          to={CHECKS_SAID.backPath}
        >
          <IconArrowLeft
            aria-hidden
            className="size-4 text-muted-foreground phone:size-5"
          />
          <span className="min-w-0 truncate phone:hidden">Inbox</span>
        </Link>
      }
      title={subthreadTitle(title)}
    />
  );
}

/**
 * `#backMain`: the quiet 32px button, its Bot's 18px orb and name; an arrow alone where it's narrow.
 * It keeps its whole width up to the design's 38% of the heading, and the title beside it gives way
 * first: shrinking both by their widths cut a short Bot name ("General As…") while the title still
 * had room to give, where a breadcrumb keeps the way back legible and cuts the page's own title.
 */
export const BACK = `inline-flex h-8 min-w-8 max-w-[38%] flex-none items-center gap-1.5 rounded-md ps-1.5 pe-2 text-foreground hover:bg-muted @max-[735px]/conversation-header:gap-0 phone:min-h-11 phone:min-w-11 phone:justify-center phone:gap-0 phone:p-0 ${BACK_TYPE}`;

/** What Back to {Bot} shows: the Bot's orb and name, or an arrow where there's no room for them. */
export function BackFace({
  bot,
}: {
  bot: { name: string; seed: string | null; finish: string | null };
}) {
  return (
    <>
      {/* An arrow where there is no room for the orb and name. */}
      <IconArrowLeft
        aria-hidden
        className="hidden size-4 text-muted-foreground @max-[735px]/conversation-header:block phone:block phone:size-5"
      />
      <span className="inline-flex shrink-0 @max-[735px]/conversation-header:hidden phone:hidden">
        <BotOrb finish={bot.finish} name={bot.name} seed={bot.seed} size={18} />
      </span>
      <span className="min-w-0 truncate phone:hidden">
        <bdi>{bot.name}</bdi>
      </span>
    </>
  );
}

/**
 * The top of a subthread in the new design (the design's `#location`): Back to its Bot when there is
 * one to go back to, an arrow, then its title as the page's heading. A Bot's subthreads, groups and
 * shared conversations are all headed so, by their title (`subthreadTitle`), never by their Bots.
 */
export function SubthreadHeading({
  back,
  title,
}: {
  /** Back to {Bot}: a link or a button drawn with `BACK` and `BackFace`, or nothing. */
  back: ReactNode;
  title: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-[5px]"
      data-slot="main-chat-heading"
    >
      {back ? (
        <>
          {back}
          <span aria-hidden className="inline-flex shrink-0 phone:hidden">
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
        {/* On a phone it may take two lines before it is cut (conversation-head.css). */}
        <span
          className="block truncate"
          data-head-title=""
          data-slot="subthread-title"
          title={title}
        >
          {title}
        </span>
      </h1>
    </div>
  );
}
