import {
  type Query,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { getConversation } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import {
  deliverArtifactActivity,
  parseArtifactActivity,
  resyncArtifacts,
} from "@/lib/artifacts/activity";
import {
  HELD_OUT_NOW,
  holdOut,
  MEMBERSHIP_SUSPENDED_CLOSE,
  SSO_REQUIRED_CLOSE,
  SUSPENDED_NOW,
} from "@/lib/auth/held-out";
import { askWhoIsSignedIn, signedInNow } from "@/lib/auth/session-check";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { embedSocketRenewal } from "@/lib/embed/session";
import { groupKeys, membersChanged } from "@/lib/groups";
import { inBackground } from "@/lib/in-background";
import {
  applyHint,
  parseDataChanged,
  retimeReads,
} from "@/lib/live/apply-hints";
import { createResumeCursor } from "@/lib/live/resume-cursor";
import {
  liveNow,
  noteReadStarts,
  readBeforeLive,
  resync,
  resyncDelayMs,
} from "@/lib/live/resync";
import { deliverSharedLive, parseSharedLive } from "@/lib/live/shared-live";
import { mainChatKeys } from "@/lib/main-chat/queries";
import { modelKeys } from "@/lib/models/queries";
import { nudgeMoment } from "@/lib/notices";
import {
  isBotReply,
  noticeChannelEvent,
} from "@/lib/notifications/reply-notice";
import { currentOrganizationId } from "@/lib/organizations/current";
import { watchTaskEnds } from "@/lib/tasks/finished";
import {
  keepCardsWithList,
  patchTaskSteps,
  readTaskListsAgain,
  tasksMayHaveMoved,
  taskTurnEdge,
} from "@/lib/tasks/live";
import {
  conversationEventsUrl,
  holdingEventsSocket,
  takeEarlySocket,
} from "./early-socket";
import { forgetHeardBusy, noteBusyHeard, withOwnTurnHeld } from "./held-busy";
import { watchConversationView } from "./on-screen";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
  channelOf,
  heldRow,
  holdsRosterTop,
} from "./queries";
import {
  liftToTop,
  neverOnRoster,
  refreshRoster,
  rosterPatched,
} from "./roster-head";
import {
  carriedOn,
  leavesArchivedOut,
  patchRows,
  readAgain,
  readAgainWhenLanded,
} from "./row-lists";
import { type BotLine, botSaidOffTheList } from "./said-off-the-list";
import { noteUnreadChange, rowUnread } from "./unread";

/**
 * Keep the roster live.
 *
 * The query remains the source of truth; socket events only patch its cache. A reconnect picks up
 * where the socket left off where OpenBot can say what it missed (lib/live/resume-cursor.ts), and
 * otherwise reads the lists again to recover what was missed while disconnected.
 *
 * Two connections can drop and only one is this one. `onopen` covers this socket. The other is the
 * server's subscription to Postgres, which stays invisible here — so the server sends a resync when
 * it comes back, answered with the same refetch.
 */

/** The server saying it may have missed announcements, so the roster we hold may be wrong. */
export type ChannelResyncEvent = { resync: true };

/** What arrives on the socket. `resync` is the discriminant; an activity event never carries it. */
export type ChannelSocketMessage = ChannelActivityEvent | ChannelResyncEvent;

export function isResync(message: unknown): message is ChannelResyncEvent {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as ChannelResyncEvent).resync === true
  );
}

/**
 * Whether a parsed socket payload has the shape of anything this roster handles.
 *
 * The `try` around `JSON.parse` is not enough: `JSON.parse("null")` succeeds with
 * `null`, and `JSON.parse("5")` succeeds with `5`, and both used to reach `isResync`
 * — `null.resync` throwing a `TypeError` inside `onmessage` for the first, and a
 * spurious roster-wide refetch for the second when the channel id came back
 * `undefined`. Binary frames arrive as `Blob` rather than text and never parse.
 */
export function isChannelSocketMessage(
  value: unknown,
): value is ChannelSocketMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether an activity event is about the organization the person is working in.
 *
 * A person can be in several organizations, and the socket is theirs, not one organization's. An event that names
 * another organization (`organizationId`) is about a conversation this screen does not hold, and patching it in would
 * put that organization's preview in this one's sidebar, or refetch for a row that will never be here. An event that
 * names none, from a server older than this, is taken as it always was.
 */
function inOrganization(
  activity: { organizationId?: unknown },
  organization: string | undefined,
): boolean {
  return (
    typeof activity.organizationId !== "string" ||
    organization === undefined ||
    activity.organizationId === organization
  );
}

/**
 * Parse one socket frame into something the roster can act on, or `null` to drop it.
 *
 * Pure and exported so the drop rules are provable without a socket: unparseable
 * text, non-object JSON (`null`, numbers, strings, arrays), activity events with
 * no string channel id, and activity events about another organization than
 * `organization` are all ignored rather than crashing or refetching the roster.
 */
export function parseChannelSocketMessage(
  data: unknown,
  organization: string | undefined = currentOrganizationId(),
): ChannelSocketMessage | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isChannelSocketMessage(parsed)) return null;
  if (isResync(parsed)) return parsed;
  if (typeof parsed.channelId !== "string") return null;
  if (!inOrganization(parsed, organization)) return null;
  // Where the socket stands (lib/live/resume-cursor.ts), not what the conversation says: kept off its rows.
  if ("cursor" in parsed) {
    const { cursor: _cursor, ...activity } = parsed;
    return activity;
  }
  return parsed;
}

export type ChannelActivityEvent = {
  channelId: string;
  /**
   * The organization the conversation is in. Absent from a server older than this, and then the event is taken
   * whatever organization the person is working in (`inOrganization`).
   */
  organizationId?: string;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageAgentId: string | null;
  /**
   * The person who wrote the newest message when it is somebody other than this member, as the list's
   * `lastMessagePersonId`. Null for a Bot's, this member's own, or a notice. Absent from a server
   * older than this, and then the row knows nothing of it (`applyChannelEvent`).
   */
  lastMessagePersonId?: string | null;
  /**
   * How many messages have @mentioned this member since they last read the conversation, counting
   * this one, as the list's `unreadMentions`. Sent only on a newest message that mentions them;
   * absent on any other, and then the row keeps the count it has (the spread in `applyChannelEvent`).
   */
  unreadMentions?: number;
  /**
   * True when `lastMessage` is a notice and not a message, as the list's `lastMessageIsNotice`. It is
   * about this event's line only: absent, the line is a message.
   */
  lastMessageIsNotice?: boolean;
  /**
   * Who started the turn the newest message belongs to, as the list's `lastTurnInitiator`. Absent
   * from a server older than this, and then the row knows nothing of it (`applyChannelEvent`).
   */
  lastTurnInitiator?: string | null;
  /**
   * A Bot's reply, its first line as plain text, for the notice a reply raises while OpenBot is out
   * of sight. `lastMessage` runs every line into one. Only on a Bot's message, and absent from a
   * server older than this.
   */
  firstLine?: string;
  /**
   * What the channel is called now: a newly written summary, or a rename. Null when a cleared name
   * leaves it with no summary yet. Absent on an ordinary activity event.
   */
  summary?: string | null;
  /** A person's first words, newly written: the row's name until its summary. Absent otherwise. */
  opening?: string;
  /**
   * The channel is gone from the roster: every member's when it was deleted, or the one person's
   * taken out of (or leaving) a shared conversation, sent to them alone. Absent on an ordinary event.
   */
  deleted?: true;
  /** Present and true for a shared conversation (asyncapi.yaml, ConversationActivity.shared). */
  shared?: true;
  /**
   * Who is in the conversation changed, whoever changed it: its people and Bots are read again with
   * the transcript (`membersChanged` in lib/groups.ts), running reply or not. Absent on any other
   * event, and from a server older than this.
   */
  membersChanged?: true;
  /**
   * This member's pin, changed. Absent on an ordinary activity event.
   *
   * The server scopes a pin to the member who made it, so one arriving here is the reader's own,
   * made in another tab or on another replica.
   */
  pinned?: boolean;
  /**
   * A turn started or ended in this channel. Absent on an ordinary activity event.
   *
   * Carries no message: it patches only the row's `busy` flag, so the roster can show a working
   * indicator without disturbing the preview or the order.
   */
  busy?: boolean;
  /**
   * Everything the channel is waiting on now, replacing what the row held. Absent on an ordinary
   * activity event. Rides on every busy event, and alone on the one the server sends when a hop
   * settles without a turn starting or ending.
   */
  work?: ChannelWork[];
  /**
   * When the server read `work`, as fixed-width UTC that compares as a string. Two events can
   * arrive in the other order from the one they were read in, so a list older than the one already
   * held is ignored. See `newerWork`.
   */
  workAt?: string;
  /**
   * Who drives a shared conversation now, sent to everybody in it when somebody takes it over, with
   * `run` and, when a person drives it, `driverPersonId`. Absent on any other event.
   */
  driver?: string;
  driverPersonId?: string;
  run?: number;
};

/**
 * Who drives a conversation, from a live event, onto its read: kept only when the event's run is at
 * least the one held, as runs only go up, so an event that arrives late never puts back an older
 * driver. Returns the read it was given when nothing changes.
 */
export function applyDriverFrame<
  C extends { driver?: string; driverPersonId?: string; run?: number },
>(channel: C | undefined, activity: ChannelActivityEvent): C | undefined {
  if (!channel || activity.driver === undefined || activity.run === undefined)
    return channel;
  if (channel.run !== undefined && activity.run < channel.run) return channel;
  const { driverPersonId: _held, ...rest } = channel;
  return {
    ...rest,
    driver: activity.driver,
    ...(activity.driverPersonId !== undefined
      ? { driverPersonId: activity.driverPersonId }
      : {}),
    run: activity.run,
  } as C;
}

/**
 * Somebody took a conversation over or handed it back, here or in another tab or device: who drives
 * it, on its read, at once (`applyDriverFrame`). The event names the driver and the run, not whether
 * the person took it over, which is what offers Hand back (`canHandBack`): so the conversation is read
 * again, and every tab offers Hand back the moment the person drives what they took over, never only
 * after a reload.
 */
export function driverChanged(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
) {
  queryClient.setQueryData(
    channelKeys.detail(activity.channelId),
    (channel: AgentChannel | undefined) => applyDriverFrame(channel, activity),
  );
  void queryClient.invalidateQueries({
    queryKey: channelKeys.detail(activity.channelId),
    exact: true,
  });
}

/** The infinite query's cache, which holds pages rather than one array. */
type ChannelCache = { pages: ChannelPage[]; pageParams: unknown[] };

/**
 * Apply one event to the cached pages.
 *
 * Pure, and exported, because the patching rules are the whole of what a socket event does to the
 * screen and they should be provable without a socket. Returns the cache it was given when nothing
 * changed, so React re-renders nothing, and `"unknown"` when the event names a channel no page
 * holds — which the caller answers with a refetch rather than a patch.
 */
export function applyChannelEvent(
  data: ChannelCache,
  activity: ChannelActivityEvent,
): ChannelCache | "unknown" {
  const holdingPage = data.pages.findIndex((page) =>
    page.channels.some((channel) => channel.id === activity.channelId),
  );

  // Must run before the patch below, which spreads the event onto the existing row — reaching that
  // first would stamp `deleted: true` on the row instead of removing it. An unknown channel here is
  // already gone from this cache, so there is nothing to patch or invalidate for, unlike the
  // "unknown channel" case below for an ordinary event.
  if (activity.deleted) {
    if (holdingPage === -1) return data;
    const page = data.pages[holdingPage] as ChannelPage;
    const pages = data.pages.slice();
    pages[holdingPage] = {
      ...page,
      channels: page.channels.filter(
        (channel) => channel.id !== activity.channelId,
      ),
    };
    return { ...data, pages };
  }

  // An unknown channel id means the roster is stale; refetch rather than patch.
  if (holdingPage === -1) return "unknown";

  const page = data.pages[holdingPage] as ChannelPage;
  const index = page.channels.findIndex(
    (channel) => channel.id === activity.channelId,
  );
  const previous = page.channels[index];
  if (!previous) return data;

  /* One field, and no re-sort: naming a conversation is not something anybody said in it. */
  if (activity.summary !== undefined) {
    if (previous.summary === activity.summary) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, summary: activity.summary };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * An opening patches the one field too, for the same reason. It can come from a person's message
   * the server found stale as the last message, so the spread below would carry nulls onto the row.
   */
  if (activity.opening !== undefined) {
    if (previous.opening === activity.opening) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, opening: activity.opening };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * A pin patches the one field it is about.
   *
   * The spread below would carry this event's null message onto the row and wipe the preview the
   * roster renders. No re-sort either: a pin is not activity, and pinned rows are lifted at render
   * time by `pinnedFirst`, not by the order they sit in here.
   */
  if (activity.pinned !== undefined) {
    if (previous.pinned === activity.pinned) return data;
    const channels = page.channels.slice();
    channels[index] = { ...previous, pinned: activity.pinned };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  /*
   * A busy signal patches the one field it is about, and never re-sorts.
   *
   * The spread below would carry this event's null message onto the row and wipe the preview. Busy
   * is also not activity — a channel does not jump to the top of the roster because a turn started
   * in it — so the order is left exactly as it was.
   */
  if (activity.busy !== undefined || activity.work !== undefined) {
    const busy = activity.busy ?? previous.busy;
    const fresh = newerWork(previous, activity);
    const work = fresh ? activity.work : previous.work;
    if (
      (previous.busy ?? false) === (busy ?? false) &&
      sameWork(previous.work, work)
    )
      return data;
    const channels = page.channels.slice();
    channels[index] = {
      ...previous,
      ...(busy === undefined ? {} : { busy }),
      ...(work === undefined ? {} : { work }),
      ...(fresh && activity.workAt ? { workAt: activity.workAt } : {}),
    };
    const pages = data.pages.slice();
    pages[holdingPage] = { ...page, channels };
    return { ...data, pages };
  }

  // Preserve object identity for unchanged rows so memoized rows do not re-render.
  const next = page.channels.slice();
  /*
   * Who started the turn goes with the message it is about. An event that says nothing of it, from
   * a server older than `lastTurnInitiator`, leaves the row saying nothing either: the old message's
   * would be wrong for the new one. Whether the message was a notice goes with it too, always: an
   * event says so of a notice and says nothing of a reply. So does which other person wrote it: an
   * event from an older server says nothing of a person, and the last one's would mark this member's
   * own new message unread.
   */
  const {
    lastMessageIsNotice: _notice,
    lastMessagePersonId: _person,
    ...row
  } = previous;
  const { lastTurnInitiator: _initiator, ...unsaid } = row;
  next[index] = {
    ...(activity.lastTurnInitiator === undefined ? unsaid : row),
    ...activity,
  };
  next.sort(byRecency);

  // An event that changes nothing visible, a duplicate, or a report the server ignored as stale,
  // returns the original object, so React re-renders nothing at all.
  if (next.every((channel, at) => channel === page.channels[at])) return data;

  const pages = data.pages.slice();
  pages[holdingPage] = { ...page, channels: next };
  return { ...data, pages };
}

/**
 * The same list, entry for entry. Compared rather than replaced so an event that changes nothing
 * leaves the cache alone and the transcript does not re-render to draw the same rows.
 */
function sameWork(
  left: readonly ChannelWork[] | undefined,
  right: readonly ChannelWork[] | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return (
    a.length === b.length &&
    a.every(
      (entry, at) =>
        entry.key === b[at]?.key &&
        entry.since === b[at]?.since &&
        entry.botName === b[at]?.botName,
    )
  );
}

/**
 * Whether this event's work list should replace the one held.
 *
 * Only when it carries one, and was not read before the one already held. A list from a fetch has
 * no stamp and gives way to any event; an event without a stamp, from an older server, always
 * wins, as every event did before stamps.
 */
function newerWork(
  held: { workAt?: string },
  activity: ChannelActivityEvent,
): boolean {
  if (activity.work === undefined) return false;
  if (!held.workAt || !activity.workAt) return true;
  return activity.workAt >= held.workAt;
}

/**
 * Apply one event's work list to the open conversation's own read.
 *
 * The conversation screen reads the channel by id rather than from the roster: the roster is paged,
 * and the conversation somebody has open need not be on a page they have loaded. So the list is
 * patched there too, and only there when the event carries one.
 */
export function applyChannelWork(
  channel: AgentChannel | undefined,
  activity: ChannelActivityEvent,
): AgentChannel | undefined {
  if (!channel || !newerWork(channel, activity)) return channel;
  if (sameWork(channel.work, activity.work)) return channel;
  return {
    ...channel,
    work: activity.work,
    ...(activity.workAt ? { workAt: activity.workAt } : {}),
  };
}

/**
 * What one event says about the tasks this tab shows (lib/tasks/live.ts), and no more:
 * - a line said in a task's own conversation moves its last activity on its card, with no read;
 * - a turn starting or ending there reads that task again, once;
 * - the conversation's work changing with no turn moving (a task it asked for reported back, was
 *   steered or stopped) reads the task list, which lays its cards; only where no screen reads the
 *   list are that conversation's cards read, once each.
 *
 * The turns of the conversation that asked (the General Assistant answering, say) read no task: a task
 * of its moves in its own conversation, which says so. A read under way is never thrown away: it is
 * let finish and followed by one more, since it may have begun before the change.
 *
 * SEEN IN REAL USE: three short turns with the General Assistant read its tasks 42 times
 * from one tab. Every card of the conversation was read on each turn's start and end, on each work
 * event twice, on each hint, and every three seconds by each part that drew a task while it worked.
 */
export function refreshTaskCards(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  patchTaskSteps(queryClient, activity.channelId, activity.lastMessageAt);
  if (activity.busy !== undefined) {
    taskTurnEdge(queryClient, activity.channelId);
    return;
  }
  if (activity.work !== undefined)
    tasksMayHaveMoved(queryClient, activity.channelId);
}

/**
 * The Bot's line an event carries, when that is all it is about: null for a person's line, and for
 * an event about a name, a pin, a deletion or what the conversation waits on, which say nothing new.
 */
export function botLineOf(activity: ChannelActivityEvent): BotLine | null {
  if (
    activity.lastMessageAgentId === null ||
    activity.lastMessageAt === null ||
    activity.lastMessage === null ||
    activity.summary !== undefined ||
    activity.opening !== undefined ||
    activity.pinned !== undefined ||
    activity.deleted !== undefined ||
    activity.busy !== undefined ||
    activity.work !== undefined
  )
    return null;
  return {
    agentId: activity.lastMessageAgentId,
    at: activity.lastMessageAt,
    text: activity.lastMessage,
    ...(activity.lastMessageIsNotice ? { notice: true as const } : {}),
  };
}

/**
 * The event laid on the roster's cache, and nothing else: whether a page held the conversation, and
 * whether the pages held start at the top of the roster. With no roster read yet, it is "listed":
 * there is nothing to read again for.
 */
function patchRoster(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): { listed: boolean; top: boolean } {
  let listed = true;
  let top = true;
  queryClient.setQueryData(
    channelKeys.list(),
    (data: ChannelCache | undefined) => {
      if (!data) return data;
      top = holdsRosterTop(data);
      const patched = applyChannelEvent(data, activity);
      if (patched === "unknown") {
        listed = false;
        return data;
      }
      // Somebody spoke in it: to the top, from wherever further down it was (`liftToTop`).
      return saidSomething(activity)
        ? liftToTop(patched, activity.channelId)
        : patched;
    },
  );
  return { listed, top };
}

/** Events to lay on the roster again once its next page lands, by query. */
const patchAgainAfter = new WeakMap<Query, ChannelActivityEvent[]>();

/**
 * Lay these events on the roster again when the page being read lands. A next or earlier page is
 * added to the pages as they were when it was asked for, so a patch made meanwhile would be undone.
 * The events themselves are laid again, in order, rather than every page held being read again.
 */
function patchAgainWhenLanded(
  queryClient: QueryClient,
  query: Query,
  activity: ChannelActivityEvent,
): void {
  const waiting = patchAgainAfter.get(query);
  if (waiting) {
    waiting.push(activity);
    return;
  }
  patchAgainAfter.set(query, [activity]);
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return;
    stop();
    const events = patchAgainAfter.get(query) ?? [];
    patchAgainAfter.delete(query);
    for (const one of events) patchRoster(queryClient, one);
  });
}

/**
 * Apply one event to the list, and say so where the list cannot.
 *
 * The list is paged, so the cache holds pages rather than one array. The channel is patched inside
 * whichever page holds it and that page is re-sorted. A conversation somebody just spoke in moves to
 * the top of the first page from wherever further down it was (`liftToTop`): the server's cursors
 * are a keyset, so moving a row between pages leaves every next page where it was.
 *
 * A conversation no page holds has the first page read again for it (`refreshRoster`), not every
 * page held, and when the event is a Bot's line the conversation itself is told
 * (`said-off-the-list.ts`): a task's thread is never on a page, and is read through this alone.
 *
 * A patch made while the list is being read is not lost. A next page on its way lands on the pages
 * as they were when it was asked for, so the event is laid again once it lands. Any other read may
 * have begun before the change, and landing after the patch it would put the old row back, so the
 * list is read again. Found with a subagent and its parent named in the same pass, the subagent
 * first: its conversation was not on the list, so the list was read again; the parent's name
 * patched its row while that read was on its way, and the read put back the row with no name.
 * Nothing read the list again, so the sidebar called the parent by its first message until a reload.
 */
export function applyToRoster(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  // Held apart from the cache as well, so a read of the roster that says nothing of it keeps it.
  if (activity.busy !== undefined)
    noteBusyHeard(activity.channelId, activity.busy);
  // A run's end said while this tab's own turn goes on leaves its row working (`withOwnTurnHeld`).
  const shown = withOwnTurnHeld(activity);
  if (!shown) return;
  const { listed, top } = patchRoster(queryClient, shown);
  if (listed) {
    rosterPatched(queryClient);
    const list = queryClient
      .getQueryCache()
      .find({ queryKey: channelKeys.list(), exact: true });
    if (list?.state.fetchStatus === "fetching") {
      if (list.state.fetchMeta?.fetchMore)
        patchAgainWhenLanded(queryClient, list, shown);
      else readAgainWhenLanded(queryClient, list);
    }
    return;
  }
  /*
   * An unknown channel id means the roster is stale: its first page is read again, which is where a
   * conversation that was just spoken in now is (`refreshRoster`). Not every page it holds. With the
   * top of the roster let go of (scrolled far down), there is nothing to read: the conversation is
   * at the top, which is read fresh as the person scrolls back up to it.
   *
   * Nor for a conversation the roster never lists (`neverOnRoster`): a subthread or a task's thread,
   * which the first page read since somebody spoke in it still didn't hold. Each of its events used
   * to read the first page again, several times a turn.
   */
  if (
    top &&
    !heldAsSubthread(queryClient, activity.channelId) &&
    !neverOnRoster(queryClient, activity.channelId)
  )
    void refreshRoster(
      queryClient,
      saidSomething(activity) ? { lookFor: activity.channelId } : {},
    );
  const line = botLineOf(activity);
  if (line) botSaidOffTheList(activity.channelId, line);
}

/**
 * Whether this tab holds the conversation as one started from another (`originConversationId`): a
 * subthread or a task's thread, which the roster never lists, whatever is said in it.
 */
function heldAsSubthread(queryClient: QueryClient, channelId: string): boolean {
  const detail = queryClient.getQueryData<AgentChannel>(
    channelKeys.detail(channelId),
  );
  if (detail?.originConversationId) return true;
  for (const [, data] of queryClient.getQueriesData<ChannelCache>({
    queryKey: channelKeys.subthreadLists(),
  }))
    if (
      data?.pages?.some((page) =>
        page.channels.some(
          (row) => row.id === channelId && Boolean(row.originConversationId),
        ),
      )
    )
      return true;
  return false;
}

/**
 * Whether an event is something said in a conversation: the one kind that moves a conversation in a
 * list ordered by recency, so the one kind that can bring it onto a Bot's first page. A name, an
 * opening, a pin, busy and work patch a row where it is, and a deletion takes it out.
 */
function saidSomething(activity: ChannelActivityEvent): boolean {
  return (
    activity.deleted === undefined &&
    activity.summary === undefined &&
    activity.opening === undefined &&
    activity.pinned === undefined &&
    activity.busy === undefined &&
    activity.work === undefined
  );
}

/** The Bots in a conversation, as the roster holds it; undefined when the roster does not. */
function botsInConversation(
  queryClient: QueryClient,
  channelId: string,
): string[] | undefined {
  return queryClient
    .getQueryData<ChannelCache>(channelKeys.list())
    ?.pages.flatMap((page) => page.channels)
    .find((channel) => channel.id === channelId)?.agentIds;
}

/**
 * Apply one event to every Bot's list the Bots panel has open (`channelKeys.byBot`), as
 * {@link applyToRoster} does to the roster. A list that holds the conversation is patched in place. A
 * list that does not is read again only for something said in the conversation, and only when its
 * Bot is in it. Which Bots are in it is the roster's word (the event was just applied to it). When
 * the roster does not know the conversation either, it is being read again for it, and once that
 * read lands it says; a conversation it still does not hold (a subthread, a task's thread) is the
 * Bot's that spoke in it.
 *
 * Found in review: every busy, work or naming event on a conversation past a Bot's loaded rows read
 * that Bot's list again, and a task thread's events read every open Bot's list, each read cancelling
 * the one before (Show more's among them) and none of them ever bringing the row in.
 */
export function applyToBotLists(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  const moves = saidSomething(activity);
  const shown = withOwnTurnHeld(activity);
  if (!shown) return;
  const missing: { botId: string; query: Query }[] = [];
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: channelKeys.byBots() })) {
    const botId = query.queryKey[2];
    const data = query.state.data as ChannelCache | undefined;
    if (typeof botId !== "string" || !data) continue;
    const patched = applyChannelEvent(data, shown);
    if (patched !== "unknown") {
      /*
       * A patch reorders only the page that holds the row. Past a Bot's first page (after Show
       * more), a conversation with news could not reach the top that way, so the list is read again.
       */
      const holding = patched.pages.findIndex((page) =>
        page.channels.some((channel) => channel.id === activity.channelId),
      );
      if (holding > 0 && moves) readAgain(queryClient, query);
      else if (patched !== data)
        queryClient.setQueryData(query.queryKey, patched);
      continue;
    }
    if (moves) missing.push({ botId, query });
  }
  if (missing.length === 0) return;

  const readFor = (botIds: readonly string[]) => {
    for (const { botId, query } of missing)
      if (botIds.includes(botId)) readAgain(queryClient, query);
  };
  const known = botsInConversation(queryClient, activity.channelId);
  if (known) {
    readFor(known);
    return;
  }
  /*
   * A CONVERSATION THE ROSTER NEVER HOLDS IS STILL ITS BOT'S: a subthread and a task's thread are
   * listed under their Bot in the new design's Subthreads list (listConversations
   * `withSubthreads`), never on the roster. So where the roster doesn't know it, the Bot that spoke
   * is in it, and only that Bot's list is read again. SEEN IN REAL USE: a task
   * the Bot started and a subthread it asked in never appeared in the list until a reload.
   */
  const spoke = activity.lastMessageAgentId
    ? [activity.lastMessageAgentId]
    : [];
  const roster = queryClient
    .getQueryCache()
    .find({ queryKey: channelKeys.list(), exact: true });
  if (roster?.state.fetchStatus === "fetching") {
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.query !== roster || roster.state.fetchStatus === "fetching")
        return;
      stop();
      readFor(botsInConversation(queryClient, activity.channelId) ?? spoke);
    });
    return;
  }
  // No roster read to wait on, or one that doesn't hold it: the Bot that spoke is in the conversation.
  readFor(spoke);
}

/** Whether this tab knows the conversation for a Bot's main chat, which no list of subthreads holds. */
function isMainChat(queryClient: QueryClient, channelId: string): boolean {
  for (const [, id] of queryClient.getQueriesData<string>({
    queryKey: mainChatKeys.mains(),
  }))
    if (id === channelId) return true;
  const detail = queryClient.getQueryData<{ main?: boolean }>(
    channelKeys.detail(channelId),
  );
  if (detail?.main) return true;
  return (
    queryClient
      .getQueryData<ChannelCache>(channelKeys.list())
      ?.pages.some((page) =>
        page.channels.some(
          (channel) => channel.id === channelId && channel.main === true,
        ),
      ) ?? false
  );
}

/**
 * Apply one event to every list of subthreads the new design has read from the server (Home's and
 * each Bot's, `subthreadListInfiniteQueryOptions`), and read a list again where a patch can't say
 * what changed. A row it holds is patched in place, as every list's is. A list is read again, its
 * counts per driver with it, when:
 * - a subthread changed driver (a take over or a hand back, in any tab): it moves between the
 *   filter's choices, and their counts change;
 * - a conversation went (deleted, or left): one fewer to count. Its row leaves the list at once
 *   too, not when that read lands;
 * - somebody spoke in a conversation the list doesn't hold, other than a main chat: a new subthread
 *   or a Bot's newly handed-out work, or an older one coming to the top.
 */
export function applyToSubthreadLists(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  const shown = withOwnTurnHeld(activity);
  if (!shown) return;
  const lists = queryClient
    .getQueryCache()
    .findAll({ queryKey: channelKeys.subthreadLists() });
  if (lists.length === 0) return;
  const moved = activity.driver !== undefined || activity.deleted === true;
  const arrived =
    saidSomething(activity) && !isMainChat(queryClient, activity.channelId);
  for (const query of lists) {
    const data = query.state.data as ChannelCache | undefined;
    if (!data?.pages) continue;
    if (moved) {
      if (activity.deleted) {
        const patched = applyChannelEvent(data, shown);
        if (patched !== "unknown" && patched !== data)
          queryClient.setQueryData(query.queryKey, patched);
      }
      readAgain(queryClient, query);
      continue;
    }
    const patched = applyChannelEvent(data, shown);
    if (patched === "unknown") {
      if (arrived) readAgain(queryClient, query);
      continue;
    }
    const holding = patched.pages.findIndex((page) =>
      page.channels.some((channel) => channel.id === activity.channelId),
    );
    // Said something past the first page: it comes to the top, which only a read puts it at.
    if (holding > 0 && saidSomething(activity)) readAgain(queryClient, query);
    else if (patched !== data)
      queryClient.setQueryData(query.queryKey, patched);
  }
}

/**
 * Apply one event to every search held, in place: a search's rows are what the server matched,
 * so a conversation it does not hold is not read in, and none is moved. What a row says (its
 * newest line, its time, read or unread) is the same row's as in every other list.
 */
export function applyToSearches(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  const shown = withOwnTurnHeld(activity);
  if (!shown) return;
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: channelKeys.searches() })) {
    const data = query.state.data as ChannelCache | undefined;
    if (!data?.pages) continue;
    const patched = applyChannelEvent(data, shown);
    if (patched !== "unknown" && patched !== data)
      queryClient.setQueryData(query.queryKey, patched);
  }
}

/**
 * Apply one event to every list that shows conversations: Chats, each Bot's under it in the Bots
 * panel, and each search. A row the event turns unread (a Bot's new answer) or read is counted for
 * its Bots in the same tick (`noteUnreadChange`, lib/channels/unread.ts), so a Bot's row and the Bots
 * entry follow its conversations rather than the server's next count.
 */
export function applyToLists(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
): void {
  const before = rowUnread(queryClient, activity.channelId);
  // The row as it was before this event, for what an arrangement event changed (`applyArrangement`).
  const arranged =
    activity.pinned === undefined
      ? undefined
      : heldRow(queryClient, activity.channelId);
  applyToRoster(queryClient, activity);
  applyToBotLists(queryClient, activity);
  applyToSubthreadLists(queryClient, activity);
  applyToSearches(queryClient, activity);
  noteUnreadChange(queryClient, activity.channelId, before);
  if (activity.pinned !== undefined)
    void applyArrangement(queryClient, activity, arranged);
}

/**
 * THE PERSON'S OWN ARRANGEMENT OF A CONVERSATION CHANGED IN ANOTHER TAB: ITS PIN, ITS PLACE AMONG
 * THE PINS, ITS ARCHIVE, OR THE BOT IT IS WITH. The server tells the tabs with one frame for all of
 * them, the pin as it stands (`pinned`) and nothing else, and says an app that keeps the archive reads
 * it again. So on that frame alone, never on a turn's, the conversation is read once by its id. Its
 * Bots changed, it was carried on with another Bot: it leaves the old Bot's lists and joins the new
 * one's, and its screen starts over on the new Bot and thread (`carriedOn`). The archive it has now
 * is laid on its row in every list (`patchRows`): an archived one leaves every list that leaves
 * archived ones out, and one brought back returns, the list that no longer holds it read again for
 * it. Still archived, or still not, with its pin still on, and its Bot the same, the pins were put in
 * a new order, which only the server knows: the lists that draw pins first are read again, the roster
 * from its first page, where every pin is.
 *
 * As Slack tells every connection of a channel archived or unarchived (`channel_archive`,
 * `channel_unarchive`) and its clients update their lists from it.
 *
 * SEEN IN REAL USE (two tabs of one person): a subthread archived in one tab never left
 * the other tab's list; the pin the frame carried hadn't changed, so nothing was patched. A
 * conversation moved to another Bot stayed under the Bot it left until a reload.
 */
export async function applyArrangement(
  queryClient: QueryClient,
  activity: ChannelActivityEvent,
  before: ChannelSummary | undefined,
): Promise<void> {
  if (activity.pinned === undefined) return;
  let read: AgentChannel & { archivedAt?: string | null };
  try {
    read = channelOf(
      (
        await getConversation(organizationId(), activity.channelId, {
          fallback: "Couldn't load this conversation.",
        })
      ).conversation,
    );
  } catch {
    // Gone, or not reached: a deletion says so itself, and a reconnect reads every list again.
    return;
  }
  const moved =
    before !== undefined &&
    (before.agentIds.length !== read.agentIds.length ||
      before.agentIds.some((bot) => !read.agentIds.includes(bot)));
  if (moved) {
    carriedOn(queryClient, activity.channelId, read);
    inBackground(
      queryClient.invalidateQueries({
        queryKey: channelKeys.detail(activity.channelId),
      }),
      // The new Bot's default model is the conversation's now.
      queryClient.invalidateQueries({
        queryKey: modelKeys.conversation(activity.channelId),
      }),
    );
  }
  // A server without personal order keeps no archive: nothing more than the pin to lay.
  if (read.archivedAt === undefined) return;
  const archivedAt = read.archivedAt ?? null;
  patchRows(
    queryClient,
    activity.channelId,
    { archivedAt },
    { agentIds: read.agentIds },
  );
  const archiveChanged =
    before === undefined || Boolean(before.archivedAt) !== Boolean(archivedAt);
  if (moved || archiveChanged || !activity.pinned || !before?.pinned) return;
  void refreshRoster(queryClient);
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: channelKeys.all }))
    if (leavesArchivedOut(query.queryKey)) readAgain(queryClient, query);
}

/**
 * A conversation's read with the name an event gives it (a summary written, or first words): what
 * every list's row is patched with, so the heading over it says what its row says.
 */
export function withEventTitle<T extends AgentChannel>(
  channel: T,
  activity: Pick<ChannelActivityEvent, "summary" | "opening">,
): T {
  const summary =
    activity.summary !== undefined ? activity.summary : channel.summary;
  const opening = activity.opening ?? channel.opening;
  if (summary === channel.summary && opening === channel.opening)
    return channel;
  return { ...channel, summary, opening };
}

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

/**
 * How long to wait before reconnecting, after `attempt` tries in a row (0 for the first): a random
 * moment between now and a ceiling that doubles with each try, from half a second to thirty
 * ("full jitter", AWS Builders' Library, "Timeouts, retries and backoff with jitter").
 *
 * AT RANDOM, NOT AFTER A FIXED TIME. A deploy closes every person's socket in the same moment, and a
 * fixed wait brought every one of them back in the same moment too, each reading the server again on
 * opening: the server came back up to a crowd. Drawn at random, they come back spread over the wait.
 */
export function reconnectDelayMs(
  attempt: number,
  random: number = Math.random(),
): number {
  const ceiling = Math.min(FIRST_RETRY_MS * 2 ** attempt, MAX_RETRY_MS);
  return Math.round(ceiling * random);
}

/**
 * How seldom a socket that goes on being refused before it opens asks again who is signed in, once
 * OpenBot said somebody is: as seldom as the slowest reconnect.
 */
const ASK_AGAIN_MS = MAX_RETRY_MS;

export function useChannelEvents() {
  const queryClient = useQueryClient();
  const router = useRouter();

  /*
   * Which kinds of change this server sends as hints (`lib/live/hinted.ts`): read here, where the
   * hints are heard, so it is known on every page that hears them.
   */
  const sent = useQuery(deploymentCapabilitiesQueryOptions(), queryClient).data
    ?.dataChanged;
  const sentKey = sent?.join(" ");
  // Known now: the reads already polling for a kind the server sends stop, at once.
  useEffect(() => {
    if (sentKey !== undefined) retimeReads(queryClient);
  }, [sentKey, queryClient]);

  /*
   * A task's end, however it was heard (its row's read, the socket's word that work moved, a hint),
   * reads again everything the end brings: the result in the conversation that asked and what the
   * task made (lib/tasks/finished.ts).
   */
  useEffect(() => watchTaskEnds(queryClient), [queryClient]);
  // Every card of a task laid from the task list's answer, so a word that tasks moved reads the list once.
  useEffect(() => keepCardsWithList(queryClient), [queryClient]);

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let readTimer: number | undefined;
    /** Reconnects tried in a row since the socket was last open. */
    let attempts = 0;
    /** Whether this socket has been open before, so an opening is a reconnect. */
    let wasOpen = false;
    let stopped = false;
    // Embedded, a socket refused for want of a session renews it once and opens again at once.
    const renewal = embedSocketRenewal();
    /** When this socket last asked who is signed in, after being refused before it opened. */
    let askedAt: number | undefined;
    /** Waiting for somebody to be signed in again, after OpenBot said nobody is. */
    let stopWaiting: (() => void) | undefined;
    /** Telling the open socket what this page shows (`on-screen.ts`), until it closes. */
    let stopTellingView: (() => void) | undefined;
    /** Whether the next `connect` is this screen's first, which takes the socket opened early. */
    let firstConnect = true;
    /** Where the socket left off, named again as it reopens (lib/live/resume-cursor.ts). */
    const resume = createResumeCursor();
    /**
     * Whether the read waiting is only this opening's, after a reconnect: the one an answer of
     * `resumed: true` makes needless, as everything missed was just sent again.
     */
    let readOnlyForOpening = false;

    const retryLater = () => {
      if (stopped) return;
      retryTimer = window.setTimeout(connect, reconnectDelayMs(attempts));
      attempts += 1;
    };

    /*
     * Nobody signed in: not reconnected. The app runs its gate again (`SignedOutWatch`), which takes
     * the tab to signing in, and this screen goes with it. Should the gate keep the tab (OpenBot
     * Desktop renewed its sign-in), the socket opens again once somebody is signed in.
     */
    const waitForSignIn = () => {
      if (stopped || stopWaiting) return;
      const stop = queryClient.getQueryCache().subscribe(() => {
        if (!signedInNow(queryClient)) return;
        stop();
        stopWaiting = undefined;
        attempts = 0;
        connect();
      });
      stopWaiting = stop;
    };

    /**
     * Refused before it opened. A browser never shows the page why, so OpenBot is asked who is
     * signed in (`askWhoIsSignedIn`): on the first refusal since the socket was last open, and then
     * no more often than {@link ASK_AGAIN_MS}. Nobody: wait for a sign-in; anything else: as before.
     */
    const refusedBeforeOpening = () => {
      const now = Date.now();
      if (askedAt !== undefined && now - askedAt < ASK_AGAIN_MS) {
        retryLater();
        return;
      }
      askedAt = now;
      askWhoIsSignedIn(queryClient).then((answer) => {
        if (stopped) return;
        if (answer === "signed-out") waitForSignIn();
        else retryLater();
      }, retryLater);
    };

    /** Where in the order of reads started the socket was last live (`liveNow`). */
    let live = 0;
    /** Whether the read waiting follows a reconnect or the server's resync, not the first opening. */
    let missed = false;
    /**
     * Nothing said while the socket wasn't live was heard: everything it keeps current that was read
     * before it was live is read again (`lib/live/resync.ts`). After a reconnect or the server's resync,
     * an artifact open on screen is read again with it, and the hint listeners are told.
     */
    const readAgain = () => {
      // Called off (`resumed`): everything it would have read again was sent again instead.
      if (readTimer === undefined) return;
      readTimer = undefined;
      readOnlyForOpening = false;
      if (missed) resyncArtifacts();
      void resync(queryClient, live, { missed });
      missed = false;
    };
    /**
     * That read, after a random moment (`resyncDelayMs`): what every open tab does at once, after a
     * deploy or a resync, is spread out rather than sent together. One wait at a time, so a socket that
     * drops and comes back again before it reads, or does so before its first opening's read, reads
     * once, as of the latest time it was live.
     */
    const readAgainSoon = (after: {
      missed: boolean;
      live?: number;
      opening?: boolean;
    }) => {
      live = after.live ?? liveNow();
      missed ||= after.missed;
      if (readTimer !== undefined) {
        // Waiting for more than an opening now: an answer of `resumed` no longer calls it off.
        readOnlyForOpening &&= after.opening === true;
        return;
      }
      readOnlyForOpening = after.opening === true;
      readTimer = window.setTimeout(readAgain, resyncDelayMs());
    };

    /**
     * OpenBot sent again everything this socket missed (`resumed: true`): the read this reconnect was
     * waiting on is called off, so a short drop reads nothing afresh. An artifact open on screen is
     * read again still, as what changes on one is never sent again. Not resumed, or no answer from an
     * OpenBot from before it, and the read goes ahead as it always did.
     */
    const resumed = () => {
      if (readTimer === undefined || !readOnlyForOpening) return;
      window.clearTimeout(readTimer);
      readTimer = undefined;
      readOnlyForOpening = false;
      if (missed) resyncArtifacts();
      missed = false;
    };

    const connect = () => {
      if (stopped) return;
      let opened = false;
      /*
       * The first time, the socket the sign-in gate opened before the page's first reads
       * (`early-socket.ts`), with what it heard until now; after that, and where there is none, one
       * of this screen's own, as always, naming where the last one left off.
       */
      const early = firstConnect ? takeEarlySocket() : undefined;
      firstConnect = false;
      socket =
        early?.socket ?? new WebSocket(conversationEventsUrl(resume.query()));
      /*
       * Where in the order of reads started the socket went live, for an opening heard before this
       * screen took it (`Heard`): the moment it went live, not the moment it is handled here.
       */
      let heardLive: number | undefined;

      const opening = socket;
      socket.onopen = () => {
        const liveAt = heardLive ?? liveNow();
        opened = true;
        renewal.opened();
        attempts = 0;
        askedAt = undefined;
        /*
         * What this page shows, and whether the person can see it, told now and on every change
         * (`conversationView`), so the server counts a run as watched only while its own
         * conversation is in front of them. A server from before it ignores it.
         */
        stopTellingView?.();
        stopTellingView = watchConversationView((view) => {
          try {
            opening.send(JSON.stringify({ type: "conversationView", ...view }));
          } catch {
            // Closing as it is told: the next socket is told as it opens.
          }
        });
        /*
         * A turn's end said while the socket was down was never heard, so what it said before is
         * let go of: the read below is the best word there is. This tab's own turns stay held.
         */
        forgetHeardBusy();
        /*
         * Recover events missed while the socket was not live, after a random moment, since a deploy
         * brings every tab back. On the first opening, only the conversations and their lists, and
         * only if one was read before it went live: the sign-in gate lets the page's reads go once
         * the socket it opened early is live (`early-socket.ts`), so on a load they all start after,
         * and nothing is read again. An artifact open on screen reads again as it always has.
         */
        if (wasOpen) readAgainSoon({ missed: true, opening: true });
        else {
          resyncArtifacts();
          if (readBeforeLive(queryClient, liveAt))
            readAgainSoon({ missed: false, live: liveAt });
        }
        wasOpen = true;
      };

      socket.onmessage = (message) => {
        /*
         * Where the socket stands (lib/live/resume-cursor.ts): a message already acted on, sent
         * again on resuming and live as well, is dropped; the answer to opening says whether what was
         * missed was all sent again.
         */
        const place = resume.take(message.data);
        if (place.kind === "again") return;
        if (place.kind === "answer") {
          if (place.answer.resumed === true) resumed();
          // Not resumed: what this opening waits on is read, whatever a later opening answers.
          else if (place.answer.resumed === false) readOnlyForOpening = false;
          return;
        }
        /*
         * What changed on an artifact this person has open (lib/artifacts/activity.ts): its own
         * listeners take it, and the roster never sees it. It names no conversation.
         */
        const artifact = parseArtifactActivity(message.data);
        if (artifact) {
          deliverArtifactActivity(artifact);
          return;
        }
        /*
         * Something the person sees outside their conversations changed (lib/live/apply-hints.ts):
         * the reads of that kind are read again. It names no conversation.
         */
        const hint = parseDataChanged(message.data, currentOrganizationId());
        if (hint) {
          applyHint(queryClient, hint);
          return;
        }
        /*
         * A shared conversation's turn, who has it open, who is typing (lib/live/shared-live.ts): the
         * conversation on screen takes it, and a turn changing state reads the conversation again.
         * It names no `channelId`, so it is never conversation activity.
         */
        const shared = parseSharedLive(message.data);
        if (shared) {
          deliverSharedLive(shared);
          if (shared.kind === "turn")
            void queryClient.invalidateQueries({
              queryKey: groupKeys.detail(shared.conversationId),
            });
          return;
        }
        const parsed = parseChannelSocketMessage(message.data);
        if (!parsed) return;

        // Refetch rather than patch: there is no delta to apply. Checked before anything reads
        // `channelId`, because this message has none.
        if (isResync(parsed)) {
          // The server may have missed telling what changed, hints among it.
          readAgainSoon({ missed: true });
          return;
        }

        const activity = parsed;
        /*
         * Somebody, here or anywhere, changed who is in it: its members are read with it this time,
         * though a reply is running and those reads skip them. Before the read below asks for it.
         */
        if (activity.membersChanged === true)
          membersChanged(queryClient, activity.channelId);
        // A group conversation's shared transcript moves with the same events; refetch it if open.
        void queryClient.invalidateQueries({
          queryKey: groupKeys.detail(activity.channelId),
        });

        applyToLists(queryClient, activity);

        // A Bot's reply, while OpenBot is out of sight: the notice, when the person allowed them.
        noticeChannelEvent(activity, queryClient, (channelId) => {
          void router.navigate({
            to: "/channel/$channelId",
            params: { channelId },
          });
        });

        refreshTaskCards(queryClient, activity);

        /*
         * A turn ended, or a Bot said something: a routine's run or a long task may just have
         * finished, which is a win a nudge may follow. The preferences are read again a moment
         * later, once the server has written the run's outcome (`lib/notices.ts`), from a tab the
         * person can see and at most every few minutes (`heard`). Nothing is read where no nudge
         * could come of it.
         */
        if (activity.busy === false || isBotReply(activity))
          nudgeMoment(queryClient, { afterMs: 1500, heard: true });

        if (activity.work !== undefined) {
          queryClient.setQueryData(
            channelKeys.detail(activity.channelId),
            (channel: AgentChannel | undefined) =>
              applyChannelWork(channel, activity),
          );
        }

        /*
         * Named, or its first words written: on its read too, as on every list, so a screen open on
         * it is headed by the name its row shows. FOUND ON STAGING (2026-12-31): a subthread a Bot
         * started, named after it was opened, stayed headed "New subthread" over its subject; a
         * task's thread is on no roster page, so nothing but its read could name it.
         */
        if (activity.summary !== undefined || activity.opening !== undefined) {
          queryClient.setQueryData(
            channelKeys.detail(activity.channelId),
            (channel: AgentChannel | undefined) =>
              channel ? withEventTitle(channel, activity) : channel,
          );
        }

        // Somebody took a conversation over or handed it back (`driverChanged`).
        if (activity.driver !== undefined) driverChanged(queryClient, activity);

        /*
         * What a conversation waits on moved with no turn starting or ending: a task it started
         * reported back, or the person told one something in its thread. Its task cards read
         * their tasks again, so a card open here says so at once, not on its next slow read.
         */
        // The task lists, whose answer lays the cards (`refreshTaskCards` above).
        if (activity.work !== undefined && activity.busy === undefined)
          readTaskListsAgain(queryClient);

        /*
         * A tab looking at the channel somebody just deleted in another tab.
         *
         * The tab that issued the delete moves itself once the request returns. Every other tab only
         * ever hears about it here, and dropping the row without moving leaves that tab on a route
         * whose channel no longer resolves: an error, or an empty conversation, depending on which
         * query answers first.
         *
         * Read off the router at event time rather than through `useParams`, so the effect does not
         * have to be torn down and reconnected on every navigation just to keep this value fresh.
         */
        /*
         * A SHARED CONVERSATION STAYS, AND SAYS THEY NO LONGER HAVE ACCESS, as Slack and Google Docs
         * switch the open view at once. Its read, asked again above, is refused as not found, and the
         * screen says so with the way back, and leaves every live run it followed
         * (components/channels/group-chat.tsx). Moved away instead, the person was left wondering
         * where it went.
         */
        if (activity.deleted && !activity.shared) {
          const { pathname } = router.state.location;
          if (
            pathname === `/channel/${activity.channelId}` ||
            pathname === `/group/${activity.channelId}`
          ) {
            void router.navigate({ to: "/" });
          }
        }
      };

      // WebSocket needs explicit reconnect handling.
      socket.onclose = (event) => {
        stopTellingView?.();
        stopTellingView = undefined;
        if (stopped) return;
        /*
         * The organization began to hold the person out until they sign in through their company: the server ends the
         * socket so, and would refuse it again. Not reconnected; the app gives way to the held page at once.
         */
        if (event.code === SSO_REQUIRED_CLOSE) {
          holdOut(HELD_OUT_NOW);
          return;
        }
        // Likewise when an admin suspended the person.
        if (event.code === MEMBERSHIP_SUSPENDED_CLOSE) {
          holdOut(SUSPENDED_NOW, "suspended");
          return;
        }
        if (!opened) {
          renewal.closedBeforeOpening().then((renewed) => {
            if (stopped) return;
            if (renewed) connect();
            else refusedBeforeOpening();
          }, refusedBeforeOpening);
          return;
        }
        retryLater();
      };

      /*
       * What the socket opened early heard before this screen took it, handled now, in order, as if
       * heard here: its opening, every frame, and a close (a refusal among them).
       */
      for (const one of early?.heard ?? []) {
        if (stopped) return;
        if (one.kind === "open") {
          heardLive = one.live;
          opening.onopen?.(new Event("open"));
          heardLive = undefined;
        } else if (one.kind === "message")
          opening.onmessage?.({ data: one.data } as MessageEvent);
        else {
          opening.onclose?.({
            code: one.code,
            reason: one.reason,
            wasClean: one.wasClean,
          } as CloseEvent);
          return;
        }
      }
    };

    // While this screen holds a socket, the sign-in gate opens none: one socket a tab.
    const release = holdingEventsSocket();
    /*
     * Noted before the socket is asked for, so a read asked once it is live is known to be (`resync`).
     * A socket the gate opened early was noted from its opening on, and this takes over from it.
     */
    const stopNoting = noteReadStarts(queryClient);
    connect();

    return () => {
      release();
      stopped = true;
      stopNoting();
      stopWaiting?.();
      stopTellingView?.();
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      if (readTimer !== undefined) window.clearTimeout(readTimer);
      // Cleared first: the close below must not schedule a reconnect for a screen that is gone.
      if (socket) socket.onclose = null;
      socket?.close();
    };
  }, [queryClient, router]);
}

/**
 * Most recent first, where starting a conversation counts as activity.
 *
 * Deliberately the same rule the roster query uses, `coalesce(last_message_at, created_at) desc` in
 * channels/routes.ts. If these two disagree the list reorders itself the moment an event arrives,
 * which looks like rows jumping for no reason.
 */
function byRecency(left: ChannelSummary, right: ChannelSummary) {
  const at = (channel: ChannelSummary) =>
    channel.lastMessageAt ?? channel.createdAt;
  return at(right).localeCompare(at(left));
}
