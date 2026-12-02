import { useInfiniteQuery } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import {
  Redirect,
  router,
  Stack,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";
import { Button } from "heroui-native/button";
import {
  memo,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  type ListRenderItem,
  Pressable,
  View,
} from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useCSSVariable } from "uniwind";
import {
  ApiError,
  type ConversationMessage,
  ME,
  ORGANIZATION_ID,
} from "../src/api";
import { decideApproval } from "../src/api/generated/approvals/approvals";
import { callComponentFunction } from "../src/api/generated/components/components";
import {
  listConversationMessages,
  markConversationRead,
  sendConversationMessage,
  stopConversationRun,
} from "../src/api/generated/conversations/conversations";
import type { Approval } from "../src/api/generated/model";
import {
  approvalChange,
  approvalChoices,
  approvalDetails,
  approvalTitle,
  DECISION_LABELS,
  type PhoneDecision,
} from "../src/approval-words";
import { authClient } from "../src/auth";
import { useChatFiles, useChatModel } from "../src/chat-extras";
import {
  BotOrb,
  Composer,
  cn,
  DecisionCard,
  Icon,
  KeyboardBar,
  Message,
  MessageDay,
  MessageEvent,
  MessageWorking,
  Notice,
  Screen,
  StepsLine,
  Text,
} from "../src/components";
import {
  type Answer,
  answersIn,
  DrawnCards,
  DrawnContext,
  type DrawnSetting,
  drawable,
} from "../src/gallery";
import {
  IconAlertCircle,
  IconChevronRight,
  IconClock,
  IconTool,
} from "../src/icons";
import {
  arriving,
  asMessages,
  caughtUp,
  type Held,
  type LiveRuns,
  liveAnswers,
  reduce,
  sentAgain,
  settle,
  stopOffer,
} from "../src/live-run";
import { type LiveStore, liveStore, useLive } from "../src/live-store";
import {
  joined,
  moved,
  newestSettled,
  type Seam,
  withNewer,
} from "../src/message-pages";
import { conversationOf, showConversation } from "../src/on-screen";
import { measure, useOrbFlight, type ViewHandle } from "../src/orb-flight";
import { KINDS, queries } from "../src/queries";
import { queryClient, readAgain } from "../src/query-client";
import { connectAiRouteFor } from "../src/setup";
import { useLoad } from "../src/use-load";
import { watchConversationLive } from "../src/watch-conversation";
import { dayAndTime } from "../src/when";

/** Messages this far apart get the day and time over the later one. */
const PAUSE_MS = 30 * 60 * 1000;
/** The newest messages, read when the conversation opens and again each time it moves: several screens of a chat. */
const NEWEST_PAGE = 50;
/** The older messages read each time the person scrolls up to the oldest one drawn. */
const OLDER_PAGE = 50;
/**
 * How long after a run's end the messages are read by this screen, when nothing has read them since: the conversation
 * events socket reads them as soon as the server keeps the reply, and this is only for when it couldn't.
 */
const UNHEARD_END_MS = 3_000;

/**
 * Reads of the newest page and the ends of runs, numbered in the order they happen: a read numbered after a run's end
 * began after it, so a reply it holds with the same words is that run's, not an older one that said the same.
 */
let order = 0;
const nextInOrder = () => {
  order += 1;
  return order;
};

type Item =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "message";
      key: string;
      message: ConversationMessage;
      /** Drawn from the live run, not yet read back. */
      live: boolean;
    }
  | { kind: "steps"; key: string; steps: string[] }
  | { kind: "approval"; key: string; request: Approval };

type MessageItem = Extract<Item, { kind: "message" }>;

const NO_ITEMS: Item[] = [];
const NO_MESSAGES: readonly ConversationMessage[] = [];
const NO_PAGES: readonly { messages: readonly ConversationMessage[] }[] = [];

/** Each message's row in the list, kept while the message is, so a row drawn once isn't drawn again for nothing. */
const readRows = new WeakMap<ConversationMessage, MessageItem>();
const liveRows = new WeakMap<ConversationMessage, MessageItem>();
function messageItem(message: ConversationMessage, live: boolean): MessageItem {
  const rows = live ? liveRows : readRows;
  let item = rows.get(message);
  if (!item) {
    item = { kind: "message", key: message.id, message, live };
    rows.set(message, item);
  }
  return item;
}
const liveItem = (message: ConversationMessage) => messageItem(message, true);
const keyOf = (item: Item) => item.key;

/**
 * A step a Bot took rather than something it said: a tool's own line, or a finished reply that only
 * called tools. A run of them folds into one line, as the web app's transcript folds them. A reply
 * that drew cards is not a step: its cards are drawn.
 */
function stepWords(message: ConversationMessage): string[] | null {
  if (message.role === "tool") return [message.text || "Used a tool."];
  if (drawable(message).length > 0) return null;
  if (
    message.role === "bot" &&
    !message.text &&
    message.status !== "queued" &&
    message.status !== "running" &&
    message.status !== "waiting" &&
    message.status !== "failed"
  )
    return message.toolCalls && message.toolCalls > 1
      ? [`Used ${message.toolCalls} tools.`]
      : ["Used a tool."];
  return null;
}

/**
 * The rows for what was read, newest first, as an inverted list draws from the bottom up: the day and time after a
 * pause, a run of steps folded into one line, and each message. What a live run writes and the person's own message on
 * its way go in front of these: they have no time and are never steps, so they change nothing here.
 */
function rowsOf(read: readonly ConversationMessage[]): Item[] {
  const out: Item[] = [];
  let previous = 0;
  for (let index = read.length - 1; index >= 0; index -= 1) {
    const message = read[index] as ConversationMessage;
    const at = message.createdAt ? Date.parse(message.createdAt) : Number.NaN;
    if (!Number.isNaN(at) && (out.length === 0 || at - previous > PAUSE_MS))
      out.push({
        kind: "day",
        key: `day:${message.id}`,
        label: dayAndTime(message.createdAt),
      });
    if (!Number.isNaN(at)) previous = at;
    const steps = stepWords(message);
    const last = out[out.length - 1];
    if (steps && last?.kind === "steps") last.steps.push(...steps);
    else if (steps)
      out.push({ kind: "steps", key: `steps:${message.id}`, steps });
    else out.push(messageItem(message, false));
  }
  return out.reverse();
}

/** What the screen's parts read of the live runs (../src/live-store.ts). */
const everyRun = (runs: LiveRuns) => runs;
const anyRun = (runs: LiveRuns) => runs.length > 0;
const anyWriting = (runs: LiveRuns) => runs.some((run) => !run.ended);

const sameSet = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  one.size === other.size && [...one].every((id) => other.has(id));
const sameAnswers = (
  one: ReadonlyMap<string, Answer>,
  other: ReadonlyMap<string, Answer>,
) =>
  one.size === other.size &&
  [...one].every(
    ([id, answer]) => JSON.stringify(other.get(id)) === JSON.stringify(answer),
  );
type Offer = ReturnType<typeof stopOffer>;
const sameOffer = (one: Offer, other: Offer) =>
  one === other ||
  (one !== null &&
    other !== null &&
    one.stopping === other.stopping &&
    one.runs.length === other.runs.length &&
    one.runs.every((id, at) => id === other.runs[at]));

/** The newest page of a conversation's messages, and when the read of it began (`nextInOrder`). */
type NewestPage = Awaited<ReturnType<typeof listConversationMessages>> & {
  readAt: number;
};

/**
 * A conversation: the Bot at the top, what was said, and the message box. The person's messages
 * sit on the right in a quiet bubble; a Bot's are plain text, as on the web app. A conversation
 * with several Bots names the one the next message goes to, and lets the person pick another.
 */
export default function ConversationScreen() {
  const {
    channelId,
    agentId: requestedAgentId,
    draft,
  } = useLocalSearchParams<{
    channelId: string;
    agentId?: string;
    draft?: string;
  }>();
  const { data: session, isPending } = authClient.useSession();
  const [agentId, setAgentId] = useState("");
  // A Bot page's "Add routine" arrives with its sentence started for the person to finish.
  const [text, setText] = useState(draft ?? "");
  const [error, setError] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  // A message the server took, drawn until the messages read back hold it: a Bot can start on it before they do.
  const [delivered, setDelivered] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const list = useRef<FlatList<Item>>(null);
  // The orb an empty conversation opens with, and its place in the header: the first message flies it up.
  const introOrb = useRef<ViewHandle>(null);
  const headerOrb = useRef<ViewHandle>(null);
  const fly = useOrbFlight();
  // What goes with the next message: files, held by the server as they are picked, and the model it runs on.
  const chatFiles = useChatFiles(channelId ?? "");
  const chatModel = useChatModel(
    channelId ?? "",
    Boolean(session && channelId),
  );
  const keyboard = useReanimatedKeyboardAnimation();
  const aboveKeyboard = useAnimatedStyle(() => ({
    paddingBottom: Math.abs(keyboard.height.value),
  }));
  const [flying, setFlying] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const channels = useLoad(
    queries.conversation(channelId ?? ""),
    Boolean(session && channelId),
  );
  const conversation = channels.data?.conversation;
  const bots = useLoad(queries.bots(), Boolean(session));
  // The Bot the next message goes to is always one in this conversation: opening another conversation on this screen
  // (a link, a notification) picks again rather than keep the last one's Bot.
  useEffect(() => {
    if (conversation && !conversation.botIds.includes(agentId))
      setAgentId(
        requestedAgentId && conversation.botIds.includes(requestedAgentId)
          ? requestedAgentId
          : (conversation.botIds[0] ?? ""),
      );
  }, [conversation, agentId, requestedAgentId]);
  // Two or more Bots is a group: one transcript for all of them, read and written without naming one Bot.
  const isGroup = (conversation?.botIds.length ?? 0) > 1;
  const person = session?.user.id;
  /*
   * The newest page: read whole the first time, then brought up to date as the socket says it moved, a run's
   * end among it, never on a timer. Brought up to date, only what was said since the newest message that stands as it
   * will stay is asked for (../src/message-pages.ts), not the whole page again. An OpenBot that doesn't know `after`
   * answers the newest page, which is taken as before; one that refuses it (the message went), or more said than one
   * answer holds, reads the newest page whole. The older pages still carry on from where the whole read ended.
   */
  const historyKey = [
    "conversations",
    channelId ?? "",
    "messages",
    isGroup ? null : agentId,
  ];
  const history = useLoad<NewestPage>(
    {
      queryKey: historyKey,
      queryFn: async () => {
        const readAt = nextInOrder();
        const asked = {
          ...(isGroup ? {} : { botId: agentId }),
          limit: NEWEST_PAGE,
        };
        const held = queryClient.getQueryData<NewestPage>(historyKey);
        const after = held ? newestSettled(held.messages) : undefined;
        if (held && after) {
          const answer = await listConversationMessages(
            ORGANIZATION_ID,
            channelId ?? "",
            { ...asked, after },
          ).catch((failure: unknown) => {
            if (failure instanceof ApiError && failure.status === 400)
              return null;
            throw failure;
          });
          const merged = answer
            ? withNewer(held.messages, after, answer)
            : null;
          // Nothing new keeps the same list, so nothing drawn from it changes.
          if (merged?.kind === "newer")
            return merged.messages === held.messages
              ? { ...held, readAt }
              : { ...held, messages: [...merged.messages], readAt };
          if (answer && merged?.kind === "page") return { ...answer, readAt };
        }
        const page = await listConversationMessages(
          ORGANIZATION_ID,
          channelId ?? "",
          asked,
        );
        return { ...page, readAt };
      },
    },
    Boolean(session && conversation && (isGroup || agentId)),
  );
  const newest = history.data?.messages;
  /*
   * The older pages, read as the person scrolls up to them and never again: kept apart from the conversation's own keys,
   * so its activity reads only the newest page, and let go once the conversation closes. Another conversation, Bot or
   * person starts again from the newest page.
   */
  const pagesFor = `${channelId ?? ""}|${isGroup ? "" : agentId}|${person ?? ""}`;
  const older = useInfiniteQuery({
    queryKey: [
      "olderMessages",
      channelId ?? "",
      isGroup ? null : agentId,
      person ?? null,
    ],
    queryFn: ({ pageParam }) =>
      listConversationMessages(ORGANIZATION_ID, channelId ?? "", {
        ...(isGroup ? {} : { botId: agentId }),
        limit: OLDER_PAGE,
        cursor: pageParam,
      }),
    initialPageParam: history.data?.nextCursor ?? "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: false,
    gcTime: 0,
  });
  // Where the older pages meet the newest: what new messages push out of the newest page stays drawn there.
  const [seam, setSeam] = useState<Seam | null>(null);
  const here = seam?.key === pagesFor ? seam : null;
  if (here && newest && here.newest !== newest) setSeam(moved(here, newest));
  const olderPages = here ? older.data?.pages : undefined;
  const carried = here?.carried;
  const read = useMemo(
    () =>
      newest
        ? joined(newest, carried ?? NO_MESSAGES, olderPages ?? NO_PAGES)
        : NO_MESSAGES,
    [newest, carried, olderPages],
  );
  const paging = useRef({ older, newestPage: history.data, pagesFor, here });
  paging.current = { older, newestPage: history.data, pagesFor, here };
  // The person reached the oldest message drawn: read the page before it, once.
  const loadOlder = useCallback(() => {
    const now = paging.current;
    if (now.older.isFetching) return;
    const pages = now.older.data?.pages;
    if (pages ? !now.older.hasNextPage : !now.newestPage?.nextCursor) return;
    // The first older page carries on from the newest page as it is now.
    if (!pages && !now.here && now.newestPage)
      setSeam({
        key: now.pagesFor,
        newest: now.newestPage.messages,
        carried: NO_MESSAGES,
      });
    void now.older.fetchNextPage({ cancelRefetch: false });
  }, []);
  /*
   * The Bot's runs as they happen (../src/watch-conversation.ts): "Working…" the moment one starts, and its words as they
   * come, where the reloads above would show them all at once some seconds after. Each event is folded in as it comes,
   * and the conversation is drawn again at most once a frame (../src/live-store.ts). A run that ended stays drawn until
   * the messages read back hold what it wrote, and then goes. A server or a connection that can't do this leaves the
   * reloads as they were.
   */
  const [store] = useState(liveStore);
  const watcher = useRef<{ reconnect(): void } | null>(null);
  // When the last run's end was heard (nextInOrder): a read numbered after it was made after the run ended.
  const runEnded = useRef(0);
  // The newest page as last read, and when that read began (nextInOrder).
  const lastRead = useRef<{ read: readonly ConversationMessage[]; at: number }>(
    {
      read: NO_MESSAGES,
      at: 0,
    },
  );
  lastRead.current = {
    read: newest ?? NO_MESSAGES,
    at: history.data?.readAt ?? 0,
  };
  // The runs Stop was pressed for: they are ending on the server, and the button waits for them.
  const [stopAsked, setStopAsked] = useState<ReadonlySet<string>>(new Set());
  // Read through a ref, so the socket isn't opened again each time the read changes who it reads for.
  const reloadConversation = useRef(channels.refresh);
  reloadConversation.current = channels.refresh;
  useEffect(() => {
    if (!channelId || !person) return;
    store.changeNow(() => []);
    setDelivered(null);
    setStopAsked(new Set());
    const held = (): Held => ({
      read: lastRead.current.read,
      afterEnd: lastRead.current.at > runEnded.current,
    });
    // What the thread replays when the socket joins is gathered and drawn once, not event by event, onto the runs
    // being drawn when it began: one of those that ended while the socket was away stays drawn.
    let replay: { before: LiveRuns; runs: LiveRuns } | null = null;
    // The one read after a run's end that nothing else read for (UNHEARD_END_MS).
    let settleLater: ReturnType<typeof setTimeout> | undefined;
    const watch = watchConversationLive(channelId, {
      onEvent(event, replayed) {
        const ends =
          event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
        if (replayed) {
          const before = replay?.before ?? store.heard();
          replay = { before, runs: reduce(replay?.runs ?? before, event) };
          return;
        }
        /*
         * The end of a run reads nothing by itself: the server says the conversation moved once it keeps the reply (the
         * conversation events socket, ../src/live-updates.ts), and that one read replaces the live copy. Until the
         * messages hold what the run wrote, it stays drawn. Should nothing have been read since the end a little later
         * (the events socket was away, or is still opening again), the messages are read once then.
         */
        if (ends) {
          const endedAt = nextInOrder();
          runEnded.current = endedAt;
          if (settleLater) clearTimeout(settleLater);
          settleLater = setTimeout(() => {
            settleLater = undefined;
            if (lastRead.current.at < endedAt)
              readAgain([...KINDS.conversations, channelId]);
          }, UNHEARD_END_MS);
        }
        store.change((runs) =>
          ends ? settle(reduce(runs, event), held()) : reduce(runs, event),
        );
        if (event.type === "RUN_STARTED") void reloadConversation.current();
      },
      onCaughtUp() {
        const before = replay?.before ?? store.heard();
        const replayed = replay?.runs ?? before;
        replay = null;
        const drawn = new Set(before.map((run) => run.id));
        if (
          replayed.some(
            (run) =>
              run.ended &&
              before.some((was) => was.id === run.id && !was.ended),
          )
        )
          runEnded.current = nextInOrder();
        // A run that ended while the socket was away, which the messages don't hold yet: read them again.
        if (
          settle(
            replayed.filter((run) => run.ended && !run.error),
            { read: lastRead.current.read, afterEnd: true },
          ).length > 0
        )
          readAgain([...KINDS.conversations, channelId]);
        store.changeNow(() => settle(caughtUp(replayed, drawn), held()));
      },
    });
    watcher.current = watch;
    return () => {
      watcher.current = null;
      if (settleLater) clearTimeout(settleLater);
      watch.stop();
    };
  }, [channelId, person, store]);
  // Each read of the newest page: a run that ended goes once the messages hold what it wrote.
  useEffect(() => {
    if (newest)
      store.changeNow((runs) =>
        settle(runs, {
          read: newest,
          afterEnd: (history.data?.readAt ?? 0) > runEnded.current,
        }),
      );
  }, [newest, history.data?.readAt, store]);
  /*
   * In front of the person: a notification about this conversation shows nothing and brings what it
   * says in at once, and what the Bot said is marked read, as the web app marks the conversation it
   * shows. Read only while the app is open on this screen, so a reply that lands with the phone
   * locked is still unread, and still told about, until they come back to it.
   */
  const [inFront, setInFront] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (!channelId) return;
      const leave = showConversation(channelId);
      setInFront(AppState.currentState === "active");
      const appState = AppState.addEventListener("change", (state) =>
        setInFront(state === "active"),
      );
      const arrived = Notifications.addNotificationReceivedListener(
        (notification) => {
          if (conversationOf(notification.request.content.data) === channelId)
            void history.refresh();
        },
      );
      return () => {
        leave();
        setInFront(false);
        appState.remove();
        arrived.remove();
      };
    }, [channelId, history.refresh]),
  );
  // Whether this OpenBot lets a person stop a Bot's run (runStop): Stop is offered only then.
  const runStop =
    useLoad(queries.deployment(), Boolean(person)).data?.runStop === true;
  const newestId = newest?.[0]?.id;
  useEffect(() => {
    if (inFront && channelId && newestId)
      void markConversationRead(ORGANIZATION_ID, channelId).catch(() => {});
  }, [inFront, channelId, newestId]);
  const botIds = conversation?.botIds;
  const botList = bots.data;
  const botsHere = useMemo(
    () =>
      (botIds ?? []).map((id) => {
        const bot = botList?.find((item) => item.id === id);
        return {
          id,
          name: bot?.name ?? "Bot",
          seed: bot?.avatarSeed || id,
          // What the Bot does, as the web app's introduction says it.
          about:
            [bot?.title, bot?.roleDescription]
              .filter((part) => part?.trim())
              .join(" · ") || undefined,
        };
      }),
    [botIds, botList],
  );
  const current = botsHere.find((bot) => bot.id === agentId);
  // Who said a line: in a group, the Bot the message names; elsewhere, the one Bot. One object for each, kept.
  const speakers = useMemo(
    () =>
      new Map<string, Speaker>(
        botsHere.map((bot) => [bot.id, { seed: bot.seed, name: bot.name }]),
      ),
    [botsHere],
  );
  const currentSpeaker = speakers.get(agentId) ?? NO_SPEAKER;
  const working = Boolean(conversation?.work?.length);
  const runsWriting = useLive(store, anyWriting);
  const readWriting = useMemo(
    () =>
      (newest ?? []).some(
        (message) =>
          message.status === "queued" || message.status === "running",
      ),
    [newest],
  );
  const replyUnderway = runsWriting || readWriting;
  // What a Bot asked the person to approve in this chat, decided right here as on the web app.
  const inbox = useLoad(queries.approvalInbox(), Boolean(session));
  const threadId = conversation?.threadId;
  const waitingHere = useMemo(
    () =>
      (inbox.data?.requests ?? []).filter(
        (request) =>
          request.status === "pending" &&
          Boolean(threadId) &&
          request.action.threadId === threadId,
      ),
    [inbox.data, threadId],
  );
  const [deciding, setDeciding] = useState(false);
  const refreshInbox = inbox.refresh;
  const refreshHistory = history.refresh;
  const decide = useCallback(
    async (id: string, decision: PhoneDecision) => {
      setDeciding(true);
      setError("");
      try {
        await decideApproval(ORGANIZATION_ID, ME, id, { decision });
        await Promise.all([refreshInbox(), refreshHistory()]);
      } catch (failure) {
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't save your decision. Try again.",
        );
      } finally {
        setDeciding(false);
      }
    },
    [refreshInbox, refreshHistory],
  );
  /*
   * What the Bot's cards share: which ones are still streaming their arguments, what the person answered the
   * questions among them (a live run's results, else what the read messages say), how a report reads its figures, and
   * the Bots' names.
   */
  const readReport = useCallback<NonNullable<DrawnSetting["readReport"]>>(
    async (botId, name, args) => {
      try {
        const result = await callComponentFunction(
          ORGANIZATION_ID,
          botId || agentId,
          "showActivityReport",
          { function: name, arguments: args },
        );
        return result.allowed
          ? { allowed: true, data: result.data }
          : { allowed: false, reason: result.reason ?? undefined };
      } catch (failure) {
        return {
          allowed: false,
          reason:
            failure instanceof Error
              ? failure.message
              : "Couldn't read that data. Try again in a moment.",
        };
      }
    },
    [agentId],
  );
  const botName = useCallback(
    (id: string) => botList?.find((bot) => bot.id === id)?.name,
    [botList],
  );
  const readAnswers = useMemo(() => answersIn(read.slice().reverse()), [read]);
  // Newest first, as the API answers and as an inverted list draws from the bottom up.
  const readRowsNow = useMemo(() => rowsOf(read), [read]);
  // While the person's own message is still on its way it is drawn last; the Bot's reply joins after it.
  const deliveredMessage = useMemo<ConversationMessage | null>(
    () =>
      delivered && {
        id: delivered.id,
        role: "person",
        personId: null,
        botId: null,
        text: delivered.text,
        status: "completed",
        createdAt: null,
      },
    [delivered],
  );
  const mineItems = useMemo(
    () =>
      deliveredMessage &&
      !(newest ?? []).some((message) => message.id === deliveredMessage.id)
        ? [messageItem(deliveredMessage, false)]
        : NO_ITEMS,
    [deliveredMessage, newest],
  );
  // What a Bot here is waiting on the person to decide sits at the end, where they are reading.
  const approvalItems = useMemo<Item[]>(
    () =>
      waitingHere
        .map((request) => ({
          kind: "approval" as const,
          key: `approval:${request.id}`,
          request,
        }))
        .reverse(),
    [waitingHere],
  );
  /*
   * Stop, while a Bot's run here is live and this OpenBot offers it, in a conversation with one Bot: the server keeps
   * no run record for a group, so it could stop nothing there. Every live run is stopped with one press. The runs then
   * end over the socket as usual, and the conversation is read again.
   */
  const offerNow = useCallback(
    (runs: LiveRuns) => stopOffer(runs, { runStop, group: isGroup }, stopAsked),
    [runStop, isGroup, stopAsked],
  );
  const offer = useLive(store, offerNow, sameOffer);
  async function stop() {
    const runs = offer?.runs ?? [];
    if (!channelId || runs.length === 0) return;
    setStopAsked((asked) => new Set([...asked, ...runs]));
    setError("");
    const results = await Promise.allSettled(
      runs.map((runId) =>
        stopConversationRun(ORGANIZATION_ID, channelId, runId),
      ),
    );
    // A run the server no longer knows (404) has nothing left to stop.
    const failed = results.flatMap((result, index) =>
      result.status === "rejected" &&
      !(result.reason instanceof ApiError && result.reason.status === 404)
        ? [{ runId: runs[index] as string, reason: result.reason as unknown }]
        : [],
    );
    if (failed.length === 0) return;
    setStopAsked((asked) => {
      const next = new Set(asked);
      for (const { runId } of failed) next.delete(runId);
      return next;
    });
    const reason = failed[0]?.reason;
    setError(
      reason instanceof Error && reason.message
        ? reason.message
        : "Couldn't stop the Bot. Try again.",
    );
  }
  // Something is drawn: what was read, the person's message, a decision, or a live run while nothing is being sent.
  const anyLive = useLive(store, anyRun);
  const drawnAnything =
    readRowsNow.length > 0 ||
    mineItems.length > 0 ||
    approvalItems.length > 0 ||
    (!sending && anyLive);
  // A conversation with something in it shows who it is with in the header from the start.
  useEffect(() => {
    if (drawnAnything && !flying) setRevealed(true);
  }, [drawnAnything, flying]);
  const empty = Boolean(history.data && current) && !drawnAnything && !sending;
  const onReview = useCallback(
    () =>
      router.push({
        pathname: "/approvals",
        params: { channelId },
      }),
    [channelId],
  );
  const decidingHere = waitingHere.length > 0;
  // Each row of the list. It stays the same function while what the rows show of the conversation does.
  const renderItem = useCallback<ListRenderItem<Item>>(
    ({ item }) =>
      item.kind === "day" ? (
        <MessageDay label={item.label} />
      ) : item.kind === "steps" ? (
        <StepsLine steps={item.steps} />
      ) : item.kind === "approval" ? (
        <ApprovalHere
          request={item.request}
          botName={
            botsHere.find((bot) => bot.id === item.request.action.botId)?.name
          }
          busy={deciding}
          onDecide={decide}
        />
      ) : (
        <MessageLine
          message={item.message}
          bot={
            (isGroup &&
              item.message.botId &&
              speakers.get(item.message.botId)) ||
            currentSpeaker
          }
          // A live reply doesn't say which Bot in a group is writing it: it is named once it is read back.
          named={isGroup && !item.live}
          decidingHere={decidingHere}
          onReview={onReview}
        />
      ),
    [
      botsHere,
      deciding,
      decide,
      isGroup,
      speakers,
      currentSpeaker,
      decidingHere,
      onReview,
    ],
  );
  const header = useMemo(
    () =>
      sending ? (
        <Message from="person" text={sending} pending />
      ) : working && current && !replyUnderway ? (
        // The Bot is at work in this conversation with no reply of its own on screen yet.
        <MessageWorking
          seed={current.seed}
          name={current.name}
          label="Working…"
        />
      ) : undefined,
    [sending, working, current, replyUnderway],
  );
  const muted = useCSSVariable("--color-muted") as string | undefined;
  // Over the oldest message drawn: the older ones on their way, or why they didn't come.
  const footer = useMemo(
    () =>
      here && older.isFetching ? (
        <ActivityIndicator
          color={muted}
          accessibilityLabel="Loading earlier messages"
          className="self-center"
        />
      ) : here && older.isError ? (
        <Notice
          message="Couldn't load earlier messages."
          action={
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              onPress={loadOlder}
            >
              Try again
            </Button>
          }
        />
      ) : undefined,
    [here, older.isFetching, older.isError, muted, loadOlder],
  );
  const headerOptions = useMemo(
    () => ({
      // Who the conversation is with, as iMessage heads one: their orbs, and their names under them.
      title: conversation?.name ?? current?.name ?? "",
      headerTitleAlign: "center" as const,
      headerTitle: () =>
        botsHere.length ? (
          <ConversationHeading
            onPress={() =>
              isGroup
                ? router.push({
                    pathname: "/conversation-info",
                    params: { channelId },
                  })
                : router.push({
                    pathname: "/bot",
                    params: { botId: agentId },
                  })
            }
            bots={botsHere}
            current={agentId}
            working={working}
            conversationName={conversation?.name}
            revealed={revealed}
            orbRef={headerOrb}
          />
        ) : null,
    }),
    [
      conversation?.name,
      current?.name,
      botsHere,
      isGroup,
      channelId,
      agentId,
      working,
      revealed,
    ],
  );
  if (!session && !isPending) return <Redirect href="/" />;

  async function send() {
    if (!text.trim() || (!agentId && !isGroup) || sending) return;
    const pendingText = text;
    // The first message: the Bot's orb leaves the middle of the page and settles into the header.
    if (empty && current && !revealed) {
      const [from, to] = await Promise.all([
        measure(introOrb.current),
        measure(headerOrb.current),
      ]);
      if (from && to) {
        setFlying(true);
        void fly({ seed: current.seed, name: current.name, from, to }).then(
          () => {
            setRevealed(true);
            setFlying(false);
          },
        );
      } else setRevealed(true);
    }
    setSending(pendingText);
    // What they send shows at once, wherever they had scrolled to: the newest end is offset 0.
    list.current?.scrollToOffset({ offset: 0, animated: true });
    setError("");
    setText("");
    try {
      const id = Crypto.randomUUID();
      await sendConversationMessage(ORGANIZATION_ID, channelId, {
        id,
        text: pendingText,
        // A group's message goes to every Bot in it; another conversation's to its one Bot.
        ...(isGroup ? {} : { botId: agentId }),
      });
      setDelivered({ id, text: pendingText });
      // A failure already seen goes once something new is sent, so it isn't drawn after it.
      store.changeNow(sentAgain);
      chatFiles.sent();
      // A conversation's first message gives its socket something to join.
      watcher.current?.reconnect();
      await history.refresh();
    } catch (failure) {
      // What they wrote goes back in the box, so nothing is lost; a first message that didn't go leaves the
      // conversation as it was, its Bot in the middle of the page.
      setText(pendingText);
      if (!drawnAnything) setRevealed(false);
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't send your message. Try again.",
      );
    } finally {
      setSending(null);
    }
  }

  return (
    <Screen>
      <Stack.Screen options={headerOptions} />
      {/*
       * The page makes room for the keyboard by its own height: the conversation reaches the bottom of the window
       * on both platforms, so the message box rides exactly on the keyboard. (A KeyboardAvoidingView measured itself
       * from under the header on Android and left the box behind the keyboard.)
       */}
      <Animated.View style={aboveKeyboard} className="flex-1">
        <View className="flex-1">
          <Transcript
            store={store}
            list={list}
            newest={newest ?? NO_MESSAGES}
            readRows={readRowsNow}
            mineItems={mineItems}
            approvalItems={approvalItems}
            readAnswers={readAnswers}
            readReport={readReport}
            botName={botName}
            renderItem={renderItem}
            header={header}
            footer={footer}
            onLoadOlder={loadOlder}
            sending={Boolean(sending)}
          />
          {/* An empty conversation opens on the Bot: its orb, its name and what it does, in the middle of the page. */}
          {empty && current ? (
            <Animated.View
              pointerEvents="none"
              exiting={FadeOut.duration(180)}
              className="absolute inset-0 items-center justify-center gap-4 px-10"
            >
              <View className="flex-row">
                <View
                  ref={introOrb}
                  collapsable={false}
                  style={{ opacity: flying ? 0 : 1 }}
                >
                  <BotOrb seed={current.seed} name={current.name} size={88} />
                </View>
                {/* A group shows up to four of its Bots, the one the flight carries up first. */}
                {isGroup
                  ? botsHere
                      .filter((bot) => bot.id !== current.id)
                      .slice(0, 3)
                      .map((bot) => (
                        <View key={bot.id} className="-ml-6">
                          <BotOrb seed={bot.seed} name={bot.name} size={88} />
                        </View>
                      ))
                  : null}
              </View>
              <View className="items-center gap-1.5">
                <Text variant="title" className="text-center">
                  {isGroup
                    ? botsHere.map((bot) => bot.name).join(", ")
                    : current.name}
                </Text>
                {isGroup ? (
                  <Text tone="muted" className="text-center">
                    A group chat: every Bot here reads what you send, and each
                    answers in turn.
                  </Text>
                ) : current.about ? (
                  <Text tone="muted" className="text-center">
                    {current.about}
                  </Text>
                ) : null}
              </View>
            </Animated.View>
          ) : null}
        </View>
        <KeyboardBar className="px-3 pt-1">
          <View className="gap-2">
            <Notice
              message={
                error ||
                chatFiles.error ||
                channels.error ||
                history.error ||
                undefined
              }
            />
            {conversation && !conversation.active ? (
              <Notice
                tone="info"
                message="This chat has ended. Start a new one from the Bot's page."
              />
            ) : null}
            <Composer
              value={text}
              onChangeText={setText}
              onSend={() => void send()}
              placeholder={
                isGroup
                  ? "Message the group"
                  : `Message ${current?.name ?? "this Bot"}`
              }
              disabled={!conversation?.active || (!agentId && !isGroup)}
              sending={Boolean(sending)}
              autoFocus={Boolean(draft)}
              onAttach={(from) => void chatFiles.attach(from)}
              files={chatFiles.files}
              onRemoveFile={chatFiles.remove}
              models={chatModel}
              stop={
                offer
                  ? {
                      onStop: () => void stop(),
                      stopping: offer.stopping,
                      label: "Stop the Bot",
                    }
                  : undefined
              }
            />
          </View>
        </KeyboardBar>
      </Animated.View>
    </Screen>
  );
}

/**
 * The conversation's list: what was read, and in front of it what a live run is writing, the person's message on its
 * way and the decisions waiting on them. It alone follows the live runs (../src/live-store.ts), at most once a frame;
 * the rest of the screen is drawn again only when what it shows changes. Each row is drawn again only when its own
 * message is.
 */
const Transcript = memo(function Transcript({
  store,
  list,
  newest,
  readRows,
  mineItems,
  approvalItems,
  readAnswers,
  readReport,
  botName,
  renderItem,
  header,
  footer,
  onLoadOlder,
  sending,
}: {
  store: LiveStore;
  list: RefObject<FlatList<Item> | null>;
  /** The newest page as read: what a live run wrote that it already holds is drawn from it, not again. */
  newest: readonly ConversationMessage[];
  readRows: Item[];
  mineItems: Item[];
  approvalItems: Item[];
  readAnswers: ReadonlyMap<string, Answer>;
  readReport: DrawnSetting["readReport"];
  botName: (id: string) => string | undefined;
  renderItem: ListRenderItem<Item>;
  header: ReactElement | undefined;
  footer: ReactElement | undefined;
  onLoadOlder: () => void;
  /** The person's message is on its way: the Bot's reply joins after it. */
  sending: boolean;
}) {
  const runs = useLive(store, everyRun);
  const liveItems = useMemo(
    () => (sending ? NO_ITEMS : asMessages(runs, newest).map(liveItem)),
    [runs, newest, sending],
  );
  const items = useMemo(
    () =>
      approvalItems.length + liveItems.length + mineItems.length === 0
        ? readRows
        : [...approvalItems, ...liveItems, ...mineItems, ...readRows],
    [approvalItems, liveItems, mineItems, readRows],
  );
  // The cards' setting changes only when what it says does, so a card is drawn again only when it changes.
  const arrivingNow = useLive(store, arriving, sameSet);
  const answeredLive = useLive(store, liveAnswers, sameAnswers);
  const answers = useMemo(() => {
    if (answeredLive.size === 0) return readAnswers;
    const all = new Map(readAnswers);
    for (const [id, answer] of answeredLive) all.set(id, answer);
    return all;
  }, [readAnswers, answeredLive]);
  const setting = useMemo<DrawnSetting>(
    () => ({ arriving: arrivingNow, answers, readReport, botName }),
    [arrivingNow, answers, readReport, botName],
  );
  return (
    <DrawnContext.Provider value={setting}>
      <FlatList
        ref={list}
        className="flex-1"
        inverted
        data={items}
        keyExtractor={keyOf}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        // Drawn bottom up, so a long conversation opens at its newest message; a short one is pushed to the top
        // rather than hanging at the bottom over an empty page.
        contentContainerClassName="grow justify-end gap-5 px-4 py-5"
        ListHeaderComponent={header}
        // The top of an inverted list: the older messages are read once the person scrolls near it.
        ListFooterComponent={footer}
        onEndReached={onLoadOlder}
        onEndReachedThreshold={0.5}
        renderItem={renderItem}
      />
    </DrawnContext.Provider>
  );
});

/** The Bot a line of the conversation is from, for its orb while it works. */
type Speaker = { seed: string; name: string };
const NO_SPEAKER: Speaker = { seed: "", name: "Bot" };

/**
 * One line of the conversation, by who said it. A role this app doesn't know reads as an event. A
 * Bot's reply says where it stands: still being written, waiting on the person, or stopped; a status
 * this app doesn't know reads as finished.
 */
const MessageLine = memo(function MessageLine({
  message,
  bot,
  named,
  decidingHere,
  onReview,
}: {
  message: ConversationMessage;
  bot: Speaker;
  /** In a group, each Bot's reply carries its orb and name, as the web app's group conversation does. */
  named?: boolean;
  /** What it waits on is decided in this chat, on its card: the reply only says it is waiting. */
  decidingHere?: boolean;
  /** Opens what the Bot is waiting on: the approval inbox, where its request or question is. */
  onReview: () => void;
}) {
  if (message.role === "person")
    return <Message from="person" text={message.text} />;
  if (message.role === "bot") {
    const unfinished =
      message.status === "queued" || message.status === "running";
    // The cards the Bot drew in this message, under what it said, in the order it drew them.
    const drew = drawable(message).length > 0;
    if (unfinished && !message.text && !drew)
      return (
        <MessageWorking
          seed={bot.seed}
          name={bot.name}
          label={message.status === "queued" ? "Starting…" : "Working…"}
        />
      );
    const content =
      message.text || drew ? (
        <View className="gap-3">
          {message.text ? (
            <Message
              from="bot"
              text={message.text}
              streaming={message.status === "running"}
            />
          ) : null}
          {drew ? <DrawnCards message={message} /> : null}
        </View>
      ) : null;
    const said = content ? (
      named ? (
        <View className="gap-1">
          <View className="flex-row items-center gap-2">
            <BotOrb seed={bot.seed} name={bot.name} size={20} />
            <Text variant="caption" tone="muted" className="font-medium">
              {bot.name}
            </Text>
          </View>
          <View className="pl-7">{content}</View>
        </View>
      ) : (
        content
      )
    ) : message.toolCalls ? (
      <ToolLine count={message.toolCalls} />
    ) : null;
    // Waiting on the person: one quiet line, as the web app says it; the decision's card is below it in this
    // chat, or, when it isn't one this chat can answer, a link to where it is.
    if (message.status === "waiting")
      return (
        <View className="gap-2">
          {said}
          <View className="flex-row items-start gap-2">
            <View className="pt-0.5">
              <Icon icon={IconClock} size={14} color="accent-muted" />
            </View>
            <Text tone="muted" className="flex-1 text-sm leading-5">
              {message.reason || `${bot.name} is waiting for you.`}
              {decidingHere ? null : (
                <>
                  {"  "}
                  <Text
                    accessibilityRole="link"
                    onPress={onReview}
                    className="font-medium text-foreground underline"
                  >
                    Review
                  </Text>
                </>
              )}
            </Text>
          </View>
        </View>
      );
    if (message.status === "failed" && !message.declined)
      return (
        <View className="gap-2">
          {said}
          <MessageEvent
            icon={IconAlertCircle}
            tone="danger"
            text="This reply stopped before it finished."
          />
          <ConnectAi reasons={[message.text, message.reason]} />
        </View>
      );
    if (message.declined && message.text)
      return (
        <View className="gap-2">
          <MessageEvent text={message.text} />
          <ConnectAi reasons={[message.text, message.reason]} />
        </View>
      );
    return said ?? <ToolLine count={0} />;
  }
  if (message.role === "tool")
    return message.text ? (
      <MessageEvent icon={IconTool} text={message.text} />
    ) : (
      <ToolLine count={0} />
    );
  return message.text ? <MessageEvent text={message.text} /> : null;
});

/**
 * A Bot's request to act, waiting in this chat, on the web app's decision card: what it wants to do,
 * why it asks, what it would send, and the answers the server takes.
 */
const ApprovalHere = memo(function ApprovalHere({
  request,
  botName,
  busy,
  onDecide,
}: {
  request: Approval;
  botName?: string;
  busy: boolean;
  /** Decides the request with the given id. */
  onDecide: (id: string, decision: PhoneDecision) => Promise<void>;
}) {
  const change = approvalChange(request.action.target);
  const choices = approvalChoices(request.action);
  const standing = choices.find((choice) => choice === "allow_always");
  return (
    <DecisionCard
      title={approvalTitle(request.action, botName)}
      caption={request.action.policy?.reason ?? change?.summary}
      details={change ? [] : approvalDetails(request.action.args)}
      busy={busy}
      choices={choices
        .filter((choice) => choice !== "allow_always")
        .map((choice) => ({
          label: DECISION_LABELS[choice],
          primary: choice !== "deny",
          onPress: () => void onDecide(request.id, choice),
        }))}
      standing={
        standing
          ? {
              label: DECISION_LABELS[standing],
              onPress: () => void onDecide(request.id, standing),
            }
          : undefined
      }
    />
  );
});

/**
 * "Connect your AI", under a reply that failed because no AI is connected (the server's own sentence, ../src/setup.ts),
 * to the screen that connects one. Under any other failure, nothing.
 */
function ConnectAi({ reasons }: { reasons: (string | null | undefined)[] }) {
  const route = reasons
    .map((reason) => connectAiRouteFor(reason))
    .find((found) => found !== null);
  if (!route) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      className="self-start"
      onPress={() => router.push(route)}
    >
      Connect your AI
    </Button>
  );
}

/** A Bot's turn that used tools and said nothing. */
function ToolLine({ count }: { count: number }) {
  return (
    <MessageEvent
      icon={IconTool}
      text={count > 1 ? `Used ${count} tools.` : "Used a tool."}
    />
  );
}

/**
 * The header's title in a conversation, as iMessage heads one: the orb of each Bot in it, side by
 * side and overlapping when there are several, and their names under them. The lead Bot's orb
 * breathes while the conversation is at work. An empty conversation keeps it hidden: its Bot is in
 * the middle of the page until the first message flies the orb up to `orbRef`, the current Bot's
 * place here.
 */
function ConversationHeading({
  onPress,
  bots,
  current,
  working,
  conversationName,
  revealed,
  orbRef,
}: {
  /** Opens who the conversation is with: the Bot's page, or a group's details. */
  onPress: () => void;
  bots: { id: string; name: string; seed: string }[];
  current: string;
  working: boolean;
  conversationName?: string;
  revealed: boolean;
  orbRef: RefObject<ViewHandle | null>;
}) {
  const names = bots.map((bot) => bot.name).join(", ");
  const shown = useSharedValue(revealed ? 1 : 0);
  useEffect(() => {
    shown.value = revealed ? withTiming(1, { duration: 220 }) : 0;
  }, [revealed, shown]);
  // The orbs appear at once, where the flying one lands; the names follow it in.
  const orbs = useAnimatedStyle(() => ({ opacity: shown.value > 0 ? 1 : 0 }));
  const label = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    // The header is the way in to who the conversation is with, as iMessage's is: tap it.
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[conversationName, `with ${names}`]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={
        bots.length > 1 ? "Shows the Bots in this group" : "Opens the Bot"
      }
      hitSlop={8}
      onPress={onPress}
      // Sized to sit inside the bar's own height on iOS, clear of the Dynamic Island: a small orb, a line of
      // name, and a nudge down to the bar's middle.
      className="items-center pt-1 active:opacity-60"
    >
      <Animated.View style={orbs} className="flex-row">
        {bots.slice(0, 4).map((bot, index) => (
          <View
            key={bot.id}
            ref={bot.id === current ? orbRef : undefined}
            collapsable={false}
            className={cn(index > 0 && "-ml-2")}
          >
            <BotOrb
              seed={bot.seed}
              name={bot.name}
              size={22}
              state={working && index === 0 ? "working" : "idle"}
            />
          </View>
        ))}
      </Animated.View>
      <Animated.View style={label} className="flex-row items-center gap-0.5">
        <Text
          numberOfLines={1}
          className="max-w-52 font-medium text-[11px] leading-[14px]"
        >
          {names}
        </Text>
        <Icon icon={IconChevronRight} size={10} color="accent-muted" />
      </Animated.View>
    </Pressable>
  );
}
