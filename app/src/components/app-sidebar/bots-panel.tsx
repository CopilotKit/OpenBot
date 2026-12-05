import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { attentionSummary } from "@/components/bot-profile/attention";
import {
  IconChevronDown,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSettings,
} from "@/components/icons";
import { SectionPanel } from "@/components/layout/section-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { SidebarContent } from "@/components/ui/sidebar";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  BOT_CONVERSATIONS_PAGE,
  orderBots,
  useOpenBot,
} from "@/lib/bots/panel";
import { untitledLine } from "@/lib/channels/label";
import {
  botConversationsInfiniteQueryOptions,
  channelKeys,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { isHeld, loadFailure } from "@/lib/load-failure";
import { relativeTimeShort } from "@/lib/relative-time";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { Channel } from "./channel";
import {
  isUnread,
  isWorking,
  NONE_DELEGATING,
  pinnedFirst,
  workStatus,
} from "./conversations-panel";

/** Where a Bot's row hands up that its conversations are held back, by Bot, for the panel to say once. */
const HeldReads = createContext<(botId: string, held: unknown) => void>(
  () => {},
);

/** The rows under a Bot that are not a conversation: New conversation, and Show more. */
const BOT_LIST_ACTION_ROW =
  "w-full justify-start px-2.5 font-normal text-muted-foreground text-sm";

/**
 * One Bot's latest conversations, under its row: {@link BOT_CONVERSATIONS_PAGE} at a time, read from
 * the server by Bot, drawn as the compact conversation row. Show more reads the next page in place.
 * A read that failed says so with Retry, never as no conversations. The New conversation row above
 * them is where pressing the Bot went.
 */
function BotConversations({ botId }: { botId: string }) {
  const emphasis = useMessageListEmphasis();
  const conversations = useInfiniteQuery(
    botConversationsInfiniteQueryOptions(botId, BOT_CONVERSATIONS_PAGE),
  );
  const delegating =
    useQuery(delegatingConversationsQueryOptions()).data ?? NONE_DELEGATING;
  const openChannelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
  /*
   * OpenBot holding off (a move, a brief outage) is the same for every Bot: the panel says it once
   * above its Bots (`HeldReads`), and the row says nothing of its own. It said it under every Bot.
   */
  const reportHeld = useContext(HeldReads);
  const held =
    !conversations.data && isHeld(conversations.error)
      ? conversations.error
      : undefined;
  useEffect(() => {
    reportHeld(botId, held);
    return () => reportHeld(botId, undefined);
  }, [reportHeld, botId, held]);

  if (held) return null;
  if (conversations.isPending)
    return (
      <p role="status" className="py-1.5 pl-3 text-muted-foreground text-xs">
        Loading…
      </p>
    );
  if (!conversations.data)
    return (
      <div className="flex items-center gap-2 py-1 pl-3">
        <p
          role="alert"
          className="min-w-0 flex-1 text-muted-foreground text-xs"
        >
          {loadFailure(
            conversations.error,
            conversations.error?.message ||
              "Couldn't load this Bot's conversations.",
          )}
        </p>
        <Button
          disabled={conversations.isFetching}
          onClick={() => void conversations.refetch()}
          size="sm"
          variant="ghost"
        >
          Retry
        </Button>
      </div>
    );
  if (conversations.data.length === 0)
    return (
      <p className="py-1.5 pl-3 text-muted-foreground text-xs">
        No conversations with this Bot yet.
      </p>
    );
  return (
    <>
      {/* Pinned first, as the Conversations panel draws them: a live patch reorders by time alone. */}
      {pinnedFirst(conversations.data).map((channel) => (
        <Channel
          busy={isWorking(channel, delegating)}
          status={workStatus(channel, delegating) ?? undefined}
          canRename={channel.canRename ?? false}
          channelId={channel.id}
          data-slot="bot-conversation-row"
          emphasis={emphasis}
          key={channel.id}
          lastMessageAt={
            channel.lastMessageAt
              ? relativeTimeShort(channel.lastMessageAt)
              : undefined
          }
          name={channel.name}
          participantIds={channel.agentIds}
          pinned={channel.pinned}
          summary={channel.summary ?? undefined}
          unread={isUnread(channel, openChannelId)}
          untitled={untitledLine(channel)}
          view="compact"
          avatar={false}
        />
      ))}
      {conversations.hasNextPage ? (
        <Button
          className={BOT_LIST_ACTION_ROW}
          disabled={conversations.isFetchingNextPage}
          onClick={() => void conversations.fetchNextPage()}
          size="sm"
          variant="ghost"
        >
          {conversations.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </>
  );
}

/**
 * The squares on the open Bot's row: the gear for its page, and the caret that closes it. Positioned,
 * so they sit above the Bot's press, which covers the rest of the row.
 */
const BOT_ROW_SQUARE =
  "relative flex size-9 shrink-0 items-center justify-center rounded-lg bg-transparent text-muted-foreground outline-hidden ring-sidebar-ring transition-colors hover:bg-foreground/5 hover:text-sidebar-foreground focus-visible:ring-2";

/**
 * A closed Bot's caret, where the open Bot's is: light, and only a sign. Pressing it is pressing the
 * Bot, under it, which opens it; hovering the row brings it up to the open caret's colour.
 */
const BOT_ROW_CLOSED_CARET =
  "pointer-events-none flex size-9 shrink-0 items-center justify-center text-muted-foreground/40 transition-colors group-hover/bot-row:text-muted-foreground";

/**
 * One Bot: its orb and name; while it is open, a gear to its page; its caret, pointing down and
 * closing it while it is open, pointing on and light while it is closed; and at the row's end, while
 * it is closed, a dot when something waits on the person from it. The caret and the dot keep their
 * places, open or closed.
 *
 * PRESSING A CLOSED BOT STARTS A CONVERSATION WITH IT. It opens under its row, closing whichever Bot
 * was open, and the New conversation row under it is selected: home's message box, with the Bot in it
 * for good (`/?bot=`). PRESSING THE OPEN BOT CLOSES IT, anywhere on its row but the gear, and the page
 * stays where it is. The Bot's page (`/bots/$agentId`) is the gear on its row while it is open, and
 * Manage in the menu that right-clicking it opens.
 */
function BotRow({
  bot,
  waiting,
  expanded,
  onOpen,
  onClose,
}: {
  bot: AgentProfile;
  /** What waits on the person from this Bot, in words; empty when nothing does. */
  waiting: string;
  expanded: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  return (
    <li className="flex flex-col">
      {/*
       * One hover for the whole row, so the dot sits at its end, outside the Bot's link, and never
       * moves. The gear and the caret have hovers of their own inside it, as the squares in Guido's
       * sketch did. The Bot's press covers the whole row (its `after:`), the dot and the space around
       * it included; only the gear and the caret sit above it.
       */}
      <div
        className="group/bot-row relative flex h-9 items-center gap-0.5 rounded-lg pr-2.5 transition-colors hover:bg-foreground/5"
        data-slot="bot-row"
      >
        <ContextMenu>
          <ContextMenuTrigger className="min-w-0 flex-1">
            {/*
             * One link, open or closed, so the keyboard stays on it as it opens and closes. Open, a
             * plain press closes the Bot instead of going to its new conversation; a press for a new
             * tab still opens one there.
             */}
            <Link
              aria-expanded={expanded}
              className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2.5 text-sm outline-hidden ring-sidebar-ring after:absolute after:inset-0 after:rounded-lg focus-visible:ring-2"
              onClick={(event) => {
                if (!expanded) return onOpen();
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                onClose();
              }}
              search={{ bot: bot.id }}
              to="/"
            >
              <BotOrb name={bot.name} seed={bot.avatarSeed} size={24} />
              <span className="min-w-0 flex-1 truncate">{bot.name}</span>
            </Link>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              onClick={() =>
                void navigate({
                  params: { agentId: bot.id },
                  to: "/bots/$agentId",
                })
              }
            >
              <IconSettings />
              Manage {bot.name}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {expanded ? (
          <>
            {/* A link, as the Bot is, so it opens in a new tab too. */}
            <Link
              aria-label={`${bot.name} settings`}
              className={BOT_ROW_SQUARE}
              params={{ agentId: bot.id }}
              to="/bots/$agentId"
            >
              <IconSettings aria-hidden="true" className="size-4" />
            </Link>
            <button
              aria-expanded
              aria-label={`Hide ${bot.name}'s conversations`}
              className={BOT_ROW_SQUARE}
              data-slot="bot-caret"
              onClick={onClose}
              type="button"
            >
              <IconChevronDown aria-hidden="true" className="size-4" />
            </button>
          </>
        ) : (
          <span
            aria-hidden="true"
            className={BOT_ROW_CLOSED_CARET}
            data-slot="bot-caret"
          >
            <IconChevronDown className="-rotate-90 size-4" />
          </span>
        )}
        {/*
         * The dot is a closed Bot's: an open Bot's conversations under it carry their own. Its place is
         * kept when there is none, so every row's caret is in one column.
         */}
        {waiting && !expanded ? (
          <span
            aria-label={waiting}
            className="ml-2 size-2 shrink-0 rounded-full bg-warning"
            role="img"
          />
        ) : (
          <span aria-hidden="true" className="ml-2 size-2 shrink-0" />
        )}
      </div>
      {expanded ? (
        // The line stops short of the next Bot's orb, which sits right under it otherwise.
        <div className="mb-2 ml-5 border-sidebar-border border-l pl-1.5">
          {/*
           * Where pressing the Bot went: a new conversation with it, selected while it is the page, as a
           * conversation's row is while it is open (channel.tsx), hovered or not.
           */}
          <Link
            activeOptions={{ exact: true, includeSearch: true }}
            aria-label={`New conversation with ${bot.name}`}
            className={cn(
              buttonVariants({ size: "sm", variant: "ghost" }),
              BOT_LIST_ACTION_ROW,
              "gap-2 data-[status=active]:bg-sidebar-accent data-[status=active]:text-sidebar-accent-foreground data-[status=active]:hover:bg-sidebar-accent data-[status=active]:hover:text-sidebar-accent-foreground",
            )}
            search={{ bot: bot.id }}
            to="/"
          >
            {/* The compose mark: a square and a pencil, as a new message is drawn. */}
            <IconPencil aria-hidden="true" className="size-4" />
            New conversation
          </Link>
          <BotConversations botId={bot.id} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * The Bots section's panel: every Bot, newest conversation first (`orderBots`), all of them closed
 * until one is pressed, and only one open at a time (`useOpenBot`). The search narrows the Bots by
 * name; New Bot is in the header.
 */
export function BotsPanel({ hidden = false }: { hidden?: boolean }) {
  const bots = useQuery(agentListQueryOptions());
  const roster = useInfiniteQuery(channelListQueryOptions());
  const attention = useQuery(botAttentionQueryOptions());
  const [search, setSearch] = useState("");

  const ordered = useMemo(
    () => orderBots(bots.data ?? [], roster.data ?? []),
    [bots.data, roster.data],
  );
  const { openId, open, close } = useOpenBot();
  const term = search.trim().toLowerCase();
  const shown = term
    ? ordered.filter((bot) => bot.name.toLowerCase().includes(term))
    : ordered;
  const waitingOf = (botId: string) => {
    const one = attention.data?.find((each) => each.botId === botId);
    return one ? attentionSummary(one) : "";
  };
  // Each Bot whose conversations OpenBot is holding back, said once above the list.
  const queryClient = useQueryClient();
  const [heldReads, setHeldReads] = useState<ReadonlyMap<string, unknown>>(
    () => new Map(),
  );
  const reportHeld = useCallback((botId: string, held: unknown) => {
    setHeldReads((now) => {
      if (held === undefined ? !now.has(botId) : now.get(botId) === held)
        return now;
      const next = new Map(now);
      if (held === undefined) next.delete(botId);
      else next.set(botId, held);
      return next;
    });
  }, []);
  const held = heldReads.values().next().value;

  return (
    <SectionPanel
      actions={
        <Button
          aria-label="New Bot"
          className="hover:bg-foreground/5"
          render={(props) => (
            <Link {...props} search={{ new: true }} to="/bots" />
          )}
          size="icon"
          variant="ghost"
        >
          <IconPlus />
        </Button>
      }
      className="group-data-[collapsible=icon]:hidden"
      hidden={hidden}
      title="Bots"
    >
      <SidebarContent className="scroll-fade-b px-2 pb-2">
        <InputGroup className="h-9 rounded-lg bg-background text-sm">
          <InputGroupInput
            aria-label="Search Bots"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search Bots…"
            value={search}
          />
          <InputGroupAddon>
            <IconSearch />
          </InputGroupAddon>
        </InputGroup>
        <div className="h-2 shrink-0" />
        {bots.isPending ? (
          <p
            role="status"
            className="px-2.5 py-1.5 text-muted-foreground text-xs"
          >
            Loading…
          </p>
        ) : !bots.data ? (
          <div className="px-2.5 py-2">
            <p role="alert" className="mb-1 text-muted-foreground text-xs">
              {loadFailure(
                bots.error,
                bots.error?.message || "Couldn't load your Bots.",
              )}
            </p>
            <Button
              disabled={bots.isFetching}
              onClick={() => void bots.refetch()}
              size="sm"
              variant="ghost"
            >
              Retry
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <p className="px-2.5 py-2 text-muted-foreground text-xs">
            {term
              ? `No Bots match “${search.trim()}”.`
              : "No Bots yet. Make one with New Bot."}
          </p>
        ) : (
          <HeldReads.Provider value={reportHeld}>
            {held !== undefined ? (
              <div className="flex items-center gap-2 px-2.5 pb-1">
                <p
                  role="alert"
                  className="min-w-0 flex-1 text-muted-foreground text-xs"
                >
                  {loadFailure(held, "Couldn't load these conversations.")}
                </p>
                <Button
                  onClick={() =>
                    void queryClient.refetchQueries({
                      queryKey: channelKeys.byBots(),
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Retry
                </Button>
              </div>
            ) : null}
            <ul className="flex flex-col gap-px">
              {shown.map((bot) => (
                <BotRow
                  bot={bot}
                  expanded={openId === bot.id}
                  key={bot.id}
                  onClose={close}
                  onOpen={() => open(bot.id)}
                  waiting={waitingOf(bot.id)}
                />
              ))}
            </ul>
          </HeldReads.Provider>
        )}
      </SidebarContent>
    </SectionPanel>
  );
}
