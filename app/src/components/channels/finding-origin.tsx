import type { TurnOrigin } from "@openbot/shared/turn-origin";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconActivity } from "@/components/icons";
import {
  CONTEXT_BUTTON,
  CONTEXT_LINE,
} from "@/components/shared-conversation/people-look";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  BotMarkdown,
  REPLY_TYPESET_CLASS,
  replyMarkdownComponents,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { SENT_BUBBLE, SentByBot } from "./message-tools";

/**
 * A FINDING'S WORK, AS THE NEW DESIGN OPENS IT (its `fix` scene): the subthread Work on it made for
 * something a Bot found, or the one the person's reply on the finding's page started. What the server
 * keeps at the top of that subthread is the app's own line naming the item (`shared/turn-origin.ts`,
 * kind `item`); this draws it the way the design draws a finding's subthread:
 *
 * - "Found by a proactive check", the design's context line, leading to the Bot's proactive checks;
 * - the finding's words, as its Bot's message;
 * - what the Bot was asked: Work on it is the Bot's own ask, the design's message "sent by {Bot}"
 *   (`SentByBot`), in the item's words (its title, as the server sends the Bot the item); a reply the
 *   person wrote on the finding's page is their own message, in the person's sent bubble.
 *
 * The Bot's answer follows as the transcript's next row, its own message in the thread. The finding is
 * read again by its id; until it arrives, its title stands in, and nothing is guessed.
 */
export function FindingOrigin({
  origin,
}: {
  origin: Extract<TurnOrigin, { kind: "item" }>;
}) {
  const item = useQuery(checkInItemQueryOptions(origin.itemId)).data;
  const roster = useQuery(agentListQueryOptions()).data;
  const listed = useListedBot();
  const botId = item ? (item.replyBotId ?? item.botId) : null;
  const bot = botId ? roster?.find((one) => one.id === botId) : undefined;
  const ownName =
    bot?.name ??
    (botId ? item?.originBots?.find((one) => one.id === botId)?.name : null) ??
    "your Bot";
  // The coordinator's Bot is drawn as the checks across Bots, never as a Bot (the rule every list reads).
  const name = botId ? listed.from(botId, ownName) : ownName;
  const reply = origin.reply?.trim() ? origin.reply : undefined;
  return (
    <div
      className="flex w-full min-w-0 flex-col"
      data-kind="item"
      data-slot="turn-origin"
    >
      <div className={CONTEXT_LINE} data-slot="finding-context-line">
        {item ? (
          <FoundBy botId={item.botId} shows={listed.shows(item.botId)} />
        ) : (
          <span className={CONTEXT_BUTTON}>
            <IconActivity aria-hidden />
            Found by a proactive check
          </span>
        )}
      </div>
      {item?.detail ? (
        <div
          className="text-(length:--text-conversation)/(--text-conversation--line-height) w-full"
          data-slot="finding-words"
        >
          <BotMarkdown
            className={REPLY_TYPESET_CLASS}
            components={replyMarkdownComponents}
          >
            {item.detail}
          </BotMarkdown>
        </div>
      ) : null}
      <div className="mt-9 flex w-full justify-end phone:mt-[27px]">
        {reply ? (
          <p
            className={cn(
              SENT_BUBBLE.wrap,
              SENT_BUBBLE.content,
              "text-(length:--text-conversation)/(--text-conversation--line-height) whitespace-pre-wrap",
            )}
            data-slot="turn-origin-reply"
          >
            {reply}
          </p>
        ) : (
          <SentByBot
            bot={{
              name,
              seed: bot?.avatarSeed ?? null,
              finish: bot?.finish ?? null,
            }}
          >
            {item?.title ?? origin.title}
          </SentByBot>
        )}
      </div>
    </div>
  );
}

/** The context line's one control: to the Bot's proactive checks, or the checks across Bots. */
function FoundBy({ botId, shows }: { botId: string; shows: boolean }) {
  const words = (
    <>
      <IconActivity aria-hidden />
      Found by a proactive check
    </>
  );
  return shows ? (
    <Link
      className={CONTEXT_BUTTON}
      params={{ agentId: botId }}
      to="/bots/$agentId/proactivity"
    >
      {words}
    </Link>
  ) : (
    <Link className={CONTEXT_BUTTON} to="/settings/notifications/checks">
      {words}
    </Link>
  );
}
