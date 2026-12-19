import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  attentionSummary,
  NeedsYouCount,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import {
  IconChevronDown,
  IconLayoutGrid,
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
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { SidebarContent } from "@/components/ui/sidebar";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { useBotsConversationSearch } from "@/lib/bots/conversation-search";
import { orderBots } from "@/lib/bots/order";
import { BOT_CONVERSATIONS_PAGE, useOpenBot } from "@/lib/bots/panel";
import { untitledLine } from "@/lib/channels/label";
import {
  botConversationsInfiniteQueryOptions,
  channelKeys,
  channelListQueryOptions,
} from "@/lib/channels/queries";
import { useBotAttention } from "@/lib/channels/unread";
import { useConversationSearchWords } from "@/lib/deployment/queries";
import { useKeptState } from "@/lib/kept-state";
import { isHeld, loadFailure } from "@/lib/load-failure";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { relativeTimeShort } from "@/lib/relative-time";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { BotsPanelConversations } from "./bots-panel-conversations";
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
 * A read that failed says so with Retry, never as no conversations. A new one starts from the New
 * conversation row above them.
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
          task={channel.task === true}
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
          shared={channel.shared === true}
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
          data-bot-list-action=""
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
 * The gear on the open Bot's row, a square with a hover of its own. Positioned, so it sits above the
 * Bot's press, which covers the rest of the row.
 */
const BOT_ROW_SQUARE =
  "relative flex size-9 shrink-0 items-center justify-center rounded-lg bg-transparent text-muted-foreground outline-hidden ring-sidebar-ring transition-colors hover:bg-foreground/5 hover:text-sidebar-foreground focus-visible:ring-2";

/** How the gear and a Bot's conversations come and go: the app's entrance (lib/motion.ts). */
const BOT_MOTION = { duration: ENTRANCE_SECONDS, ease: EASE_OUT } as const;

/**
 * One Bot: its orb and name; while it is open, a gear to its page; and its caret, pointing down while
 * it is open and on, light, while it is closed.
 *
 * BOLD MEANS UNREAD, as it does on every conversation row. While one of its conversations is unread,
 * its orb is bolded (`BotOrb`'s state `waiting`, the rim an unread conversation's orb wears) and so is
 * its name; opening that conversation, from under it or from any other list, clears both at once
 * (`useBotAttention`, lib/channels/unread.ts). What waits on the person from it (a question, an
 * approval, a task to review) is not unread, and opening a conversation does not answer it: it is the
 * count the Bots page and the Bots entry show (`waitingOnYou`), at the row's end, until it is
 * answered. As Slack draws a channel: bold while unread, a number for what needs you. The row says
 * all of it in words to a screen reader. The caret keeps its place, open or closed.
 *
 * PRESSING A BOT OPENS OR CLOSES IT, anywhere on its row but the gear, and the page stays where it
 * is. Opening a Bot closes whichever was open. Under the open Bot, New conversation starts one with
 * it: home's message box, with the Bot in it for good (`/?bot=`). The Bot's page (`/bots/$agentId`)
 * is the gear on its row while it is open, and Manage in the menu that right-clicking it opens.
 *
 * Opening and closing move: its conversations grow from the row and shrink back into it, and the
 * caret turns, so a Bot closing as another opens reads as one list moving, not rows jumping. With
 * reduced motion they only fade.
 */
function BotRow({
  bot,
  waiting,
  unread,
  needsYou,
  expanded,
  onOpen,
  onClose,
}: {
  bot: AgentProfile;
  /** What waits on the person from this Bot, and what of it is unread, in words; empty when nothing. */
  waiting: string;
  /** Whether one of its conversations is unread: the row is bold while it is. */
  unread: boolean;
  /** How many things it is stopped on until the person acts (`waitingOnYou`). */
  needsYou: number;
  expanded: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion();
  return (
    <li className="flex flex-col">
      {/*
       * One hover for the whole row. The gear has a hover of its own inside it, as the squares in
       * Guido's sketch did. The Bot's press covers the whole row (its `after:`), the caret and the
       * space around it included; only the gear sits above it.
       */}
      <div
        className="group/bot-row relative flex h-9 items-center gap-0.5 rounded-lg pr-2.5 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        data-slot="bot-row"
        data-unread={unread ? "" : undefined}
      >
        <ContextMenu>
          <ContextMenuTrigger className="min-w-0 flex-1">
            <button
              aria-expanded={expanded}
              className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg pl-2.5 text-left text-sm outline-hidden ring-sidebar-ring after:absolute after:inset-0 after:rounded-lg focus-visible:ring-2"
              onClick={expanded ? onClose : onOpen}
              type="button"
            >
              {/*
               * The bold rim, open or closed, while one of its conversations is unread: opening the
               * Bot reads nothing, opening the conversation does.
               */}
              <BotOrb
                name={bot.name}
                seed={bot.avatarSeed}
                size={24}
                state={unread ? "waiting" : "idle"}
              />
              {/* Bold while unread, as an unread conversation's title is. */}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  unread && "font-semibold",
                )}
              >
                {bot.name}
              </span>
            </button>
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
        {/*
         * What waits on the person from it, counted as on the Bots page and the Bots entry. Only a
         * sign: the words are the screen reader's below, and pressing it is pressing the Bot.
         */}
        {needsYou > 0 ? (
          <NeedsYouCount
            aria-hidden="true"
            className="ml-1 shrink-0"
            count={needsYou}
            data-slot="bot-needs-you"
            label={`${needsYou} ${needsYou === 1 ? "thing needs" : "things need"} you`}
          />
        ) : null}
        <AnimatePresence initial={false}>
          {expanded ? (
            <motion.span
              animate={{ opacity: 1 }}
              className="flex shrink-0"
              exit={{ opacity: 0 }}
              initial={{ opacity: 0 }}
              key="gear"
              transition={BOT_MOTION}
            >
              {/* A link, so it opens in a new tab too. */}
              <Link
                aria-label={`${bot.name} settings`}
                className={BOT_ROW_SQUARE}
                params={{ agentId: bot.id }}
                to="/bots/$agentId"
              >
                <IconSettings aria-hidden="true" className="size-4" />
              </Link>
            </motion.span>
          ) : null}
        </AnimatePresence>
        {/*
         * Only a sign: pressing it is pressing the Bot, under it. Light while the Bot is closed, up to
         * full when the row is hovered; it turns as the Bot opens and closes.
         */}
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none flex size-9 shrink-0 items-center justify-center text-muted-foreground transition-colors",
            !expanded &&
              "text-muted-foreground/40 group-hover/bot-row:text-muted-foreground",
          )}
          data-slot="bot-caret"
        >
          <IconChevronDown
            className={cn(
              // EASE_OUT (lib/motion.ts), the curve the conversations under it open on.
              "size-4 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
              !expanded && "-rotate-90",
            )}
          />
        </span>
        {/*
         * What the bold rim means, in words, for a screen reader, last in the row where the dot that
         * said it was, open or closed like the rim.
         */}
        {waiting ? (
          <span className="sr-only" data-slot="bot-waiting">
            {waiting}
          </span>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            animate={{
              height: "auto",
              opacity: 1,
              // Clipped only while it moves, so a focused row's ring is whole once it has opened.
              transitionEnd: { overflow: "visible" },
            }}
            exit={
              reduceMotion
                ? { opacity: 0 }
                : { height: 0, opacity: 0, overflow: "hidden" }
            }
            initial={{
              height: reduceMotion ? "auto" : 0,
              opacity: 0,
              overflow: "hidden",
            }}
            key="conversations"
            transition={BOT_MOTION}
          >
            {/*
             * The line stops short of the next Bot's orb, which sits right under it otherwise.
             *
             * Its rows are drawn even while they are out of sight: a conversation row skips drawing
             * off screen (`content-visibility: auto`, channel.tsx) and then stands at a placeholder
             * height, and opening from nothing measures them all off screen, so the list grew past
             * its rows and snapped back. A Bot lists a few at a time; drawing them costs nothing.
             */}
            <div
              className="mb-2 ml-5 border-sidebar-border border-l pl-1.5 [&_[data-slot=bot-conversation-row]]:[content-visibility:visible]"
              data-slot="bot-conversations"
            >
              {/*
               * A new conversation with the Bot, selected while it is the page, as a conversation's
               * row is while it is open (channel.tsx), hovered or not.
               */}
              <Link
                activeOptions={{ exact: true, includeSearch: true }}
                aria-label={`New conversation with ${bot.name}`}
                data-bot-list-action=""
                className={cn(
                  buttonVariants({ size: "sm", variant: "ghost" }),
                  BOT_LIST_ACTION_ROW,
                  // The sidebar's fill on hover, the same as while it is open, as every row here has.
                  "gap-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[status=active]:bg-sidebar-accent data-[status=active]:text-sidebar-accent-foreground data-[status=active]:hover:bg-sidebar-accent data-[status=active]:hover:text-sidebar-accent-foreground",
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
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/**
 * The way from the panel to the template library, the Bots page's Templates tab: a row of its own
 * above the Bots, drawn as a Bot's row is, with the words New Bot's own link to the library uses. The
 * panel is the Bots page's list, not the page, so without it the library was a press on New Bot and
 * then Browse templates. The leaders keep a gallery one press from where agents are listed: Gemini's
 * Explore Gems at the top of its Gems, Microsoft 365 Copilot's All agents in its Agents pane, Glean's
 * Agents and then Create agent.
 *
 * Selected while the library is the page, as a conversation's row is while it is open.
 */
function TemplatesRow() {
  return (
    <Link
      className="mb-px flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 data-[status=active]:bg-sidebar-accent data-[status=active]:text-sidebar-accent-foreground data-[status=active]:hover:bg-sidebar-accent"
      data-slot="bots-templates"
      search={{}}
      to="/bots/templates"
    >
      {/* In a box as wide as a Bot's orb, so its words start where the Bots' names do. */}
      <span
        aria-hidden="true"
        className="flex size-6 shrink-0 items-center justify-center text-muted-foreground"
      >
        <IconLayoutGrid className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">Browse templates</span>
    </Link>
  );
}

/**
 * The Bots section's panel: every Bot, pinned first, then the newest made or talked to first
 * (`orderBots`), so a Bot just made heads it, all of them closed
 * until one is pressed, and only one open at a time (`useOpenBot`). The search narrows the Bots by
 * name and, where OpenBot offers it, lists the conversations it finds by their own words under them
 * (`BotsPanelConversations`); New Bot is in the header, and Browse templates above the Bots.
 */
export function BotsPanel({
  hidden = false,
  accessory,
}: {
  hidden?: boolean;
  /** At the end of the title's row, after New Bot: the phone app's account button. */
  accessory?: ReactNode;
}) {
  const bots = useQuery(agentListQueryOptions());
  const roster = useInfiniteQuery(channelListQueryOptions());
  const attention = useBotAttention();
  const [search, setSearch] = useKeptState("bots.search", "");

  const ordered = useMemo(
    () => orderBots(bots.data ?? [], roster.data ?? []),
    [bots.data, roster.data],
  );
  const { openId, open, close } = useOpenBot();
  const term = search.trim().toLowerCase();
  const shown = term
    ? ordered.filter((bot) => bot.name.toLowerCase().includes(term))
    : ordered;
  // The conversations the search finds by their own words, under the Bots, where OpenBot offers it.
  const conversations = useBotsConversationSearch(search);
  const searchesConversations = useConversationSearchWords();
  /*
   * NO BOTS MATCH IS NOT NOTHING FOUND. While conversations are searched, the line under the Bots
   * waits for their answer: nothing at all while it comes or when some match (they are listed
   * below), one line saying neither matches when none do, and "No Bots match" beside a search that
   * failed, which says so itself.
   */
  const noBotsLine = !conversations.searching
    ? `No Bots match “${search.trim()}”.`
    : !conversations.settled || conversations.results.isPending
      ? null
      : conversations.results.data === undefined
        ? `No Bots match “${search.trim()}”.`
        : conversations.results.data.length === 0
          ? `No Bots or conversations match “${search.trim()}”.`
          : null;
  const attentionOf = (botId: string) =>
    attention?.find((each) => each.botId === botId);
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
      accessory={accessory}
      hidden={hidden}
      title="Bots"
    >
      <SidebarContent className="scroll-fade-b px-2 pb-2">
        <SearchInput
          aria-label="Search Bots"
          className="bg-background text-sm"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={
            searchesConversations
              ? "Search Bots and conversations…"
              : "Search Bots…"
          }
          value={search}
        >
          <InputGroupAddon>
            <IconSearch />
          </InputGroupAddon>
        </SearchInput>
        <div className="h-2 shrink-0" />
        <TemplatesRow />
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
          term ? (
            noBotsLine ? (
              <p className="px-2.5 py-2 text-muted-foreground text-xs">
                {noBotsLine}
              </p>
            ) : null
          ) : (
            <p className="px-2.5 py-2 text-muted-foreground text-xs">
              No Bots yet. Make one with New Bot.
            </p>
          )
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
              {shown.map((bot) => {
                const state = attentionOf(bot.id);
                return (
                  <BotRow
                    bot={bot}
                    expanded={openId === bot.id}
                    key={bot.id}
                    needsYou={state ? waitingOnYou(state) : 0}
                    onClose={close}
                    onOpen={() => open(bot.id)}
                    unread={(state?.unread ?? 0) > 0}
                    waiting={state ? attentionSummary(state) : ""}
                  />
                );
              })}
            </ul>
          </HeldReads.Provider>
        )}
        {conversations.searching ? (
          <BotsPanelConversations search={conversations} />
        ) : null}
      </SidebarContent>
    </SectionPanel>
  );
}
