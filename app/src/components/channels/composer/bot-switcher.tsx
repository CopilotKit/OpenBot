import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef, useState } from "react";
import { BotTypeahead } from "@/components/agents/bot-typeahead";
import { ChannelAvatar } from "@/components/channels/avatar";
import { IconChevronDown, IconLoader } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { botsByIdQueryOptions } from "@/lib/agents/queries";
import { mayMoveConversation, maySubthreadMove } from "@/lib/channels/move";
import { changeChannelBotMutationOptions } from "@/lib/channels/mutations";
import { ownsConversation } from "@/lib/channels/owner";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  useChangesConversationBots,
  useRedesign,
} from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import { cn } from "@/lib/utils";
import { CONTROL_CHEVRON, NAMED_CONTROL } from "./frame";

/**
 * Whether the person may change this conversation's Bot here: where the server offers it, for a
 * conversation with one Bot that they started and that isn't a task's. Who started it and whether it
 * is a task's come from the conversation list, already loaded; a conversation further down than the
 * pages read so far is offered, and the server refuses anybody else in words of its own.
 */
export function useMayChangeBot(
  channelId: string,
  botCount: number,
  /** A Bot's main chat (`main`, from its own read): never moved to another Bot. */
  main: boolean | undefined,
  /**
   * In the new design, also whether it is shared and who drives it: the design's switcher is left out
   * of a shared conversation and a subthread its Bot drives, as Move to… is (`maySubthreadMove`).
   */
  subthread?: { shared: boolean | undefined; driver: string | undefined },
): boolean {
  const offered = useChangesConversationBots();
  const row = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) => {
      const channel = data.pages
        .flatMap((page) => page.channels)
        .find((candidate) => candidate.id === channelId);
      return channel
        ? { owner: ownsConversation(channel), task: channel.task }
        : undefined;
    },
  }).data;
  const conversation = {
    offered,
    botCount,
    startedByYou: row?.owner,
    task: row?.task,
    main,
  };
  /*
   * Busy and a call only turn it off (the switcher's `disabled`), as the design's does, so it is not
   * asked here.
   */
  return subthread
    ? maySubthreadMove({ ...conversation, ...subthread, busy: false })
    : mayMoveConversation(conversation);
}

/**
 * Which Bot carries the conversation on: the Bot's orb and name in the composer, beside the model,
 * and a search of the person's Bots under it.
 *
 * Where the leaders put it: Claude's model menu, Cursor's and Gemini's pickers and Open WebUI's all
 * sit in the box a person types in, and a change there holds for the rest of the conversation with
 * everything said before. Choosing another Bot here does the same: the server gives it the whole
 * conversation as its own history (updateConversation's botId), and the screen starts over on it.
 * A Bot connected over AG-UI gets exactly what a built-in one does.
 */
export function BotSwitcher({
  channelId,
  botId,
  disabled,
}: {
  channelId: string;
  /** The Bot it has now. */
  botId: string;
  disabled?: boolean;
}) {
  // Read by id: a Bot the person hid is left out of their list, and still carries its conversations.
  const bot = useQuery({
    ...botsByIdQueryOptions([botId]),
    select: (bots) => bots.find((one) => one.id === botId),
  }).data;
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const change = useMutation(changeChannelBotMutationOptions(queryClient));
  /*
   * One change at a time: a Bot picked again, or a second Bot picked, before the first change has
   * answered is not sent. The same change pressed again goes with the same key.
   */
  const once = useOnePress();
  const name = bot?.name ?? "Bot";
  /*
   * The new design says what it does to a subthread (`#switchBot`): "Move subthread to another Bot",
   * and a screen reader hears whose subthread it is.
   */
  const redesign = useRedesign();
  const triggerLabel = redesign
    ? `Move subthread from ${name} to another Bot`
    : `Bot: ${name}. Continue with another Bot`;
  const tip = redesign
    ? "Move subthread to another Bot"
    : "Continue with another Bot";

  return (
    <Popover
      onOpenChange={(next) => {
        if (change.isPending) return;
        if (next) change.reset();
        setOpen(next);
      }}
      open={open}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={triggerLabel}
              className={cn(
                NAMED_CONTROL,
                "h-8 gap-1 px-2 font-normal text-muted-foreground",
              )}
              data-slot="composer-bot"
              disabled={disabled || !bot}
              ref={trigger}
              render={<Button size="sm" type="button" variant="ghost" />}
            >
              {change.isPending ? (
                <IconLoader
                  aria-hidden
                  className="size-4 shrink-0 animate-spin"
                />
              ) : bot ? (
                // Its own size, whatever the name gives up to fit the row.
                <span className="flex shrink-0">
                  <ChannelAvatar participantIds={[bot.id]} size={16} />
                </span>
              ) : null}
              <span className="min-w-0 max-w-32 truncate text-left">
                {name}
              </span>
              <IconChevronDown aria-hidden className={CONTROL_CHEVRON} />
            </PopoverTrigger>
          }
        />
        <TooltipContent side="top">{tip}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)]"
        collisionPadding={16}
        side="top"
        sideOffset={8}
      >
        <PopoverHeader className="px-0.5">
          {/* The design's popover (`botUI`): "Move subthread". */}
          <PopoverTitle>
            {redesign ? "Move subthread" : "Continue with"}
          </PopoverTitle>
          <PopoverDescription>
            {redesign
              ? "The Bot you choose gets this subthread and responds from here."
              : "The Bot you choose gets this whole conversation and answers from here on."}
          </PopoverDescription>
        </PopoverHeader>
        {open ? (
          <BotTypeahead
            autoFocus
            avatar={(one) => (
              <ChannelAvatar participantIds={[one.id]} size={20} />
            )}
            chooseWord="Switch"
            label="Bots to continue with"
            name="Search your Bots"
            onChoose={(one) => {
              if (!bot || one.id === bot.id || change.isPending) return;
              once.press((done) =>
                change.mutate(
                  {
                    channelId,
                    botId: one.id,
                    key: once.keyFor(
                      `${channelId}\u001f${bot.id}\u001f${one.id}`,
                    ),
                  },
                  {
                    onSuccess: () => {
                      setOpen(false);
                      trigger.current?.focus();
                    },
                    onSettled: done,
                  },
                ),
              );
            }}
            unavailable={(one) => (one.id === bot?.id ? "Current" : null)}
            variant="inline"
          />
        ) : null}
        {change.isPending ? (
          <p className="px-0.5 text-muted-foreground text-xs" role="status">
            Handing the conversation over…
          </p>
        ) : null}
        {change.error ? (
          <p className="px-0.5 text-destructive text-xs" role="alert">
            {failureSaid(change.error)}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
