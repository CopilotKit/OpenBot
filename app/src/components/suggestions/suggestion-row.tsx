import { WorkButton } from "@/components/licence/work-button";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import {
  IconArrowUpRight,
  IconDots,
  IconRadar,
  IconX,
} from "@/components/icons";
import { BoardRow, MetaTag } from "@/components/needs-you/board-row";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useItemConversations } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  changeProactiveSettingMutationOptions,
  type ProactiveSetting,
  type ProactiveSuggestion,
  resolveSuggestionMutationOptions,
  sourceSite,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { OriginBots } from "./origin-bots";

/**
 * One thing a Bot's check-in found: what it is, a line of why, where it was read, and what to do
 * about it.
 *
 * - Work on it hands it to the Bot. With task threads off (the server admin's choice; on by default) it
 *   opens the person's own conversation with the Bot, where the server has started the Bot on it:
 *   the item shows there as a line of its own, never as a message they didn't write, and the Bot
 *   says in its own words what it is picking up. With them on, it becomes a task in a
 *   conversation of its own, and its card takes the row's place.
 * - Useful and Not useful (thumbs, `item-feedback.tsx`) say whether it was worth raising, and for
 *   Not useful why. Each becomes a line in what the Bot has learned for the person, which its later
 *   check-ins read. Not useful also hides it.
 * - ✕ dismisses it, and the Bot is told not to raise it, or things like it, for 30 days.
 * - The menu's Stop checking turns off the check-in that found it, for a find the person does not
 *   want more of at all.
 *
 * Which Bot found it is the group's header where the row sits in one (`inGroup`), and said on the
 * row otherwise. An item a Bot raised from what other Bots found (a Chief of Staff's) says which,
 * with their orbs ("From Sales, Support"). Each row has its own request, so dismissing one leaves
 * the others' buttons alone.
 */
export function SuggestionRow({
  suggestion,
  botName,
  setting,
  inGroup = false,
}: {
  suggestion: ProactiveSuggestion;
  /** The Bot it came from, said on the row unless the row sits under that Bot's header. */
  botName: string;
  /** The check-in that found it, when it is still there to turn off. */
  setting?: ProactiveSetting;
  inGroup?: boolean;
}) {
  const navigate = useNavigate();
  const itemPages = useItemConversations();
  const act = useMutation(
    resolveSuggestionMutationOptions(queryClient, {
      /*
       * Started there by the server, the conversation shows the item and the Bot picking it up, and
       * nothing is sent in the person's name. A server from before answers with a message to send as
       * the first of that conversation's screen, as the home composer sends one.
       */
      openConversation: ({ id, message, started }) => {
        if (!started) stashFirstMessage(id, message);
        void navigate({ to: "/channel/$channelId", params: { channelId: id } });
      },
    }),
  );
  const stop = useMutation(changeProactiveSettingMutationOptions(queryClient));
  const give = useItemFeedback();
  const pressed = act.isPending ? act.variables.action : null;
  const site = suggestion.sourceLink ? sourceSite(suggestion.sourceLink) : null;
  const initial = (suggestion.sourceApp ?? "").trim().charAt(0).toUpperCase();
  // Not useful's own failure is said in its popover, where the person is.
  const feedbackError =
    give.error && give.variables?.feedback.verdict === "useful"
      ? give.error
      : null;
  const error = act.error ?? stop.error ?? feedbackError;
  return (
    <BoardRow
      actions={
        <>
          {/* Where its words open its dialog, they are the way in: no second one (tasks-tab.tsx). */}
          {itemPages && suggestion.status === "open" ? null : (
            <WorkButton
              disabled={act.isPending}
              onClick={() => {
                // Bots can't run until a card is added: the dialog says why, in place of a run.
                if (stopIfNeedsCard()) return;
                act.mutate({ id: suggestion.id, action: "start" });
              }}
              size="sm"
              variant="outline"
            >
              {pressed === "start" ? "Starting…" : "Work on it"}
            </WorkButton>
          )}
          <ItemFeedback
            disabled={act.isPending}
            give={give}
            suggestion={suggestion}
          />
          <Button
            aria-label={`Dismiss ${suggestion.title}`}
            disabled={act.isPending}
            onClick={() => act.mutate({ id: suggestion.id, action: "dismiss" })}
            size="icon-sm"
            variant="ghost"
          >
            <IconX />
          </Button>
          {setting?.enabled ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={`More for ${suggestion.title}`}
                    size="icon-sm"
                    variant="ghost"
                  />
                }
              >
                <IconDots />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-max min-w-48 max-w-xs"
              >
                <DropdownMenuItem
                  disabled={stop.isPending}
                  onClick={() =>
                    stop.mutate({ setting, change: { kind: "toggle" } })
                  }
                >
                  {setting.subject
                    ? `Stop checking ${setting.subject}`
                    : "Stop this proactive check"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      }
      detail={suggestion.detail}
      // Where the server offers it, its words open its own page: what it found and what it suggests.
      place={
        itemPages && suggestion.status === "open"
          ? { kind: "item", itemId: suggestion.id }
          : null
      }
      icon={
        initial ? (
          <span aria-hidden className="font-medium">
            {initial}
          </span>
        ) : (
          <IconRadar />
        )
      }
      meta={[
        suggestion.sourceApp ? (
          <MetaTag key="app">{suggestion.sourceApp}</MetaTag>
        ) : null,
        inGroup ? null : <span key="bot">{botName}</span>,
        // The Bots a Chief of Staff raised it from: "From Sales, Support".
        suggestion.originBots?.length ? (
          <OriginBots bots={suggestion.originBots} key="from" />
        ) : null,
        <span key="when">{relativeTime(suggestion.createdAt)}</span>,
        suggestion.sourceLink ? (
          <a
            className="inline-flex items-center gap-0.5 hover:text-foreground"
            href={suggestion.sourceLink}
            key="open"
            rel="noreferrer"
            target="_blank"
          >
            {site ? `Open ${site}` : "Open"}
            <IconArrowUpRight aria-hidden className="size-3" />
          </a>
        ) : null,
        error ? (
          <span className="text-destructive" key="error" role="alert">
            {failureSaid(error)}
          </span>
        ) : null,
      ]}
      title={suggestion.title}
    />
  );
}
