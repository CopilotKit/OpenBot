import { useMutation, useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import {
  ComposerColumn,
  transcriptColumn,
} from "@/components/channels/conversation-columns";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { IconArrowUpRight, IconChevronRight } from "@/components/icons";
import { WaitPanelContent } from "@/components/items/wait-panel";
import { NoAccessNotice } from "@/components/layout/frame-state";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { WorkButton } from "@/components/licence/work-button";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { openItemDialog, useItemDialog } from "@/lib/item-dialog";
import { failureSaid } from "@/lib/load-failure";
import { BotMarkdown } from "@/lib/markdown";
import { refusedAccess } from "@/lib/no-access";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  replyToItemMutationOptions,
  resolveSuggestionMutationOptions,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * SOMETHING A BOT FOUND, OPENED (docs/proactivity.md, "Your Tasks list"). It reads as a conversation
 * with the Bot that will do the work: its message says what it found, the line under the title says
 * why it's here and where it came from, and the replies it suggests are buttons over the box.
 * Opening it changes nothing: no conversation is made and nothing is run. The person's first reply,
 * a suggestion pressed or words typed, starts the conversation, and the item leaves Needs you.
 *
 * In a dialog over the screen the person is on (`ItemDialog`), opened from wherever the item is
 * listed (Guido, 2026-12-21). Its address, `/items/$itemId`, draws the same thing as a page
 * (`ItemPage`), for a link opened in a new tab.
 *
 * An item already replied to opens its conversation instead. One dismissed or cleared says so, and
 * takes no reply.
 */
function useOpenedItem(itemId: string, onLeave?: () => void) {
  const read = useQuery(checkInItemQueryOptions(itemId));
  const names = useBotNames(read.data);
  const dismiss = useMutation(resolveSuggestionMutationOptions(queryClient));
  const navigate = useNavigate();
  const reply = useMutation(replyToItemMutationOptions(queryClient));
  // Set on the press itself, so a second press before the request is sent finds it taken.
  const sending = useRef(false);
  const item = read.data;
  /*
   * The first reply starts the conversation, and the person goes there: started by the server, its
   * first turn is already the Bot's. An item already started elsewhere (another device) is answered
   * with its conversation unstarted: the reply goes there as the person's own message.
   */
  const send = (text: string) => {
    const words = text.trim();
    if (!item || !words || sending.current || stopIfNeedsCard()) return;
    sending.current = true;
    reply.mutate(
      { id: item.id, reply: words },
      {
        onSuccess: (work) => {
          const conversation = work.conversation;
          if (!conversation) return;
          if (!conversation.started) stashFirstMessage(conversation.id, words);
          onLeave?.();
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
  return {
    read,
    item,
    names,
    dismiss,
    reply,
    send,
    replying: reply.isPending ? reply.variables.reply : null,
  };
}

type Opened = ReturnType<typeof useOpenedItem>;

/** The item's address drawn as a page: for a link opened in a new tab, or reloaded. */
export function ItemPage({ itemId }: { itemId: string }) {
  const opened = useOpenedItem(itemId);
  const { read, item } = opened;
  if (read.error)
    return (
      <PageFrame>
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(read.error)}
        </p>
      </PageFrame>
    );
  if (!item) return <PageFrame />;
  if (item.status === "started" && item.conversationId)
    return (
      <Navigate
        params={{ channelId: item.conversationId }}
        replace
        to="/channel/$channelId"
      />
    );
  const replyBot = item.replyBotId ?? item.botId;
  return (
    <PageFrame
      header={
        <>
          <ChannelAvatar participantIds={[replyBot]} size={24} />
          <h1 className="min-w-0 truncate font-medium text-sm">{item.title}</h1>
          <span className="flex-1" />
        </>
      }
      footer={
        item.status === "open" ? (
          <ComposerColumn>
            <ItemComposer opened={opened} item={item} />
          </ComposerColumn>
        ) : null
      }
    >
      <ItemOrigin item={item} names={opened.names} />
      <ItemBody opened={opened} item={item} />
    </PageFrame>
  );
}

/**
 * The item in a dialog over the screen the person is on, opened from wherever it is listed
 * (`openItemDialog`). Drawn once, at the app's root. Its reply, or an item already worked on, takes
 * the person to the conversation and closes it.
 */
export function ItemDialog({
  besideSheet = false,
}: {
  /** The one drawn inside the Needs you sheet, for an item opened from it. */
  besideSheet?: boolean;
}) {
  const opened = useItemDialog();
  const mine = opened !== null && opened.besideSheet === besideSheet;
  return (
    <Dialog
      /*
       * BESIDE THE SHEET, NOT OVER IT. Modal, it made the sheet inert and hid it from a screen reader,
       * while the person goes down the sheet's list beside it. Not modal there, and a press in the
       * sheet doesn't close it: the sheet's own rows change what it shows. Esc and its ✕ still do.
       */
      {...(besideSheet ? { modal: false, disablePointerDismissal: true } : {})}
      onOpenChange={(open) => {
        if (!open) openItemDialog(null);
      }}
      open={mine}
    >
      {mine ? (
        opened.kind === "item" ? (
          <ItemDialogContent besideSheet={besideSheet} itemId={opened.itemId} />
        ) : (
          <PanelContent besideSheet={besideSheet}>
            <WaitPanelContent entry={opened.entry} key={opened.entry.id} />
          </PanelContent>
        )
      ) : null}
    </Dialog>
  );
}

/**
 * The panel itself: a dialog, or beside the Needs you sheet, full height like it: 8px from the top
 * and bottom, and 8px to the left of it. The sheet is 460px wide and 8px from the right
 * (needs-you-panel.tsx). On a phone the sheet fills the screen, and this sits over it as any dialog
 * does.
 */
function PanelContent({
  besideSheet,
  children,
}: {
  besideSheet: boolean;
  children: ReactNode;
}) {
  return (
    <DialogContent
      className={cn(
        "sm:max-w-xl",
        besideSheet &&
          "md:top-2 md:right-[calc(460px+1rem)] md:bottom-2 md:left-auto md:max-h-none md:w-[min(36rem,calc(100vw-460px-2rem))] md:max-w-none md:translate-x-0 md:translate-y-0",
      )}
      data-item-dialog=""
    >
      {children}
    </DialogContent>
  );
}

function ItemDialogContent({
  itemId,
  besideSheet,
}: {
  itemId: string;
  besideSheet: boolean;
}) {
  const close = () => openItemDialog(null);
  const opened = useOpenedItem(itemId, close);
  const { read, item } = opened;
  const navigate = useNavigate();
  const redesign = useRedesign();
  const conversationId =
    item?.status === "started" ? item.conversationId : null;
  // Worked on already: its conversation is where it is now.
  useEffect(() => {
    if (!conversationId) return;
    openItemDialog(null);
    void navigate({
      to: "/channel/$channelId",
      params: { channelId: conversationId },
    });
  }, [conversationId, navigate]);
  const replyBot = item ? (item.replyBotId ?? item.botId) : null;
  return (
    <PanelContent besideSheet={besideSheet}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          {replyBot ? (
            <ChannelAvatar participantIds={[replyBot]} size={20} />
          ) : null}
          <span className="min-w-0">{item?.title ?? ""}</span>
        </DialogTitle>
        {item ? (
          <DialogDescription render={<div />}>
            <ItemOrigin item={item} names={opened.names} />
          </DialogDescription>
        ) : (
          <DialogDescription className="sr-only">
            Something a Bot found
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogBody className="mt-4 overflow-y-auto">
        {redesign && refusedAccess(read.error) ? (
          // In the new design, the frame's denied state, as the item's own page says it.
          <NoAccessNotice thing="item" />
        ) : read.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(read.error)}
          </p>
        ) : item ? (
          <div className="flex flex-col gap-4">
            <ItemBody opened={opened} item={item} />
          </div>
        ) : null}
      </DialogBody>
      {item?.status === "open" ? (
        <DialogFooter className="mt-4 block">
          <ItemComposer opened={opened} item={item} />
        </DialogFooter>
      ) : null}
    </PanelContent>
  );
}

/** What both draw under the title: the Bot's message, its replies, and what became of it. */
function ItemBody({ opened, item }: { opened: Opened; item: CheckInItem }) {
  const { names, dismiss, send, replying } = opened;
  const open = item.status === "open";
  const ended =
    item.status === "dismissed"
      ? "You dismissed this."
      : item.status === "superseded"
        ? `${names(item.botId)} cleared this. It no longer needs you.`
        : null;
  return (
    <>
      <ItemMessage item={item} name={names(item.replyBotId ?? item.botId)} />
      {open && !replying && item.nextSteps?.length ? (
        <div className="flex flex-col gap-1.5 pl-9" data-slot="item-steps">
          {item.nextSteps.map((step) => (
            <WorkButton
              className="h-auto min-h-10 justify-between whitespace-normal py-2 text-left"
              key={step}
              onClick={() => send(step)}
              variant="outline"
            >
              {step}
              <IconChevronRight aria-hidden className="size-4 shrink-0" />
            </WorkButton>
          ))}
        </div>
      ) : null}
      {open && !replying ? (
        <div className="flex items-center gap-1 pl-9">
          <ItemThumbs item={item} />
          <span className="flex-1" />
          <Button
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate({ id: item.id, action: "dismiss" })}
            size="sm"
            variant="ghost"
          >
            Dismiss
          </Button>
        </div>
      ) : null}
      {replying ? (
        <div className="flex flex-col items-end gap-1" data-slot="item-reply">
          <p className="max-w-[80%] rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]">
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
    </>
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

function PageFrame({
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
 * The item as its Bot's message: its words (`detail`, which a Bot writes in markdown), from the Bot
 * the reply goes to, with Now when it can't wait. Drawn by the app, never stored as a message. The
 * conversation a reply starts shows it again at its top (chat-transcript.tsx `TurnOriginLine`).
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
        <div className="text-sm [overflow-wrap:anywhere]">
          <BotMarkdown>{item.detail}</BotMarkdown>
        </div>
      </div>
    </div>
  );
}

/** Useful and Not useful, as All tasks has them: what the person says teaches the Bot. */
function ItemThumbs({ item }: { item: CheckInItem }) {
  const give = useItemFeedback();
  return (
    <ItemFeedback
      give={give}
      suggestion={{
        id: item.id,
        botId: item.botId,
        feedback: item.feedback ?? null,
      }}
    />
  );
}

/** The box to reply in: text only until the conversation exists. */
function ItemComposer({ opened, item }: { opened: Opened; item: CheckInItem }) {
  const { reply, replying, send, names } = opened;
  const name = names(item.replyBotId ?? item.botId);
  const error = replying ? null : reply.error;
  // A refused reply goes back into the box, to send again or change.
  const kept = reply.error && !replying ? reply.variables?.reply : undefined;
  return (
    <>
      {error ? (
        <p className="pb-2 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <Composer
        // As wide as where it sits: the page's column, or the dialog.
        className="w-full"
        dictates={false}
        disabled={Boolean(replying)}
        // A new box for a refused reply, so it starts with the words that were sent.
        key={kept ?? ""}
        label={`Reply to ${name}`}
        onSubmit={(draft: ComposerDraft) => send(draft.text)}
        offWords="You can't reply right now."
        placeholder={`Reply to ${name}…`}
        {...(kept ? { initialValue: kept } : {})}
      />
    </>
  );
}
