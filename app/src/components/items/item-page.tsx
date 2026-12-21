import { useMutation, useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import {
  ComposerColumn,
  transcriptColumn,
} from "@/components/channels/conversation-columns";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { IconArrowUpRight, IconChevronRight } from "@/components/icons";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  replyToItemMutationOptions,
  resolveSuggestionMutationOptions,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * SOMETHING A BOT FOUND, ON A PAGE OF ITS OWN (docs/proactivity.md, "Your Tasks list"). It reads as
 * a conversation with the Bot that will do the work: its message says what it found, the line under
 * the title says why it's here and where it came from, and the replies it suggests are buttons over
 * the box. Opening it changes nothing: no conversation is made and nothing is run. The person's first
 * reply, a suggestion pressed or words typed, starts the conversation (`onReply`), and the item
 * leaves Needs you. Leaders open a surfaced item as a thread to talk through, never as a form:
 * ChatGPT's Pulse cards and Grok's automations each open a chat of their own.
 *
 * An item already replied to opens its conversation instead. One dismissed or cleared says so, and
 * takes no reply.
 */
export function ItemPage({ itemId }: { itemId: string }) {
  const read = useQuery(checkInItemQueryOptions(itemId));
  const names = useBotNames(read.data);
  const dismiss = useMutation(resolveSuggestionMutationOptions(queryClient));
  const navigate = useNavigate();
  const reply = useMutation(replyToItemMutationOptions(queryClient));
  // Set on the press itself, so a second press before the request is sent finds it taken.
  const sending = useRef(false);

  if (read.error)
    return (
      <Frame>
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(read.error)}
        </p>
      </Frame>
    );
  const item = read.data;
  if (!item) return <Frame />;
  if (item.status === "started" && item.conversationId)
    return (
      <Navigate
        params={{ channelId: item.conversationId }}
        replace
        to="/channel/$channelId"
      />
    );

  const replyBot = item.replyBotId ?? item.botId;
  const replyName = names(replyBot);
  const open = item.status === "open";
  const ended =
    item.status === "dismissed"
      ? "You dismissed this."
      : item.status === "superseded"
        ? `${names(item.botId)} cleared this. It no longer needs you.`
        : null;
  /*
   * The first reply starts the conversation, and the page goes there: started by the server, its
   * first turn is already the Bot's. An item already started elsewhere (another device) is answered
   * with its conversation unstarted: the reply goes there as the person's own message.
   */
  const send = (text: string) => {
    const words = text.trim();
    if (!words || sending.current) return;
    sending.current = true;
    reply.mutate(
      { id: item.id, reply: words },
      {
        onSuccess: (work) => {
          const conversation = work.conversation;
          if (!conversation) return;
          if (!conversation.started) stashFirstMessage(conversation.id, words);
          void navigate({
            to: "/channel/$channelId",
            params: { channelId: conversation.id },
            replace: true,
          });
        },
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };
  const replying = reply.isPending ? reply.variables.reply : null;

  return (
    <Frame
      header={
        <>
          <ChannelAvatar participantIds={[replyBot]} size={24} />
          <h1 className="min-w-0 truncate font-medium text-sm">{item.title}</h1>
          <span className="flex-1" />
          {open ? (
            <Button
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate({ id: item.id, action: "dismiss" })}
              size="sm"
              variant="ghost"
            >
              Dismiss
            </Button>
          ) : null}
        </>
      }
      footer={
        open ? (
          <ItemComposer
            error={replying ? null : reply.error}
            // A refused reply goes back into the box, to send again or change.
            {...(reply.error && !replying
              ? { kept: reply.variables?.reply ?? "" }
              : {})}
            name={replyName}
            onSend={(draft) => send(draft.text)}
            sending={Boolean(replying)}
          />
        ) : null
      }
    >
      <ItemOrigin item={item} names={names} />
      <ItemMessage item={item} name={replyName} />
      {open && !replying && item.nextSteps?.length ? (
        <div className="flex flex-col gap-1.5 pl-9" data-slot="item-steps">
          {item.nextSteps.map((step) => (
            <Button
              className="h-auto min-h-10 justify-between whitespace-normal py-2 text-left"
              key={step}
              onClick={() => send(step)}
              variant="outline"
            >
              {step}
              <IconChevronRight aria-hidden className="size-4 shrink-0" />
            </Button>
          ))}
        </div>
      ) : null}
      {open && !replying ? <ItemThumbs item={item} /> : null}
      {replying ? (
        <div className="flex flex-col items-end gap-1" data-slot="item-reply">
          <p className="max-w-[80%] rounded-2xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]">
            {replying}
          </p>
          <p className="text-muted-foreground text-xs" role="status">
            Starting the conversation…
          </p>
        </div>
      ) : null}
      {ended ? (
        <p className="text-muted-foreground text-sm" role="status">
          {ended}
        </p>
      ) : null}
      {dismiss.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(dismiss.error)}
        </p>
      ) : null}
    </Frame>
  );
}

/** A Bot's name by id: the roster's, else the item's own `originBots`, else "Your Bot". */
function useBotNames(item: CheckInItem | undefined) {
  const roster = useQuery(agentListQueryOptions());
  return (id: string) =>
    roster.data?.find((bot) => bot.id === id)?.name ??
    item?.originBots?.find((bot) => bot.id === id)?.name ??
    "Your Bot";
}

function Frame({
  header,
  footer,
  children,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-slot="item-page">
      <div
        className="sticky top-0 flex min-h-12 items-center gap-2 px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <SidebarToggle />
        {header}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className={cn(transcriptColumn, "flex flex-col gap-4 py-4")}>
          {children}
        </div>
      </div>
      {footer}
    </div>
  );
}

/**
 * Where it came from: the Bot that raised it (and the Bots a Chief of Staff found it through), what
 * found it, when, and the page it was read from, in a new tab.
 */
function ItemOrigin({
  item,
  names,
}: {
  item: CheckInItem;
  names: (id: string) => string;
}) {
  const from = item.originBots?.length
    ? `${names(item.botId)}, from ${item.originBots.map((bot) => bot.name).join(", ")}`
    : names(item.botId);
  const pieces: ReactNode[] = [
    <span key="from">{from}</span>,
    item.foundBy ? <span key="found">{item.foundBy}</span> : null,
    <span key="when">{relativeTime(item.createdAt)}</span>,
    item.sourceLink ? (
      <a
        className="inline-flex items-center gap-0.5 hover:text-foreground"
        href={item.sourceLink}
        key="open"
        rel="noreferrer"
        target="_blank"
      >
        {item.sourceApp
          ? `Open in ${item.sourceApp}`
          : "Open where it was found"}
        <IconArrowUpRight aria-hidden className="size-3" />
      </a>
    ) : null,
  ].filter(Boolean);
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs"
      data-slot="item-origin"
    >
      {pieces.map((piece, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces are fixed per item.
        <span className="contents" key={index}>
          {index > 0 ? <span aria-hidden>·</span> : null}
          {piece}
        </span>
      ))}
    </p>
  );
}

/**
 * The item as its Bot's message: its words (`detail`), from the Bot the reply goes to, with Now when
 * it can't wait. Drawn by the app, never stored as a message. The conversation a reply starts shows it
 * again at its top (chat-transcript.tsx `TurnOriginLine`).
 */
export function ItemMessage({
  item,
  name,
}: {
  item: Pick<CheckInItem, "detail" | "speed" | "botId" | "replyBotId">;
  name: string;
}) {
  return (
    <div className="flex gap-3" data-slot="item-message">
      <span aria-hidden className="mt-0.5 shrink-0">
        <ChannelAvatar
          participantIds={[item.replyBotId ?? item.botId]}
          size={24}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm">{name}</span>
          {item.speed === "now" ? <Badge variant="warning">Now</Badge> : null}
        </div>
        <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
          {item.detail}
        </p>
      </div>
    </div>
  );
}

/** Useful and Not useful, as All tasks has them: what the person says teaches the Bot. */
function ItemThumbs({ item }: { item: CheckInItem }) {
  const give = useItemFeedback();
  return (
    <div className="flex items-center gap-1 pl-9">
      <ItemFeedback
        give={give}
        suggestion={{
          id: item.id,
          botId: item.botId,
          feedback: item.feedback ?? null,
        }}
      />
    </div>
  );
}

/** The box to reply in: text only until the conversation exists. */
function ItemComposer({
  name,
  onSend,
  sending,
  error,
  kept,
}: {
  name: string;
  onSend: (draft: ComposerDraft) => void;
  sending: boolean;
  error: Error | null;
  /** A refused reply, put back in the box. */
  kept?: string;
}) {
  return (
    <ComposerColumn>
      {error ? (
        <p className="pb-2 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <Composer
        dictates={false}
        disabled={sending}
        // A new box for a refused reply, so it starts with the words that were sent.
        key={kept ?? ""}
        label={`Reply to ${name}`}
        onSubmit={onSend}
        placeholder={`Reply to ${name}…`}
        {...(kept ? { initialValue: kept } : {})}
      />
    </ComposerColumn>
  );
}
