import {
  IconLayoutCollage,
  IconMessagePlus,
  IconSearch,
} from "@/components/icons";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useRef } from "react";
import { SectionPanel } from "@/components/layout/section-panel";
import {
  COMMAND_MENU_KEYS,
  HotkeyKeys,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
} from "@/lib/channels/queries";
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
import { loadFailure } from "@/lib/load-failure";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Separator } from "../ui/separator";
import { Channel } from "./channel";
import { ChannelPagination } from "./channel-pagination";

/**
 * Cap layout animation because `layout` measures every animated row on each reorder.
 */
const MAX_ANIMATED_ROWS = 60;

/**
 * The loaded roster, narrowed to what the person typed.
 *
 * Matches the channel's name, its summary, its opening and the last message, because those are the
 * things the row can actually show — searching against something invisible returns results a person
 * cannot account for. The opening and the last message are included because one of them is what the
 * second line draws until the conversation has been named.
 *
 * Only what is loaded. This sidebar has no box of its own: its Search row opens the command menu,
 * which asks the server and searches the whole history. The alternate skins' rosters still narrow
 * their loaded rows with this.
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

/**
 * Whether a Bot has said something this member has not had on screen yet.
 *
 * A Bot's message, and only a Bot's: your own message carries a null agent id and reading your own
 * words needs no marker. ISO-8601 strings compare correctly as strings, which is the same bet the
 * server's recency sort already makes.
 */
export function hasUnseenActivity(channel: ChannelSummary): boolean {
  if (channel.lastMessageAgentId === null || channel.lastMessageAt === null) {
    return false;
  }
  return (
    channel.lastReadAt === null || channel.lastMessageAt > channel.lastReadAt
  );
}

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

/** Unseen activity somewhere you are not looking. The open channel never shows the dot. */
export function isUnread(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): boolean {
  return channel.id !== openChannelId && hasUnseenActivity(channel);
}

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
  layout = "sidebar",
  divided = false,
}: {
  channel: ChannelSummary;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
  view: ConversationView;
  delegating: readonly string[];
  /** In the sidebar, or a row of the Conversations page's card (see `Channel`). */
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
  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      initial={{
        opacity: 0,
        transform: shouldReduceMotion ? "none" : "translateY(-8px)",
      }}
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
        unread={unread}
        // A turn running, work the conversation waits on (a hop, a routine), or a task it handed out.
        busy={isWorking(channel, delegating)}
        status={workStatus(channel, delegating) ?? undefined}
      />
    </motion.div>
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
 * The Conversations section's panel.
 *
 * At the top, three rows with words on them: New conversation and its shortcut, Search and its
 * shortcut, and Artifacts. Search opens the command menu, which searches every conversation on the
 * server. Under them the conversations, pinned under Pinned, the rest newest first under Recents.
 */
export function ConversationsPanel({
  hidden = false,
  accessory,
  saysLoadFailure = false,
}: {
  hidden?: boolean;
  /** At the end of the title's row: the phone app's account button. */
  accessory?: ReactNode;
  /**
   * Whether a first page that could not be read is said, with Try again: on the phone app's Chats
   * tab, where this panel is the whole page and an empty one would read as no conversations.
   */
  saysLoadFailure?: boolean;
}) {
  const emphasis = useMessageListEmphasis();
  const [view] = useConversationView();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const delegating =
    useQuery(delegatingConversationsQueryOptions()).data ?? NONE_DELEGATING;
  const scrollRoot = useRef<HTMLDivElement>(null);
  const visibleChannels = pinnedFirst(channels.data ?? []);
  const pinned = visibleChannels.filter((channel) => channel.pinned);
  const recents = visibleChannels.filter((channel) => !channel.pinned);
  const animateOrder = (channels.data?.length ?? 0) <= MAX_ANIMATED_ROWS;
  const rows = { animateOrder, emphasis, view, delegating };

  return (
    <SectionPanel
      // Folded away with the panel, so a keyboard never tabs into rows nobody can see.
      className="group-data-[collapsible=icon]:hidden"
      hidden={hidden}
      title="Conversations"
      accessory={accessory}
    >
      <SidebarContent ref={scrollRoot} className="scroll-fade-b">
        <SidebarGroup className="pt-0">
          <SidebarMenu className="gap-px">
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-keyshortcuts="Shift+N"
                render={(props) => (
                  <Link
                    {...props}
                    activeProps={{ className: "bg-foreground/5" }}
                    to="/channel/new"
                  >
                    <IconMessagePlus className="size-4 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      New conversation
                    </span>
                    {/* No keyboard on a phone, so no keys to show. */}
                    <HotkeyKeys className="max-md:hidden" hotkey="new-chat" />
                  </Link>
                )}
              />
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-keyshortcuts={COMMAND_MENU_KEYS}
                onClick={openCommandMenu}
              >
                <IconSearch className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">Search</span>
                <HotkeyKeys className="max-md:hidden" hotkey="command-menu" />
              </SidebarMenuButton>
            </SidebarMenuItem>
            {/*
             * What Bots made in these conversations, kept as things of their own: the Artifacts
             * page, the one destination in this panel that is not a conversation.
             */}
            <SidebarMenuItem>
              <SidebarMenuButton
                render={(props) => (
                  <Link
                    {...props}
                    activeProps={{ className: "bg-foreground/5" }}
                    to="/artifacts"
                  >
                    <IconLayoutCollage className="size-4 text-muted-foreground" />
                    <span className="min-w-0 truncate">Artifacts</span>
                  </Link>
                )}
              />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        {saysLoadFailure && !channels.data && channels.isError ? (
          <SidebarGroup className="pt-0">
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
          </SidebarGroup>
        ) : null}
        {channels.data?.length === 0 ? (
          <SidebarGroup className="pt-0">
            {/*
             * Narrow at the sides (`px-2`, where `Empty` has 24px), so the panel at its floor
             * still reads "No conversations yet" on one line, not a word a line.
             */}
            <Empty className="border border-dashed min-h-[40dvh] px-2">
              <EmptyHeader>
                <EmptyTitle>No conversations yet</EmptyTitle>
                <EmptyDescription className="text-pretty">
                  Start a conversation with a Bot and it shows up here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </SidebarGroup>
        ) : null}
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
      </SidebarContent>
    </SectionPanel>
  );
}
