import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconMessagePlus, IconSearch } from "@/components/icons";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { SectionPanel } from "@/components/layout/section-panel";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { SCROLL_ROOT } from "@/hooks/use-scroll-parent";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  CONVERSATION_MAX_PAGES,
  channelKeys,
  channelListQueryOptions,
  channelSearchInfiniteQueryOptions,
  isChannelSearchable,
  normalizeChannelSearch,
  rosterWindow,
  routineSpokeLast,
} from "@/lib/channels/queries";
import { hasUnseenActivity, isUnread } from "@/lib/channels/unread";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import {
  getHotkey,
  hotkeyAriaShortcuts,
  hotkeyHint,
} from "@/lib/hotkeys/hotkeys";
import { useKeptState } from "@/lib/kept-state";
import { loadFailure } from "@/lib/load-failure";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { relativeTimeShort } from "@/lib/relative-time";
import {
  type ConversationView,
  useConversationView,
} from "@/lib/settings/conversation-view";
import {
  type MessageListEmphasis,
  useMessageListEmphasis,
} from "@/lib/settings/message-list";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { useConversationWaiting } from "../chief-of-staff/needs-you-count";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Separator } from "../ui/separator";
import { Channel } from "./channel";
import { ChannelPagination } from "./channel-pagination";
import { ChiefOfStaffRows } from "./chief-of-staff-row";
import { rosterItems, VirtualRoster } from "./virtual-roster";

/**
 * Cap layout animation because `layout` measures every animated row on each reorder. Past it the
 * roster is virtualized too (`VirtualRoster`).
 */
const MAX_ANIMATED_ROWS = 60;

/** No conversations loaded yet, as one array so a render with none hands nothing new on. */
const NO_CHANNELS: ChannelSummary[] = [];

/** New conversation's tooltip, with its keys where it has any here: "New conversation (⌘N)". */
function newConversationTitle(): string {
  const keys = hotkeyHint(getHotkey("new-chat"));
  return keys ? `New conversation (${keys})` : "New conversation";
}

/**
 * The loaded roster, narrowed to what the person typed.
 *
 * Matches the channel's name, its summary, its opening and the last message, because those are the
 * things the row can actually show — searching against something invisible returns results a person
 * cannot account for. The opening and the last message are included because one of them is what the
 * second line draws until the conversation has been named.
 *
 * Only what is loaded. This sidebar asks the server instead (see `SearchResults`), which searches
 * the whole history; the alternate skins' rosters still narrow their loaded rows with this.
 *
 * An empty query returns the input array unchanged rather than a copy, so typing and clearing does
 * not hand `AnimatePresence` a new array identity and restage the whole list.
 */
export function matchingChannels(
  channels: ChannelSummary[] | undefined,
  query: string,
): ChannelSummary[] {
  if (!channels) {
    return [];
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return channels;
  }
  return channels.filter((channel) =>
    [channel.name, channel.summary, channel.opening, channel.lastMessage].some(
      (field) => field?.toLowerCase().includes(needle),
    ),
  );
}

/** How long typing has to pause before the box is searched. */
export const SEARCH_DEBOUNCE_MS = 250;

/** What the search box searches, said where the person types. Not every word of every message. */
export const SEARCH_SCOPE = "Search conversation names and recent messages";
export const SEARCH_HINT = "Type at least 2 characters to search history";

/**
 * `value`, once it has stopped changing for `delay`. Each search is a request, so one per pause in
 * typing rather than one per keystroke.
 */
export function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Pinned channels first, everything else after, newest activity first within each group.
 *
 * The mirror of a server rule, not the rule itself: the roster query orders pinned-first and its
 * cursor carries the pin, so a pinned channel arrives on page one however long ago it was last
 * spoken in. Sorting here as well is for what happens between refetches — the socket patches a pin
 * onto a loaded row without moving it, and re-sorts a page by recency alone — which is the same
 * reason `byRecency` in use-channel-events.ts mirrors the recency rule. A stable partition, so the
 * recency order inside each group is whatever arrived.
 */
export function pinnedFirst(channels: ChannelSummary[]): ChannelSummary[] {
  return [...channels].sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/*
 * Whether a conversation is unread, the one rule every list draws by (`lib/channels/unread.ts`),
 * kept importable from here for the lists that already read it here.
 */
export { hasUnseenActivity, isUnread };

/**
 * Whether a conversation's row says Working: a turn running in it, work it waits on (another Bot it
 * asked, a routine firing into it), or work its Bot handed out to a task that is still under way
 * (`delegating`, from `delegatingConversationsQueryOptions`).
 */
export function isWorking(
  channel: ChannelSummary,
  delegating: readonly string[],
): boolean {
  return (
    (channel.busy ?? false) ||
    (channel.work?.length ?? 0) > 0 ||
    delegating.includes(channel.id)
  );
}

/**
 * What a working conversation's row says in place of its age, from what the roster already knows: a turn
 * running says Working, a Bot it asked and waits on is named, a routine firing into it says so, and
 * work handed out to a task still under way says Working. Null while nothing is under way.
 */
export function workStatus(
  channel: ChannelSummary,
  delegating: readonly string[],
): string | null {
  if (channel.busy) return "Working";
  const waiting = channel.work?.[0];
  if (waiting?.kind === "handoff") {
    return waiting.botName
      ? `Waiting on ${waiting.botName}`
      : "Waiting on another Bot";
  }
  if (waiting?.kind === "routine") return "Running a routine";
  return delegating.includes(channel.id) ? "Working" : null;
}

/** No conversation's work handed out and still working: the answer before the task list is read. */
export const NONE_DELEGATING: readonly string[] = [];

/**
 * A roster row that can animate.
 *
 * Two movements only: a channel that did not exist fades in, and a channel that was just spoken in
 * moves to the top. Nothing else animates, a roster that reacts to being read is a roster that
 * moves under the cursor.
 */
export function ChannelRow({
  channel,
  animateOrder,
  emphasis,
  view,
  delegating,
  enter = true,
  layout = "sidebar",
  divided = false,
}: {
  channel: ChannelSummary;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
  view: ConversationView;
  delegating: readonly string[];
  /**
   * Whether the row fades in as it mounts. In the drawn-in-full roster `AnimatePresence` decides
   * (rows there from the start don't); in the virtualized one a row mounts each time it is scrolled
   * to, so only a conversation that just arrived does.
   */
  enter?: boolean;
  /** In the sidebar, or a row of the Conversations page's list (see `Channel`). */
  layout?: "sidebar" | "page";
  /** On the page, a divider above every row but the first, inside the row so it moves with it. */
  divided?: boolean;
}) {
  const shouldReduceMotion = useReducedMotion();
  // Whether this row is unread, as a boolean, for the same reason `Channel` computes `isOpen`
  // that way: navigating re-renders the rows whose answer changed, not the whole roster.
  const unread = useParams({
    strict: false,
    select: (params) =>
      isUnread(channel, (params as { channelId?: string }).channelId),
  });
  // What it is stopped on the person for, from Needs you: said on the row, with an amber dot.
  const waiting = useConversationWaiting(channel.id);
  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      initial={
        enter
          ? {
              opacity: 0,
              transform: shouldReduceMotion ? "none" : "translateY(-8px)",
            }
          : false
      }
      exit={{ opacity: 0 }}
      layout={animateOrder && !shouldReduceMotion ? "position" : false}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      {divided ? <Separator /> : null}
      <Channel
        layout={layout}
        view={view}
        emphasis={emphasis}
        channelId={channel.id}
        participantIds={channel.agentIds}
        shared={channel.shared === true}
        name={channel.name}
        summary={channel.summary ?? undefined}
        untitled={untitledLine(channel)}
        lastMessageAt={
          channel.lastMessageAt
            ? relativeTimeShort(channel.lastMessageAt)
            : undefined
        }
        pinned={channel.pinned}
        canRename={channel.canRename ?? false}
        task={channel.task === true}
        unread={unread}
        routine={routineSpokeLast(channel)}
        importedFrom={channel.importedFrom?.sourceName}
        // A turn running, work the conversation waits on (a hop, a routine), or a task it handed out.
        busy={isWorking(channel, delegating)}
        status={workStatus(channel, delegating) ?? undefined}
        waiting={waiting}
      />
    </motion.div>
  );
}

/**
 * What the server found for the search box, a page at a time.
 *
 * The answer is for the text in the box or it is not shown: while the box is still settling, or the
 * first page is on its way, this says it is searching. A list left over from what was typed a
 * moment ago would answer a question nobody is asking any more, and an empty one would say there
 * is nothing to find. A failure says so and offers Retry. It is never shown as no matches.
 *
 * FILTERING DOES NOT ANIMATE. The rows are drawn without the roster's order animation: results
 * replace each other as somebody types, and a list that moves under them is the very thing they
 * are trying to read.
 */
export function SearchResults({
  term,
  settled,
  emphasis,
  view,
  delegating,
  layout = "sidebar",
}: {
  /** The search as it was when typing last paused, normalised. This is what is asked for. */
  term: string;
  /** Whether that is still what is in the box. */
  settled: boolean;
  emphasis: MessageListEmphasis;
  view: ConversationView;
  delegating: readonly string[];
  /** In the sidebar, or the Conversations page's list of rows. */
  layout?: "sidebar" | "page";
}) {
  const results = useInfiniteQuery(channelSearchInfiniteQueryOptions(term));
  const page = layout === "page";

  if (!settled || results.isPending) {
    return (
      <p role="status" className="px-2 py-3 text-xs text-muted-foreground">
        Searching…
      </p>
    );
  }
  if (!results.data) {
    return (
      <div className="px-2 py-3 text-center">
        <p role="alert" className="mb-2 text-xs text-muted-foreground">
          {loadFailure(
            results.error,
            results.error?.message || "Couldn't search your conversations.",
          )}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-xs"
          disabled={results.isFetching}
          onClick={() => void results.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (results.data.length === 0) {
    if (page)
      return (
        <PageEmpty icon={IconSearch} title="No conversations match your search">
          {`No conversation has “${term}” in its name or recent messages.`}
        </PageEmpty>
      );
    return (
      <div className="py-4">
        <Empty className="border border-dashed min-h-[40dvh] px-2">
          <EmptyHeader>
            <EmptyTitle>No conversations match your search</EmptyTitle>
            <EmptyDescription className="text-pretty">
              {`No conversation has “${term}” in its name or recent messages.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const rows = (
    /* Mounted with its first rows, so they appear without the entrance a new channel gets. */
    <AnimatePresence initial={false}>
      {results.data.map((channel, index) => (
        <ChannelRow
          view={view}
          emphasis={emphasis}
          key={channel.id}
          animateOrder={false}
          channel={channel}
          delegating={delegating}
          layout={layout}
          divided={page && index > 0}
        />
      ))}
    </AnimatePresence>
  );
  return (
    <>
      {page ? <PageRows>{rows}</PageRows> : rows}
      {results.hasNextPage ? (
        <div className="px-2 py-3 text-center">
          {results.isFetchNextPageError ? (
            <p role="alert" className="mb-2 text-xs text-muted-foreground">
              {loadFailure(results.error, "Couldn't load more results.")}
            </p>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-xs"
            disabled={results.isFetching}
            onClick={() => void results.fetchNextPage({ cancelRefetch: false })}
          >
            {results.isFetchingNextPage
              ? "Loading more results…"
              : results.isFetchNextPageError
                ? "Retry"
                : "Load more results"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * A group of the roster's rows under a small muted label, as Claude's sidebar lists Pinned and
 * Recents. Each group animates its own rows: a pin moves a row from one group to the other.
 */
function RosterGroup({
  label,
  channels,
  animateOrder,
  emphasis,
  view,
  delegating,
  children,
}: {
  label: string;
  channels: ChannelSummary[];
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
  view: ConversationView;
  delegating: readonly string[];
  children?: ReactNode;
}) {
  return (
    <SidebarGroup className="gap-px pt-0">
      <SidebarGroupLabel className="px-2.5">{label}</SidebarGroupLabel>
      <AnimatePresence initial={false}>
        {channels.map((channel) => (
          <ChannelRow
            view={view}
            emphasis={emphasis}
            key={channel.id}
            animateOrder={animateOrder}
            channel={channel}
            delegating={delegating}
          />
        ))}
      </AnimatePresence>
      {children}
    </SidebarGroup>
  );
}

/**
 * The Conversations section's panel: every conversation, pinned first and newest first after, with
 * a search over the whole history and New conversation at the top. Today's roster, moved beside the
 * strip and otherwise unchanged.
 */
export function ConversationsPanel({
  hidden = false,
  accessory,
  saysLoadFailure = false,
}: {
  hidden?: boolean;
  /** At the end of the title's row, after New conversation: the phone app's account button. */
  accessory?: ReactNode;
  /**
   * Whether a first page that could not be read is said, with Try again: on the phone app's Chats
   * tab, where this panel is the whole page and an empty one would read as no conversations.
   */
  saysLoadFailure?: boolean;
}) {
  const emphasis = useMessageListEmphasis();
  const [view] = useConversationView();
  /*
   * The one place that keeps a bounded number of pages (`maxPages`): this roster draws a place for
   * every page it lets go of and reads it again when scrolled back to (virtual-roster.tsx). Every
   * other reader of the list asks without it, and so never lets go of the top.
   */
  const channels = useInfiniteQuery({
    ...channelListQueryOptions(),
    maxPages: CONVERSATION_MAX_PAGES,
    select: rosterWindow,
  });
  const roster = channels.data;
  const queryClient = useQueryClient();
  /*
   * Let go of the top and then closed (another skin, or a frame without this panel): the list is put
   * back to its first page, so nothing that reads it as "newest first" (the command menu's Recent,
   * a skin's own roster) finds it starting a thousand conversations down.
   */
  const heldTop = useRef(true);
  heldTop.current = roster?.top ?? true;
  useEffect(
    () => () => {
      if (!heldTop.current)
        void queryClient.resetQueries({
          queryKey: channelKeys.list(),
          exact: true,
        });
    },
    [queryClient],
  );
  const delegating =
    useQuery(delegatingConversationsQueryOptions()).data ?? NONE_DELEGATING;
  /*
   * The Chief of Staff's own conversation has its fixed row above the roster (`ChiefOfStaffRows`), so
   * the roster leaves it out: one entry, not two. Known by its id, never its name, so a conversation
   * of the person's own called "Chief of Staff" stays listed. Search still finds it.
   */
  const chiefConversation = useQuery({
    ...chiefOfStaffQueryOptions(),
    select: (answer) => answer.chiefOfStaff?.conversationId ?? null,
  }).data;
  // Kept above the sidebar, so a narrow window's sheet and back leave it as it was (lib/kept-state).
  const [search, setSearch] = useKeptState("conversations.search", "");
  const debouncedSearch = useDebounced(search, SEARCH_DEBOUNCE_MS);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const term = normalizeChannelSearch(search);
  const debouncedTerm = normalizeChannelSearch(debouncedSearch);
  const searching = term.length > 0;
  const searchable = isChannelSearchable(term);
  /*
   * WHILE SEARCHING, THE ROSTER IS NOT ON SCREEN. Its rows and its pagination unmount, so nothing
   * pages through recent history looking for a match: the server searches all of it. Clearing the
   * box puts the roster back as it was, scrolled where it was.
   */
  const rosterScroll = useRef<number | null>(null);
  const changeSearch = (value: string) => {
    if (!searching && normalizeChannelSearch(value)) {
      rosterScroll.current = scrollRoot.current?.scrollTop ?? 0;
    }
    setSearch(value);
  };
  useLayoutEffect(() => {
    if (searching || rosterScroll.current === null || !scrollRoot.current) {
      return;
    }
    scrollRoot.current.scrollTop = rosterScroll.current;
    rosterScroll.current = null;
  }, [searching]);
  const loaded = useMemo(() => {
    const channels = roster?.channels ?? NO_CHANNELS;
    return chiefConversation
      ? channels.filter((channel) => channel.id !== chiefConversation)
      : channels;
  }, [roster?.channels, chiefConversation]);
  const visibleChannels = pinnedFirst(loaded);
  const pinned = visibleChannels.filter((channel) => channel.pinned);
  const recents = visibleChannels.filter((channel) => !channel.pinned);
  const animateOrder = loaded.length <= MAX_ANIMATED_ROWS;
  /*
   * DRAWN IN FULL WHILE SHORT, VIRTUALIZED ONCE LONG. Up to MAX_ANIMATED_ROWS rows the roster is
   * drawn as it always was, so a conversation spoken in still glides to the top. Past that (a second
   * page loaded), or with the top let go of, only the rows in sight are drawn (`VirtualRoster`).
   */
  const virtualized = roster !== undefined && (!roster.top || !animateOrder);
  // How many were pinned when the top was last held, so their places stay when it is let go of.
  const pinnedAtTop = useRef(0);
  if (roster?.top) pinnedAtTop.current = pinned.length;
  /*
   * Which conversations were loaded when the roster last drew, so a row the virtualizer mounts as it
   * scrolls into sight doesn't fade in as if it were new: only one that just arrived does.
   */
  const drawn = useRef<Set<string> | null>(null);
  const before = drawn.current;
  useEffect(() => {
    drawn.current = new Set(loaded.map((channel) => channel.id));
  }, [loaded]);

  const rows = { animateOrder, emphasis, view, delegating };
  return (
    <SectionPanel
      // Folded away with the panel, so a keyboard never tabs into rows nobody can see.
      hidden={hidden}
      title="Conversations"
      actions={
        // The sidebar's hover rather than `muted`, which is nearly the sidebar's own colour.
        // Its keys from the shortcuts registry, so the button says what the keys do here: ⌘N in
        // OpenBot Desktop on a Mac, and none in a browser, which keeps ⌘N for itself.
        <Button
          aria-label="New conversation"
          aria-keyshortcuts={hotkeyAriaShortcuts(getHotkey("new-chat"))}
          title={newConversationTitle()}
          className="hover:bg-foreground/5"
          size="icon"
          variant="ghost"
          render={(props) => (
            <Link
              {...props}
              to="/channel/new"
              activeProps={{
                className:
                  "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent",
              }}
            />
          )}
        >
          <IconMessagePlus />
        </Button>
      }
      accessory={accessory}
    >
      <SidebarContent
        className="scroll-fade-b"
        ref={scrollRoot}
        {...SCROLL_ROOT}
      >
        <SidebarMenu>
          <SidebarGroup className="gap-px pt-0">
            <SidebarMenuItem>
              <SearchInput
                aria-label="Search conversations"
                aria-describedby={
                  searching ? "conversation-search-scope" : undefined
                }
                className="bg-background text-sm rounded-lg h-9"
                onChange={(event) => changeSearch(event.target.value)}
                placeholder="Search…"
                value={search}
              >
                <InputGroupAddon>
                  <IconSearch />
                </InputGroupAddon>
              </SearchInput>
            </SidebarMenuItem>
            {/*
             * What is searched, said while somebody types: names and the recent lines the rows
             * show, not every message of every conversation. One character is not searched at
             * all, and says how many it takes, so a box that does nothing never looks broken.
             */}
            {searching ? (
              <p
                id="conversation-search-scope"
                className="px-2 pt-1.5 text-xs text-muted-foreground"
              >
                {searchable ? SEARCH_SCOPE : SEARCH_HINT}
              </p>
            ) : null}
          </SidebarGroup>
          {searching ? null : <ChiefOfStaffRows view={view} />}
        </SidebarMenu>
        {searching ? (
          searchable ? (
            <SearchResults
              view={view}
              emphasis={emphasis}
              delegating={delegating}
              settled={debouncedTerm === term}
              term={debouncedTerm}
            />
          ) : null
        ) : (
          <>
            {/*
             * TWO DIFFERENT NOTHINGS, AND SAYING THE WRONG ONE IS ALARMING. A roster nobody
             * has used yet needs telling how to start; a search that matches nothing says so
             * and quotes it back (see SearchResults). Told "you don't have channels yet" while
             * holding a typo, a person reads their conversations as gone.
             */}
            {saysLoadFailure && !roster && channels.isError ? (
              <div className="px-2 py-3 text-center">
                <p role="alert" className="mb-2 text-xs text-muted-foreground">
                  {loadFailure(
                    channels.error,
                    channels.error?.message ||
                      "Couldn't load your conversations.",
                  )}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full text-xs"
                  disabled={channels.isFetching}
                  onClick={() => void channels.refetch()}
                >
                  Try again
                </Button>
              </div>
            ) : null}
            {roster?.top && loaded.length === 0 ? (
              <div className="py-4">
                {/*
                 * Narrow at the sides (`px-2`, where `Empty` has 24px), so the panel at its
                 * floor still reads "No conversations yet" on one line, not a word a line.
                 */}
                <Empty className="border border-dashed min-h-[40dvh] px-2">
                  <EmptyHeader>
                    <EmptyTitle>No conversations yet</EmptyTitle>
                    <EmptyDescription className="text-pretty">
                      Start a conversation with a Bot and it shows up here.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </div>
            ) : null}
            {virtualized && roster ? (
              <VirtualRoster
                items={rosterItems(
                  { ...roster, channels: loaded },
                  pinnedAtTop.current,
                  channels.hasNextPage,
                  pinnedFirst,
                )}
                paging={channels}
                renderMore={() => (
                  <ChannelPagination
                    query={channels}
                    scrollRoot={scrollRoot}
                    searching={false}
                  />
                )}
                renderRow={(channel) => (
                  <ChannelRow
                    channel={channel}
                    {...rows}
                    animateOrder={false}
                    enter={before !== null && !before.has(channel.id)}
                  />
                )}
                view={view}
              />
            ) : (
              <>
                {pinned.length > 0 ? (
                  <RosterGroup label="Pinned" channels={pinned} {...rows} />
                ) : null}
                {recents.length > 0 || channels.hasNextPage ? (
                  <RosterGroup label="Recents" channels={recents} {...rows}>
                    <ChannelPagination
                      query={channels}
                      scrollRoot={scrollRoot}
                      searching={false}
                    />
                  </RosterGroup>
                ) : null}
              </>
            )}
          </>
        )}
      </SidebarContent>
    </SectionPanel>
  );
}
