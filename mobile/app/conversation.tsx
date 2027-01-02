import { useInfiniteQuery } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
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
  createContext,
  memo,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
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
  Platform,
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
import { SafeAreaView } from "react-native-safe-area-context";
import { useCSSVariable, withUniwind } from "uniwind";
import {
  ApiError,
  type ConversationMessage,
  everyPage,
  ME,
  ORGANIZATION_ID,
} from "../src/api";
import { decideApproval } from "../src/api/generated/approvals/approvals";
import {
  carryOnConversation,
  listConversationMembers,
  listConversationMessages,
  listRefusedTurns,
  sendConversationMessage,
  stopConversation,
  stopConversationRun,
} from "../src/api/generated/conversations/conversations";
import type { Approval, Task } from "../src/api/generated/model";
import { appPromptOf } from "../src/app-access";
import { ApprovalLines } from "../src/approval-lines";
import { ApprovalPictures } from "../src/approval-pictures";
import {
  approvalCard,
  approvalChoices,
  approvalTitle,
  decisionDescription,
  decisionLabel,
  type PhoneDecision,
} from "../src/approval-words";
import { authClient } from "../src/auth";
import { type BrowserWait, waitStepsOf } from "../src/browser-wait";
import { CarryOnGroup } from "../src/carry-on";
import { useChatFiles, useChatModel } from "../src/chat-extras";
import {
  BotOrb,
  Composer,
  ComputerWaitCard,
  ComputerWaitEnded,
  ConversationGone,
  cn,
  DecisionCard,
  Icon,
  IconButton,
  KeyboardBar,
  Message,
  MessageDay,
  MessageEvent,
  MessageItemOrigin,
  MessageWorking,
  Notice,
  RefusalNotice,
  RunGuardNotice,
  Screen,
  SkipApprovalsLine,
  StepsLine,
  Text,
  TurnStoppedNotice,
} from "../src/components";
import {
  AppCardsContext,
  TeamBotConsentCard,
} from "../src/components/app-access-card";
import { MentionableContext } from "../src/components/mention-words";
import {
  TRANSCRIPT_CONTENT,
  TranscriptCell,
} from "../src/components/transcript-cell";
import { formerIn, namedBots, namedPeople } from "../src/conversation-names";
import { readConversation } from "../src/conversation-read";
import {
  bringHeldForward,
  heldForSent,
  RequestDock,
  useDockReply,
} from "../src/dock";
import { useHeldHint } from "../src/dock/use-held-hint";
import {
  type Answer,
  answersIn,
  DrawnCards,
  DrawnContext,
  type DrawnSetting,
  drawable,
  readReportAs,
} from "../src/gallery";
import { attachingOffered, sendWaitsOn } from "../src/held-files";
import {
  HidingHeader,
  useHeaderHeight,
  useHidingHeader,
} from "../src/hiding-header";
import {
  IconAlertCircle,
  IconArrowsExchange,
  IconChevronRight,
  IconClock,
  IconCornerDownRight,
  IconPlug,
  IconRadar,
  IconTool,
  IconUserPlus,
  IconWorld,
} from "../src/icons";
import {
  ahead,
  arriving,
  asMessages,
  caughtUp,
  failedBefore,
  type Held,
  idle,
  type LiveRuns,
  liveAnswers,
  liveStep,
  liveStepCall,
  REPLY_STOPPED,
  reduce,
  sentAgain,
  settle,
  stopOffer,
  stoppedBefore,
  stoppedNote,
} from "../src/live-run";
import { type LiveStore, liveStore, useLive } from "../src/live-store";
import { sendTagged } from "../src/main-chat/api";
import {
  ConversationMenu,
  drawsConversationMenu,
} from "../src/main-chat/conversation-menu";
import { HandRows } from "../src/main-chat/hand-row-view";
import { withoutHidden } from "../src/main-chat/hidden-messages";
import {
  JobEndedStrip,
  JobEndingLine,
  placeEndings,
  type SubthreadJob,
} from "../src/main-chat/job-ended";
import { SentLine, SentLook } from "../src/main-chat/sent-bubble";
import { BelowUnreadLine } from "../src/main-chat/unread-line";
import { type MainChat, useMainChat } from "../src/main-chat/use-main-chat";
import { joined, moved, type Seam } from "../src/message-pages";
import { readNewestPage } from "../src/newest-messages";
import { conversationOf, showConversation } from "../src/on-screen";
import { useLostConversation } from "../src/open-in-organization";
import { measure, useOrbFlight, type ViewHandle } from "../src/orb-flight";
import { suggestedItemOf } from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { queryClient, readAgain } from "../src/query-client";
import { unlessRefused, withRefusedTurns } from "../src/refused-turns";
import { ReplyMenu, ReplyModelLines } from "../src/reply-menu";
import { useReplyModels } from "../src/reply-models";
import {
  CONTINUE_STOPPED,
  continueOn,
  isRunGuardNotice,
} from "../src/run-guard-notice";
import {
  type KnownCalls,
  knownCalls,
  NO_CALLS,
  stepLines,
} from "../src/run-steps";
import { connectAiRouteFor } from "../src/setup";
import { useShareDetails } from "../src/share-details";
import { savedCards } from "../src/shared-conversation/line-draws";
import { MessageFiles } from "../src/shared-conversation/message-files";
import { opensAs, useSharedOffered } from "../src/shared-conversation/offered";
import { SharedConversation } from "../src/shared-conversation/shared-conversation";
import { filesOn } from "../src/shared-conversation/shared-files";
import { senderSaid } from "../src/shared-copy/conversation-names";
import type { JobEnd } from "../src/shared-copy/job-end";
import {
  GROUP_PROMPT,
  messagePrompt,
} from "../src/shared-copy/message-box-words";
import { readLiveCheckIn, TOLD_IT } from "../src/shared-copy/tool-name";
import { transcriptHead } from "../src/shared-copy/transcript-head";
import { isSteerLine, shownMessages } from "../src/shown-messages";
import { useSkipApprovals } from "../src/skip-approvals";
import { StepCard } from "../src/step-card";
import { offersWaitStop, waitsOnPersonHere } from "../src/stop-while-waiting";
import { useToolNames } from "../src/tool-names";
import { originLine, sentFrom } from "../src/turn-origin-line";
import { wordsBackAhead } from "../src/shared-copy/unsent-words";
import { answerSaid, unsentSaid } from "../src/unsent";
import { useBrowserWaits } from "../src/use-browser-wait";
import { useListedConversation } from "../src/use-listed-bots";
import { useLoad } from "../src/use-load";
import { usePickableBots } from "../src/use-pickable-bots";
import { useRedesign } from "../src/use-redesign";
import { watchConversationLive } from "../src/watch-conversation";
import { dayAndTime } from "../src/when";
import { READING, sideRoom } from "../src/wide";

/** The icon each origin's chip carries, as the web app's (`TurnOriginLine`). */
const ORIGIN_ICONS = {
  radar: IconRadar,
  task: IconCornerDownRight,
  handoff: IconArrowsExchange,
} as const;

/** The icon each origin's event line carries, as the web app's. */
const EVENT_ICONS = {
  clock: IconClock,
  plug: IconPlug,
  browser: IconWorld,
} as const;

/**
 * "Sent from" the Bot that sent a task, leading back to the conversation that asked for it, as the web
 * app's line (`TaskSentFrom` in app/src/components/tasks/task-thread.tsx).
 */
function TaskSentFrom({ taskId }: { taskId: string }) {
  const task = useLoad(queries.task(taskId)).data;
  const bots = useLoad(queries.bots()).data;
  const { label, conversationId } = sentFrom(task, bots);
  return (
    <>
      {conversationId ? (
        <Text
          variant="caption"
          tone="muted"
          className="font-medium underline"
          accessibilityRole="link"
          onPress={() =>
            router.push({
              pathname: "/conversation",
              params: {
                channelId: conversationId,
                ...(task?.botId ? { agentId: task.botId } : {}),
              },
            })
          }
        >
          {label}
        </Text>
      ) : (
        label
      )}
    </>
  );
}

/**
 * The conversation clear of the bars at the display's sides (iPhone Duo: the tab bar's rail and the status bar).
 * In a pane already clear of them, it takes nothing more. As a margin, so the header drawn over it (absolute)
 * centers on what is left rather than on the whole display.
 */
const SideSafe = withUniwind(SafeAreaView);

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
/** How long a sent message is taken to be owed a reply with no word of one from the server. */
const AWAIT_MS = 120_000;
/** How long a run that ended is still drawn from what the socket carried, where the messages don't come to hold it. */
const SETTLE_MS = 20_000;
/**
 * A live run the socket has said nothing about for this long, while the messages say nothing is under way, is over:
 * its end never reached the phone.
 */
const QUIET_MS = 8_000;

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
  // `going` is the step of a live run that is still under way, in the present tense: "Searching the web".
  | {
      kind: "steps";
      key: string;
      steps: ConversationMessage[];
      going?: string;
    }
  | { kind: "approval"; key: string; request: Approval }
  // A Bot's computer waiting on the person (../src/browser-wait.ts).
  | { kind: "browserWait"; key: string; wait: OpenWait }
  // A line a subthread's job ended on, and the strip that closes it while that end stands (../src/main-chat/job-ended.tsx).
  | { kind: "jobEnding"; key: string; text: string }
  | { kind: "jobEnded"; key: string; end: JobEnd; label: string };

type OpenWait = Extract<BrowserWait, { state: "open" }>;
type EndedWait = Extract<BrowserWait, { state: "ended" }>;

type MessageItem = Extract<Item, { kind: "message" }>;

const NO_ITEMS: Item[] = [];
const NO_BOTS: readonly string[] = [];
const NO_BOTS_NAMED: readonly { id: string; name: string }[] = [];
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

/** Whether a step's answer is drawn as a card of its own: an app the Bot couldn't use, or an item it raised. */
const cardOf = (text: string) =>
  Boolean(appPromptOf(text) || suggestedItemOf(text));
const keyOf = (item: Item) => item.key;

/**
 * A step a Bot took rather than something it said: a tool's own line, or a finished reply that only
 * called tools. A run of them folds into one line, as the web app's transcript folds them, and is
 * said in its words when it is drawn (`stepLines`). A reply that drew cards is not a step: its cards
 * are drawn. Nor is a step whose answer names an app the Bot couldn't use: it is drawn as that app's card. Nor is an
 * item the Bot raised (`suggest_next_step`): it is drawn as the item's card.
 */
function stepsOf(message: ConversationMessage): ConversationMessage[] | null {
  // An app the step couldn't use is drawn as its card, on a row of its own (../src/app-access.ts).
  if (message.role === "tool") return cardOf(message.text) ? null : [message];
  if (drawable(message).length > 0 || savedCards(message).length > 0)
    return null;
  if (
    message.role === "bot" &&
    !message.text &&
    message.status !== "queued" &&
    message.status !== "running" &&
    message.status !== "waiting" &&
    message.status !== "failed"
  )
    return [message];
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
    const steps = stepsOf(message);
    const last = out[out.length - 1];
    if (steps && last?.kind === "steps") last.steps.push(...steps);
    else if (steps)
      out.push({ kind: "steps", key: `steps:${message.id}`, steps });
    else {
      // A Bot's turn that only put up an app's card is said by the card, as on the web app: not "Used a tool" too.
      if (
        message.role === "tool" &&
        last?.kind === "steps" &&
        cardOf(message.text)
      ) {
        while (last.steps.at(-1)?.role === "bot") last.steps.pop();
        if (last.steps.length === 0) out.pop();
      }
      out.push(messageItem(message, false));
    }
  }
  return out.reverse();
}

/**
 * The rows read, newest first, with each line a subthread's job ended on at its moment (`SubthreadJob.endings`): above
 * the row of the message that came after it, or in front of them all when nothing read has come since. One whose
 * message is not read yet (an older page) waits for it.
 */
function withEndings(
  read: readonly Item[],
  job: SubthreadJob | undefined,
): readonly Item[] {
  if (!job) return read;
  return placeEndings(
    read,
    job.endings,
    (item, id) =>
      item.kind === "message"
        ? item.message.id === id
        : item.kind === "steps" && item.steps.some((step) => step.id === id),
    (ending, index) => ({
      kind: "jobEnding",
      key: `ending:${index}:${ending.at}`,
      text: ending.text,
    }),
  );
}

/**
 * The rows for what a live run writes, newest first, in front of the rows read. Its steps fold into one line as the
 * read ones do; a step still under way is said as what the Bot is doing (`going`), under the ones that are over. A run
 * of steps that carries on from the newest row read joins it, so one row goes from a run's first step to its last,
 * changing only its words.
 */
function liveRowsOf(
  live: readonly ConversationMessage[],
  read: readonly Item[],
): { live: Item[]; read: readonly Item[] } {
  const out: Item[] = [];
  for (let index = live.length - 1; index >= 0; index -= 1) {
    const message = live[index] as ConversationMessage;
    const steps = stepsOf(message);
    const going = liveStep(message) === "running" ? message.text : undefined;
    const last = out[out.length - 1];
    if (steps && last?.kind === "steps") {
      if (going) last.going = going;
      else last.steps.push(...steps);
    } else if (steps)
      out.push({
        kind: "steps",
        key: `steps:${message.id}`,
        steps: going ? [] : steps,
        ...(going ? { going } : {}),
      });
    else out.push(liveItem(message));
  }
  const [oldestLive] = out;
  const [newestRead, ...olderRead] = read;
  if (oldestLive?.kind === "steps" && newestRead?.kind === "steps") {
    out[0] = {
      ...newestRead,
      steps: [...newestRead.steps, ...oldestLive.steps],
      ...(oldestLive.going ? { going: oldestLive.going } : {}),
    };
    return { live: out.reverse(), read: olderRead };
  }
  return { live: out.reverse(), read };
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
  const { channelId, agentId, draft } = useLocalSearchParams<{
    channelId: string;
    agentId?: string;
    draft?: string;
  }>();
  return <Conversation channelId={channelId} agentId={agentId} draft={draft} />;
}

/**
 * A conversation: its own screen on a phone, and on a big screen (iPhone Duo open) also the pane beside
 * the Chats list (`inPane`), where there is no way back to draw and the route's own header is the list's.
 *
 * A shared conversation opens as one (../src/shared-conversation/) for a person the server offers them to; to anyone
 * else it is a plain group, as the web app opens it. Both read the conversation under one key, so choosing reads
 * nothing twice.
 */
export function Conversation(props: {
  channelId: string;
  agentId?: string;
  draft?: string;
  inPane?: boolean;
}) {
  const { data: session } = authClient.useSession();
  const offered = useSharedOffered(Boolean(session));
  const conversation = useLoad(
    queries.conversation(props.channelId ?? ""),
    Boolean(session && props.channelId),
  ).data?.conversation;
  if (conversation && opensAs(conversation, offered) === "shared")
    return (
      <SharedConversation
        channelId={props.channelId}
        conversation={conversation}
        me={session?.user.id}
        inPane={props.inPane}
      />
    );
  return <PlainConversation {...props} offered={offered} />;
}

function PlainConversation({
  channelId,
  agentId: requestedAgentId,
  draft,
  inPane = false,
  offered,
}: {
  channelId: string;
  agentId?: string;
  draft?: string;
  inPane?: boolean;
  /** Shared conversations are offered to the person: a chat with one Bot offers Add people. */
  offered: boolean;
}) {
  const { data: session, isPending } = authClient.useSession();
  const [agentId, setAgentId] = useState("");
  // A Bot page's "Add routine" arrives with its sentence started for the person to finish.
  const [text, setText] = useState(draft ?? "");
  const [error, setError] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  // The message a reply is owed to, from the moment it is delivered until a Bot has begun to answer it: the
  // conversation reads as working at once, before the server or the socket has said so.
  const [awaiting, setAwaiting] = useState<string | null>(null);
  // A message the server took, drawn until the messages read back hold it: a Bot can start on it before they do.
  const [delivered, setDelivered] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const list = useRef<FlatList<Item>>(null);
  // The orb an empty conversation opens with, and its place in the header: the first message flies it up.
  const introOrb = useRef<ViewHandle>(null);
  const headerOrb = useRef<ViewHandle>(null);
  // The header slides away while the person scrolls down through the conversation, and back as they scroll up.
  const hiding = useHidingHeader();
  const headerHeight = useHeaderHeight();
  const fly = useOrbFlight();
  // What goes with the next message: files, held by the server as they are picked, and the model it runs on.
  const chatFiles = useChatFiles(channelId ?? "");
  const chatModel = useChatModel(
    channelId ?? "",
    Boolean(session && channelId),
  );
  // On a big screen, the messages and the message box keep a column to read down, in the middle.
  const [width, setWidth] = useState(0);
  const side = sideRoom(width);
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
  const skip = useSkipApprovals(conversation?.threadId);
  // Not found where the person works: looked for in their other organizations, and opened there, or said to be gone.
  const lost = useLostConversation(
    channelId ?? "",
    Boolean(channels.error) && !conversation,
    channels.refresh,
  );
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
  /*
   * Two or more Bots is a group: one transcript for all of them, read and written without naming one Bot. So is a
   * shared conversation shown to a person it isn't offered to, one Bot or more, as the web app opens it.
   */
  const isGroup = conversation
    ? opensAs(conversation, false) === "group"
    : false;
  const person = session?.user.id;
  // The newest page: read whole the first time, then brought up to date as the socket says it moved, a run's end among
  // it, never on a timer, asking only for what was said since (../src/newest-messages.ts).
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
        const page = await readNewestPage(
          channelId ?? "",
          { ...(isGroup ? {} : { botId: agentId }), limit: NEWEST_PAGE },
          queryClient.getQueryData<NewestPage>(historyKey),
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
  /*
   * Every tool call the socket carried here, the replay's runs that ended included, kept after their runs go: the
   * messages read back hold a step as the tool's answer with no name, and it is named from these as the web app
   * names it (../src/run-steps.ts). The list adds what the runs it draws carry (Transcript).
   */
  const [calls] = useState(() => ({ held: NO_CALLS as KnownCalls }));
  // In a group, the people in it, so somebody else's message is headed with their name (as the web app's group).
  const members = useLoad(
    {
      queryKey: [...KINDS.conversations, channelId, "members"],
      queryFn: () =>
        everyPage(
          (page) => listConversationMembers(ORGANIZATION_ID, channelId, page),
          (page) => page.members,
        ),
    },
    isGroup,
  ).data;
  /*
   * Who the lines name that is no longer in it, as every page read names them (`formerMembers`), so what somebody who
   * left said keeps their name, and a Bot taken out its own name and orb, as the web app's group (../src/conversation-
   * names.ts).
   */
  const olderRead = older.data?.pages;
  const former = useMemo(
    () => (isGroup ? formerIn(history.data, ...(olderRead ?? [])) : undefined),
    [isGroup, history.data, olderRead],
  );
  const people = useMemo(() => namedPeople(members, former), [members, former]);
  // The app cards that are the latest thing here carry the task on together once their apps are ready (../src/carry-on.ts).
  const [carryOn] = useState(() => new CarryOnGroup());
  const sendAsPerson = useRef<(text: string) => void>(() => {});
  /*
   * Continue on OpenBot's note on a run it stopped (../src/run-guard-notice.ts): the reply the note names, sent as the
   * person through the message box's own path, as the web app's Continue sends it. Offered once: from the press until
   * the message is on its way, and after that the message is the conversation's last word, not the note.
   */
  const sendStopped = useRef<(text: string) => Promise<void>>(async () => {});
  const [continuing, setContinuing] = useState(false);
  const continueStopped = useCallback(() => {
    setContinuing(true);
    void sendStopped
      .current(CONTINUE_STOPPED)
      .finally(() => setContinuing(false));
  }, []);
  useEffect(() => {
    carryOn.setAsk((said) => sendAsPerson.current(said));
    return () => carryOn.setAsk(null);
  }, [carryOn]);
  // The server carries the Bot on once the cards' apps are ready, with nothing sent as the person (../src/carry-on.ts).
  useEffect(() => {
    if (!channelId || !agentId) return;
    carryOn.setResume(async (apps, stepIds) => {
      const { started } = await carryOnConversation(
        ORGANIZATION_ID,
        channelId,
        {
          botId: agentId,
          apps,
          toolCallIds: stepIds,
        },
      );
      readAgain(KINDS.conversations);
      return started;
    });
    return () => carryOn.setResume(null);
  }, [carryOn, channelId, agentId]);
  // Whether the socket has gone quiet on a live run: true until it carries an event, and QUIET_MS after its last.
  const [quiet, setQuiet] = useState(true);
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
    calls.held = NO_CALLS;
    setDelivered(null);
    setAwaiting(null);
    setStopAsked(new Set());
    // A group has no one thread to join, so it isn't asked for. Before the conversation is read it may be one: it is
    // asked for then, so a chat with one Bot is live no later, and the watch gives up on a group's refusal.
    if (isGroup) return;
    const held = (): Held => ({
      read: lastRead.current.read,
      afterEnd: lastRead.current.at > runEnded.current,
    });
    // What the thread replays when the socket joins is gathered and drawn once, not event by event, onto the runs
    // being drawn when it began: one of those that ended while the socket was away stays drawn.
    let replay: { before: LiveRuns; runs: LiveRuns } | null = null;
    // The one read after a run's end that nothing else read for (UNHEARD_END_MS).
    let settleLater: ReturnType<typeof setTimeout> | undefined;
    /*
     * The end of a run reads nothing by itself: the server says the conversation moved once it keeps the reply (the
     * conversation events socket, ../src/live-updates.ts), and that one read replaces the live copy. Until the
     * messages hold what the run wrote, it stays drawn, and no longer than SETTLE_MS where they never come to hold it
     * as the run wrote it. Should nothing have been read since the end a little later (the events socket was away, or
     * is still opening again), the messages are read once then.
     */
    const settling = new Set<ReturnType<typeof setTimeout>>();
    const ended = () => {
      const endedAt = nextInOrder();
      runEnded.current = endedAt;
      if (settleLater) clearTimeout(settleLater);
      settleLater = setTimeout(() => {
        settleLater = undefined;
        if (lastRead.current.at < endedAt)
          readAgain([...KINDS.conversations, channelId]);
      }, UNHEARD_END_MS);
      const timer = setTimeout(() => {
        settling.delete(timer);
        store.changeNow((runs) => settle(runs));
      }, SETTLE_MS);
      settling.add(timer);
    };
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      setQuiet(false);
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => setQuiet(true), QUIET_MS);
    };
    const watch = watchConversationLive(channelId, {
      onEvent(event, replayed) {
        // A main chat's work tag comes as an event of its own (../src/main-chat/work-history.ts).
        hearMainChat.current(event);
        const ends =
          event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
        if (replayed) {
          const before = replay?.before ?? store.heard();
          replay = { before, runs: reduce(replay?.runs ?? before, event) };
          return;
        }
        heard();
        if (ends) ended();
        store.change((runs) =>
          ends ? settle(reduce(runs, event), held()) : reduce(runs, event),
        );
        // A run that failed has answered, with its failure: a reply is no longer owed, so "Thinking…" goes now
        // and not when AWAIT_MS runs out (the messages may hold nothing from the Bot to say so).
        if (event.type === "RUN_ERROR") setAwaiting(null);
        if (event.type === "RUN_STARTED") void reloadConversation.current();
      },
      onCaughtUp(runId) {
        const before = replay?.before ?? store.heard();
        const replayed = replay?.runs ?? before;
        replay = null;
        // The runs that ended go from what is drawn live, but their steps are still named by what they called.
        calls.held = knownCalls(calls.held, replayed);
        const drawn = new Set(before.map((run) => run.id));
        if (
          replayed.some(
            (run) =>
              run.ended &&
              before.some((was) => was.id === run.id && !was.ended),
          )
        )
          runEnded.current = nextInOrder();
        // A run that ended while the socket was away, which the messages don't hold yet: read them again. A stopped
        // run the messages hold is kept as its line alone, with nothing of its own to read.
        if (
          settle(
            replayed.filter((run) => run.ended && !run.error),
            { read: lastRead.current.read, afterEnd: true },
          ).some((run) => run.messages.length > 0)
        )
          readAgain([...KINDS.conversations, channelId]);
        // Why the last run failed can come while the thread is replayed: it stays drawn.
        const late = store
          .heard()
          .filter((run) => run.error && !drawn.has(run.id));
        store.changeNow(() =>
          late.reduce(
            (runs, run) => failedBefore(runs, run.id, run.error ?? ""),
            settle(caughtUp(replayed, runId, drawn), held()),
          ),
        );
      },
      onLastRunFailed(runId, message) {
        store.changeNow((runs) => failedBefore(runs, runId, message));
      },
      // Stopped before it finished, as the server keeps it: said quietly under the turn, as a stop heard live is.
      onLastRunStopped(runId) {
        store.changeNow((runs) => stoppedBefore(runs, runId));
      },
      onIdle() {
        // Nothing is running here: a run still drawn as live ended without its end reaching the phone.
        if (!store.heard().some((run) => !run.ended)) return;
        ended();
        store.changeNow((runs) => settle(idle(runs), held()));
      },
    });
    watcher.current = watch;
    return () => {
      watcher.current = null;
      if (settleLater) clearTimeout(settleLater);
      if (quietTimer) clearTimeout(quietTimer);
      for (const timer of settling) clearTimeout(timer);
      watch.stop();
    };
  }, [channelId, person, isGroup, store, calls]);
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
  const deployment = useLoad(queries.deployment(), Boolean(person)).data;
  // Whether this OpenBot lets a person stop a Bot's run (runStop): Stop is offered only then.
  const runStop = deployment?.runStop === true;
  // Whether a file held for the next message goes with it (held-files.ts): attaching is offered only then.
  const attaching = attachingOffered(deployment);
  const newestId = newest?.[0]?.id;
  useEffect(() => {
    if (inFront && channelId && newestId)
      // Read in every list at once, then told to the server (src/conversation-read.ts).
      void readConversation(channelId).catch(() => {});
  }, [inFront, channelId, newestId]);
  const botIds = conversation?.botIds;
  const botList = bots.data;
  /*
   * Every Bot the lines name: in a group, drawn from the person's own record of it, else from what the members list
   * and the pages say of it (a Bot somebody else brought in, or one taken out), never from its seed alone. A chat with
   * its one Bot draws it from the person's own record, as before.
   */
  const everyBot = useMemo(
    () =>
      namedBots(
        botIds ?? [],
        isGroup ? members : undefined,
        former,
        botList,
        "Bot",
      ),
    [botIds, isGroup, members, former, botList],
  );
  const botsHere = useMemo(
    () =>
      (botIds ?? []).map((id) => {
        const bot = botList?.find((item) => item.id === id);
        const named = everyBot.get(id);
        return {
          id,
          name: bot?.name ?? named?.name ?? "Bot",
          seed: named?.seed ?? null,
          finish: named?.finish,
          // What the Bot does, as the web app's introduction says it.
          about:
            [bot?.title, bot?.roleDescription]
              .filter((part) => part?.trim())
              .join(" · ") || undefined,
        };
      }),
    [botIds, botList, everyBot],
  );
  const current = botsHere.find((bot) => bot.id === agentId);
  // What the empty message box says, and what a screen reader calls it: who the message goes to.
  const boxPrompt = isGroup
    ? GROUP_PROMPT
    : messagePrompt(current?.name ?? "this Bot");
  // Who said a line: in a group, the Bot the message names; elsewhere, the one Bot. One object for each, kept.
  const speakers = useMemo(
    () =>
      new Map<string, Speaker>([
        // A Bot taken out keeps its own orb and name on what it said.
        ...[...everyBot.values()]
          .filter((bot) => !bot.here)
          .map(
            (bot) =>
              [
                bot.id,
                { seed: bot.seed, finish: bot.finish, name: bot.name },
              ] as const,
          ),
        ...botsHere.map(
          (bot) =>
            [
              bot.id,
              { seed: bot.seed, finish: bot.finish, name: bot.name },
            ] as const,
        ),
      ]),
    [everyBot, botsHere],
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
  // Still owed a reply: nothing a Bot said or did is newer than what was sent (the messages are newest first).
  const owed = useMemo(() => {
    if (!awaiting) return false;
    const read = newest ?? NO_MESSAGES;
    const at = read.findIndex((message) => message.id === awaiting);
    return !read
      .slice(0, Math.max(at, 0))
      .some((message) => message.role !== "person");
  }, [awaiting, newest]);
  // A reply that never comes is not waited for for ever.
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => setAwaiting(null), AWAIT_MS);
    return () => clearTimeout(timer);
  }, [awaiting]);
  // A run still drawn as live after the socket went quiet, while the messages say nothing is under way, is over: its
  // end never reached the phone. Nothing is read for it; the events socket says when the conversation moved.
  const haveRead = Boolean(newest);
  useEffect(() => {
    if (!quiet || !runsWriting || readWriting || !haveRead) return;
    const timer = setTimeout(() => store.changeNow(idle), QUIET_MS);
    return () => clearTimeout(timer);
  }, [quiet, runsWriting, readWriting, haveRead, store]);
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
    (botId, name, args) => readReportAs(botId || agentId, name, args),
    [agentId],
  );
  const botName = useCallback(
    (id: string) =>
      botList?.find((bot) => bot.id === id)?.name ?? everyBot.get(id)?.name,
    [botList, everyBot],
  );
  // The turns the server refused, put back with why (../src/refused-turns.ts), read again as the messages are.
  const refusedTurns = useLoad(
    {
      queryKey: [...KINDS.conversations, channelId, "refused"],
      queryFn: () =>
        everyPage(
          (page) => listRefusedTurns(ORGANIZATION_ID, channelId, page),
          (page) => page.refusedTurns,
        ),
    },
    Boolean(channelId && person),
  );
  const refreshRefused = refusedTurns.refresh;
  useEffect(() => {
    if (read.length) void refreshRefused();
  }, [read.length, refreshRefused]);
  // Which model wrote each reply, in a Bot's chat: said when a reply is held (../src/reply-models.ts).
  const replyModelLines = useReplyModels(
    channelId,
    read,
    !isGroup && Boolean(person),
  );
  // What a run records for itself (system messages) is never drawn (../src/shown-messages.ts).
  const refusedIn = useMemo(
    () => withRefusedTurns(shownMessages(read), refusedTurns.data ?? []),
    [read, refusedTurns.data],
  );
  /*
   * A Bot's main chat and its subthreads, in the new design (../src/main-chat/): what they leave out, the unread line,
   * tagging, who drives. With the new design off, nothing: `mainChat.on` is false and every part below is today's.
   */
  const redesign = useRedesign(Boolean(session));
  // The Bots @ offers: every picker's (../src/use-pickable-bots.ts), in the person's own order, none hidden.
  const pickable = usePickableBots(bots.data, redesign, Boolean(session));
  // A task's own conversation, by the Tasks list the phone holds (never read just for this).
  const aTasksOwn = Boolean(
    queryClient
      .getQueryData<Task[]>(queries.tasks().queryKey)
      ?.some((task) => task.conversationId === channelId),
  );
  /*
   * Add people starts a new shared conversation with this Bot and the people picked, as ChatGPT and Teams start a
   * group chat from a one-to-one chat; this one stays private. Only for a person the server offers shared
   * conversations to, and not on a task's own conversation, as the web app's.
   */
  const addPeople = Boolean(offered && conversation && !isGroup && !aTasksOwn);
  // Whether a Bot's computer here waits on the person now, set where that is read (`useBrowserWaits`, below).
  const computerWaits = useRef(false);
  // How this screen names a Bot: the one rule, so the coordinator's is the checks across Bots in the new design.
  const botNames = useListedConversation(redesign.on, Boolean(session));
  const mainChat = useMainChat({
    shown: botNames.shown,
    computerStep: () => computerWaits.current,
    look: redesign.on,
    addPeople,
    mainChats: redesign.mainConversations,
    channelId: channelId ?? "",
    conversation,
    bots: bots.data,
    pickable,
    messages: refusedIn.messages,
    waiting: waitingHere.length > 0 ? { kind: "approval" } : { kind: "none" },
    onReview: () =>
      router.push({ pathname: "/approvals", params: { channelId } }),
    unsent: text.trim().length > 0,
  });
  /*
   * The requests dock, directly above the message box, in a Bot's main chat and its subthreads (../src/dock/). It draws
   * nothing unless this server serves requests. While it has a reply to one request open, the message box writes that
   * answer: the reply's own words and Send, without files, tags, the model or approvals.
   */
  const dock: ReactNode =
    mainChat.on && mainChat.leadId ? (
      <RequestDock
        botId={mainChat.leadId}
        conversationId={channelId}
        isMain={mainChat.isMain}
      />
    ) : null;
  const dockReply = useDockReply(mainChat.on ? channelId : undefined);
  const replying = dockReply.reply;
  // Why a held "yes" didn't go, in the box, for whoever can't hear the dock say so (../src/dock/held-hint.ts).
  const heldLine = useHeldHint({
    conversationId: channelId,
    botId: mainChat.on ? (mainChat.leadId ?? null) : null,
    isMain: mainChat.isMain,
    on: redesign.on && redesign.requests,
  });
  const [replySending, setReplySending] = useState(false);
  const hearMainChat = useRef(mainChat.hear);
  hearMainChat.current = mainChat.hear;
  // The person's bubbles in the new design, in the chat Bot's finish; null keeps today's.
  const lookOn = redesign.on;
  const sentPaint = mainChat.paint;
  const sentLook = useMemo(
    () => (lookOn ? { paint: sentPaint } : null),
    [lookOn, sentPaint],
  );
  // In the new design, the Bots a person's message can tag, each drawn as the design's chip in their bubble.
  const mentionable = useMemo(
    () =>
      lookOn
        ? (botList ?? []).map((bot) => ({
            id: bot.id,
            name: bot.name,
            bot: { seed: bot.avatarSeed || null, finish: bot.finish },
          }))
        : [],
    [lookOn, botList],
  );
  // In a main chat, where the person is reading decides whether what arrives gets the unread line.
  const inMainChat = mainChat.on;
  const scrolled = mainChat.scrolled;
  const scroll = useMemo(
    () =>
      inMainChat
        ? {
            ...hiding.scroll,
            onScroll: (event: Parameters<typeof hiding.scroll.onScroll>[0]) => {
              hiding.scroll.onScroll(event);
              scrolled(event.nativeEvent.contentOffset.y);
            },
          }
        : hiding.scroll,
    [inMainChat, hiding.scroll, scrolled],
  );
  const shown = useMemo(
    () => withoutHidden(refusedIn.messages, mainChat.hidden),
    [refusedIn.messages, mainChat.hidden],
  );
  const shownNewest = useMemo(
    () => (newest ? shownMessages(newest) : NO_MESSAGES),
    [newest],
  );
  const readAnswers = useMemo(
    () => answersIn(shown.slice().reverse()),
    [shown],
  );
  // Newest first, as the API answers and as an inverted list draws from the bottom up.
  const readRowsNow = useMemo(() => rowsOf(shown), [shown]);
  // While the person's own message is still on its way it is drawn last; the Bot's reply joins after it.
  const deliveredMessage = useMemo<ConversationMessage | null>(
    () =>
      delivered && {
        id: delivered.id,
        role: "person",
        // The person's own, so a group draws it as theirs: a line with no sender is a deleted account's.
        personId: person ?? null,
        botId: null,
        text: delivered.text,
        status: "completed",
        createdAt: null,
      },
    [delivered, person],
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
  /*
   * Stop while the Bot waits for the person here, with no run going to name (../src/stop-while-waiting.ts): the
   * requests the dock reads, in this conversation, and the approvals asked here.
   */
  const requestsHere = useLoad(
    queries.openRequests(
      mainChat.leadId ?? agentId ?? "",
      mainChat.isMain ? null : (channelId ?? null),
    ),
    Boolean(
      session &&
        deployment?.conversationStop &&
        (mainChat.leadId ?? agentId) &&
        channelId,
    ),
  ).data?.requests;
  const waitsHere = waitsOnPersonHere(
    channelId,
    requestsHere ?? [],
    waitingHere.length,
  );
  const [waitStopPressed, setWaitStopPressed] = useState(false);
  // Read again with nothing waiting: a later wait offers Stop again.
  useEffect(() => {
    if (!waitsHere) setWaitStopPressed(false);
  }, [waitsHere]);
  const waitStop = offersWaitStop({
    served: deployment?.conversationStop === true,
    group: isGroup,
    runStopOffered: Boolean(offer),
    waitsHere,
    pressed: waitStopPressed,
  });
  const [waitStopping, setWaitStopping] = useState(false);
  // Busy until the server answers (the box's swap press waits on this promise), then the waits are read again.
  async function stopWaiting() {
    if (!channelId) return;
    setError("");
    setWaitStopping(true);
    try {
      await stopConversation(ORGANIZATION_ID, channelId);
    } catch (error) {
      setError(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't stop the Bot. Try again.",
      );
      return;
    } finally {
      setWaitStopping(false);
    }
    setWaitStopPressed(true);
    readAgain(KINDS.requests);
    refreshInbox();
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
  /*
   * Whether the empty conversation opens on its Bot, by the one rule every app keeps (../src/shared-copy/transcript-head.ts):
   * a main chat and today's conversations do, and a subthread the person started; a subthread a Bot started never does,
   * even before its first message.
   */
  const opensOnBot =
    empty &&
    transcriptHead(mainChat.on && conversation ? conversation : null, true) !==
      "none";
  const onReview = useCallback(
    () =>
      router.push({
        pathname: "/approvals",
        params: { channelId },
      }),
    [channelId],
  );
  const decidingHere = waitingHere.length > 0;
  const dividerAt = mainChat.divider?.at;
  const dividerLabel = mainChat.divider?.label;
  const handRows = mainChat.handRows;
  // Each row of the list. It stays the same function while what the rows show of the conversation does.
  const renderItem = useCallback<ListRenderItem<Item>>(
    ({ item }) =>
      item.kind === "day" ? (
        <MessageDay label={item.label} />
      ) : item.kind === "steps" ||
        item.kind === "browserWait" ||
        item.kind === "jobEnding" ||
        item.kind ===
          "jobEnded" ? // Drawn by the list, which knows the calls the steps are named from, reads the computer and the job (Transcript).
      null : item.kind === "approval" ? (
        <ApprovalHere
          request={item.request}
          botName={
            botsHere.find((bot) => bot.id === item.request.action.botId)?.name
          }
          busy={deciding}
          onDecide={decide}
        />
      ) : (
        // In a Bot's main chat, the line over the first thing the person hasn't read.
        <BelowUnreadLine
          label={dividerAt === item.message.id ? dividerLabel : undefined}
        >
          <WithRefusal id={item.message.id}>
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
              handRows={handRows}
            />
          </WithRefusal>
        </BelowUnreadLine>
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
      dividerAt,
      dividerLabel,
      handRows,
    ],
  );
  const header = useMemo(
    () =>
      sending ? (
        // What was just sent, and the Bot at work on it, from the first moment: the page moves once for the two, and
        // not once for the message and again for the Bot.
        <View className="gap-5">
          <SentLine text={sending} pending />
          {/* Not over the Bot's introduction while its orb is still flying up from it. */}
          {current && !flying ? (
            <MessageWorking
              seed={current.seed}
              finish={current.finish}
              name={current.name}
              label="Thinking…"
            />
          ) : null}
        </View>
      ) : (working || owed) && current && !replyUnderway ? (
        // The Bot is at work in this conversation with no reply of its own on screen yet: the server says so, or the
        // person has just sent it something.
        <MessageWorking
          seed={current.seed}
          finish={current.finish}
          name={current.name}
          label="Thinking…"
        />
      ) : undefined,
    [sending, working, owed, current, replyUnderway, flying],
  );
  const muted = useCSSVariable("--color-muted") as string | undefined;
  // Over the oldest message drawn, at the top of an inverted list: room for the header, then the older ones on their
  // way, or why they didn't come.
  const footer = useMemo(
    () => (
      <View>
        <View style={{ height: headerHeight }} />
        {here && older.isFetching ? (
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
        ) : null}
      </View>
    ),
    [headerHeight, here, older.isFetching, older.isError, muted, loadOlder],
  );
  const heading = botsHere.length ? (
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
  ) : null;
  // The Bot at work here, owed a reply, or Continue on its way: OpenBot's note on a stopped run offers nothing then.
  const continueBusy = continuing || working || owed;
  const canSend = Boolean(conversation?.active && (agentId || isGroup));
  const stopped = useMemo(
    () => ({ busy: continueBusy, canSend, onContinue: continueStopped }),
    [continueBusy, canSend, continueStopped],
  );
  if (!session && !isPending) return <Redirect href="/" />;
  if (lost === "gone")
    return (
      <Screen>
        {inPane ? null : (
          <Stack.Screen options={{ title: "", headerShown: false }} />
        )}
        <View className="flex-1" style={{ paddingTop: headerHeight }}>
          <ConversationGone
            onBack={
              inPane
                ? undefined
                : () =>
                    router.canGoBack() ? router.back() : router.replace("/")
            }
          />
        </View>
        <HidingHeader shown={hiding.shown} back={!inPane} />
      </Screen>
    );
  sendAsPerson.current = (said) => void send(said);
  sendStopped.current = send;

  /**
   * Sends the answer to the request the dock has open, through the dock: it closes the reply once the server took it,
   * and says in the dock why when it didn't.
   */
  async function sendReply() {
    if (!replying?.sendable || !dockReply.draft.trim() || replySending) return;
    setReplySending(true);
    try {
      await replying.send(dockReply.draft);
    } catch (failure) {
      // Said as every answer says it (src/unsent.ts): the server's sentence, never a status.
      setError(answerSaid(failure));
    } finally {
      setReplySending(false);
    }
  }

  /** Sends what is in the box, or `given` as the person (an app card carrying the task on), leaving the box alone. */
  async function send(given?: string) {
    const pendingText = given ?? text;
    if (!pendingText.trim() || (!agentId && !isGroup) || sending) return;
    /*
     * A model choice still saving goes first, so the message runs on what was picked: an app card carrying the task on
     * can send while it saves. One that failed holds the message back, and its notice says why.
     */
    try {
      await chatModel?.settled();
    } catch {
      return;
    }
    // A file still uploading would miss this message and ride on the next one: it waits, and says so.
    const waiting = sendWaitsOn(chatFiles.files);
    if (waiting) {
      setError(waiting);
      return;
    }
    // The first message: the Bot's orb leaves the middle of the page and settles into the header.
    if (opensOnBot && current && !revealed) {
      const [from, to] = await Promise.all([
        measure(introOrb.current),
        measure(headerOrb.current),
      ]);
      if (from && to) {
        setFlying(true);
        void fly({
          seed: current.seed,
          finish: current.finish,
          name: current.name,
          from,
          to,
        }).then(() => {
          setRevealed(true);
          setFlying(false);
        });
      } else setRevealed(true);
    }
    setSending(pendingText);
    hiding.show();
    // What they send shows at once, wherever they had scrolled to: the newest end is offset 0.
    list.current?.scrollToOffset({ offset: 0, animated: true });
    setError("");
    chatModel?.clearError();
    // A message goes: the held line is said again only if this one is held too.
    heldLine.edited();
    if (given === undefined) setText("");
    try {
      // Bots tagged in a main chat start a subthread, and the message goes there; in a subthread, they join it.
      const scope = given === undefined ? mainChat.scope : null;
      if (scope && scope.action !== "message") {
        const target = await sendTagged({
          scope,
          conversationId: channelId,
          members: conversation?.botIds ?? NO_BOTS,
          text: pendingText,
          // Each Bot tagged goes in the words by its id (`withBotTags`).
          named: mainChat.tags?.tagged ?? NO_BOTS_NAMED,
          // The files held here go with it, to the subthread it starts.
          files: chatFiles.held(),
        });
        chatFiles.sent();
        mainChat.onSent();
        if (target !== channelId)
          router.push({
            pathname: "/conversation",
            params: { channelId: target },
          });
        return;
      }
      const id = Crypto.randomUUID();
      const sent = await sendConversationMessage(ORGANIZATION_ID, channelId, {
        id,
        text: pendingText,
        // A group's message goes to every Bot in it; another conversation's to its one Bot.
        ...(isGroup ? {} : { botId: agentId }),
      });
      /*
       * HELD FOR A REQUEST (../src/dock/held-for.ts): a message that only agrees, while a Bot waits on the person here.
       * Nothing was posted and nothing runs: the words stay in the box, nothing is said as a failure, and the dock
       * brings the request forward, where only its own control answers or grants.
       */
      const held = heldForSent(sent);
      if (held) {
        if (given === undefined) setText(pendingText);
        if (!drawnAnything) setRevealed(false);
        bringHeldForward(channelId, held);
        return;
      }
      setDelivered({ id, text: pendingText });
      setAwaiting(id);
      mainChat.onSent();
      // Delivered: it is drawn as sent from here on, and no longer as on its way too.
      setSending(null);
      // A failure already seen goes once something new is sent, so it isn't drawn after it.
      store.changeNow(sentAgain);
      chatFiles.sent();
      // A conversation's first message gives its socket something to join.
      watcher.current?.reconnect();
      await history.refresh();
    } catch (failure) {
      // What they wrote goes back in the box, so nothing is lost: ahead of anything typed since, once, by the web
      // app's rule (shared/unsent-words.ts). A first message that didn't go leaves the conversation as it was, its
      // Bot in the middle of the page.
      if (given === undefined)
        setText((typed) => wordsBackAhead(pendingText, typed));
      if (!drawnAnything) setRevealed(false);
      // Said as every send says it (src/unsent.ts): the server's sentence, never a status.
      setError(unsentSaid(failure));
    } finally {
      setSending(null);
    }
  }

  return (
    <Screen>
      <SideSafe
        // The pane beside the Chats list is clear of them already.
        edges={inPane ? [] : ["left", "right"]}
        mode="margin"
        className="flex-1"
      >
        {/* The app draws this screen's header, so it can step aside while the person reads (src/hiding-header.tsx). */}
        {inPane ? null : (
          <Stack.Screen
            options={{
              title: conversation?.name ?? current?.name ?? "",
              headerShown: false,
            }}
          />
        )}
        {/*
         * The page makes room for the keyboard by its own height: the conversation reaches the bottom of the window
         * on both platforms, so the message box rides exactly on the keyboard. (A KeyboardAvoidingView measured itself
         * from under the header on Android and left the box behind the keyboard.)
         */}
        <Animated.View
          style={aboveKeyboard}
          className="flex-1"
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        >
          <View className="flex-1">
            <SentLook.Provider value={sentLook}>
              <MentionableContext.Provider value={mentionable}>
                <ReplyModelLines.Provider value={replyModelLines}>
                  <Transcript
                    store={store}
                    list={list}
                    newest={shownNewest}
                    readRows={readRowsNow}
                    mineItems={mineItems}
                    approvalItems={approvalItems}
                    readAnswers={readAnswers}
                    readReport={readReport}
                    botName={botName}
                    botIds={botIds ?? NO_BOTS}
                    computerWaits={computerWaits}
                    signedIn={Boolean(session)}
                    renderItem={renderItem}
                    header={header}
                    footer={footer}
                    onLoadOlder={loadOlder}
                    sending={Boolean(sending)}
                    calls={calls}
                    carryOn={carryOn}
                    botId={agentId}
                    me={person}
                    people={people}
                    refusals={refusedIn.refusals}
                    speaker={
                      speakers.get(agentId) ??
                      speakers.get(botsHere[0]?.id ?? "") ??
                      NO_SPEAKER
                    }
                    scroll={scroll}
                    side={side}
                    stopped={stopped}
                    job={mainChat.job}
                  />
                </ReplyModelLines.Provider>
              </MentionableContext.Provider>
            </SentLook.Provider>
            {/* An empty conversation opens on the Bot: its orb, its name and what it does, in the middle of the page. */}
            {opensOnBot && current ? (
              <Animated.View
                pointerEvents="none"
                exiting={FadeOut.duration(180)}
                className="absolute inset-0 items-center justify-center gap-4 px-10"
                style={{ paddingTop: headerHeight }}
              >
                <View className="flex-row">
                  <View
                    ref={introOrb}
                    collapsable={false}
                    style={{ opacity: flying ? 0 : 1 }}
                  >
                    <BotOrb
                      seed={current.seed}
                      finish={current.finish}
                      name={current.name}
                      size={88}
                    />
                  </View>
                  {/* A group shows up to four of its Bots, the one the flight carries up first. */}
                  {isGroup
                    ? botsHere
                        .filter((bot) => bot.id !== current.id)
                        .slice(0, 3)
                        .map((bot) => (
                          <View key={bot.id} className="-ml-6">
                            <BotOrb
                              seed={bot.seed}
                              finish={bot.finish}
                              name={bot.name}
                              size={88}
                            />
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
            <View
              className="gap-2"
              style={
                side
                  ? { width: "100%", maxWidth: READING, alignSelf: "center" }
                  : undefined
              }
            >
              <Notice
                message={
                  error ||
                  chatFiles.error ||
                  chatModel?.error ||
                  skip?.error ||
                  channels.error ||
                  history.error ||
                  undefined
                }
              />
              {conversation && !conversation.active ? (
                <Notice
                  tone="info"
                  message={
                    isGroup
                      ? "This chat has ended. Start a new one from the Bot's page."
                      : "This Bot was deleted. You can still read this conversation, but the Bot can't reply."
                  }
                />
              ) : null}
              <Notice message={mainChat.notice} />
              {skip ? <SkipApprovalsLine skip={skip} /> : null}
              {dock}
              {replying ? (
                // The answer to the request the dock has open: its words, its Send, nothing else of the box's.
                <Composer
                  look={{
                    ...mainChat.composerLook,
                    reply: {
                      label: replying.label,
                      sendable: replying.sendable,
                      opened: replying.opened,
                    },
                  }}
                  menu={mainChat.menu}
                  value={dockReply.draft}
                  onChangeText={dockReply.setDraft}
                  onSend={() => void sendReply()}
                  placeholder={replying.placeholder}
                  disabled={!conversation?.active}
                  sending={replySending}
                />
              ) : (
                <Composer
                  look={mainChat.composerLook}
                  scope={mainChat.scopeLine}
                  hint={heldLine.words}
                  inPlace={mainChat.inPlace}
                  tags={mainChat.tags}
                  menu={mainChat.menu}
                  value={text}
                  onChangeText={(typed) => {
                    setText(typed);
                    // Edited: the line about the words that were held no longer applies.
                    heldLine.edited();
                  }}
                  onSend={() => void send()}
                  // The new design's words, with its ellipsis (shared/message-box-words.ts); a screen
                  // reader hears them without it, as today's box says them.
                  placeholder={
                    mainChat.composerLook
                      ? boxPrompt.placeholder
                      : boxPrompt.label
                  }
                  label={boxPrompt.label}
                  disabled={!conversation?.active || (!agentId && !isGroup)}
                  sending={Boolean(sending)}
                  autoFocus={Boolean(draft)}
                  onAttach={
                    attaching
                      ? (from) => void chatFiles.attach(from)
                      : undefined
                  }
                  files={chatFiles.files}
                  onRemoveFile={chatFiles.remove}
                  models={chatModel}
                  skip={skip}
                  stop={
                    offer
                      ? {
                          onStop: () => void stop(),
                          stopping: offer.stopping,
                          label: "Stop the Bot",
                        }
                      : waitStop
                        ? {
                            onStop: stopWaiting,
                            stopping: waitStopping,
                            label: "Stop the Bot",
                          }
                        : undefined
                  }
                />
              )}
            </View>
          </KeyboardBar>
        </Animated.View>
        {mainChat.actions ? (
          // The new design's chat bar: the way back, the title after it, and its more menu (Add people among it).
          <HidingHeader
            shown={hiding.shown}
            back={!inPane}
            leading={inPane ? null : mainChat.back}
            trailing={mainChat.actions}
          >
            {mainChat.title}
          </HidingHeader>
        ) : drawsConversationMenu(conversation, redesign.on) ? (
          /*
           * The new design's chat bar on any other conversation (an older chat or group, a task's own): the way back,
           * its title, and its options at the end, Add people among them, as a subthread's bar
           * (src/main-chat/conversation-menu.tsx).
           */
          <HidingHeader
            shown={hiding.shown}
            back={!inPane}
            trailing={
              <ConversationMenu
                conversation={conversation}
                addPeople={addPeople}
              />
            }
          >
            {mainChat.title ?? heading}
          </HidingHeader>
        ) : (
          <HidingHeader shown={hiding.shown} back={!inPane && !mainChat.back}>
            {mainChat.title ?? heading}
            {mainChat.back ? (
              <View className="absolute left-4">{mainChat.back}</View>
            ) : null}
            {addPeople ? (
              <View className="absolute right-4">
                <IconButton
                  icon={IconUserPlus}
                  label="Add people"
                  onPress={() =>
                    router.push({
                      pathname: "/new-conversation",
                      params: { from: channelId },
                    })
                  }
                />
              </View>
            ) : null}
          </HidingHeader>
        )}
      </SideSafe>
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
  botIds,
  computerWaits,
  signedIn,
  renderItem,
  header,
  footer,
  onLoadOlder,
  sending,
  calls,
  carryOn,
  botId,
  me,
  people,
  refusals,
  speaker,
  scroll,
  side,
  stopped,
  job,
}: {
  /** In a subthread, its job: the lines it ended on and, while that end stands, the strip that closes it. */
  job?: SubthreadJob | undefined;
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
  /** The Bots in the conversation, whose computers may be waiting on the person. */
  botIds: readonly string[];
  /** Set to whether a Bot's computer here waits on the person now: Hand back says so. */
  computerWaits: RefObject<boolean>;
  signedIn: boolean;
  renderItem: ListRenderItem<Item>;
  header: ReactElement | undefined;
  footer: ReactElement | undefined;
  onLoadOlder: () => void;
  /** The person's message is on its way: the Bot's reply joins after it. */
  sending: boolean;
  /** The tool calls the socket carried here, kept after their runs go, which steps are named from. */
  calls: { held: KnownCalls };
  /** The app cards' carry-on group (../src/carry-on.ts). */
  carryOn: CarryOnGroup;
  /** The Bot the conversation is with: whose app a card asks about, where its step doesn't say. */
  botId: string;
  /** The person signed in. */
  me?: string;
  /** In a group, the people in it by id. */
  people: ReadonlyMap<string, string>;
  /** Why the server refused a turn, under the message it is about. */
  refusals: ReadonlyMap<string, string>;
  /** The Bot a live run's step under way is drawn for. */
  speaker: Speaker;
  /** What the hiding header follows of the list's scrolling (../src/hiding-header.tsx). */
  scroll: ReturnType<typeof useHidingHeader>["scroll"];
  /** The room at each side on a big screen, so the messages keep a column to read down. */
  side: number;
  /** Whether OpenBot's note on a stopped run can offer Continue, and what Continue does (../src/run-guard-notice.ts). */
  stopped: { busy: boolean; canSend: boolean; onContinue: () => void };
}) {
  const runs = useLive(store, everyRun);
  // Actions' whole names and own titles, so a step says what its approval card says; drawn again once learned.
  const toolNames = useToolNames();
  // The calls these runs carry, added to those kept: the read steps are named from them too.
  const known = useMemo(() => {
    calls.held = knownCalls(calls.held, runs);
    return calls.held;
  }, [calls, runs]);
  // A reply the run is still writing is drawn from the run, which is ahead of what was read of it.
  const rows = useMemo(() => {
    if (sending) return { live: NO_ITEMS, read: readRows };
    const stale = ahead(runs, newest);
    const read = stale.size
      ? readRows.filter(
          (row) => !(row.kind === "message" && stale.has(row.message.id)),
        )
      : readRows;
    const live = unlessRefused(asMessages(runs, newest), refusals);
    // A run's steps join the newest steps read only when nothing of the person's comes between them.
    if (mineItems.length) return { live: liveRowsOf(live, []).live, read };
    return liveRowsOf(live, read);
  }, [runs, newest, sending, readRows, mineItems.length, refusals]);
  /*
   * What a Bot's computer here waits on the person for (../src/browser-wait.ts): read from the computer, so it is here
   * until the request is answered, the conversation opened again included. An open one is a card where the person is
   * reading, as a decision waiting is; one that is over is a line under the step it named.
   */
  const waitSteps = useMemo(
    () => waitStepsOf(newest, runs, known),
    [newest, runs, known],
  );
  const browser = useBrowserWaits(botIds, waitSteps, signedIn);
  computerWaits.current = browser.waits.some((wait) => wait.state === "open");
  const waitItems = useMemo<Item[]>(
    () =>
      browser.waits.flatMap((wait) =>
        wait.state === "open"
          ? [{ kind: "browserWait" as const, key: `wait:${wait.botId}`, wait }]
          : [],
      ),
    [browser.waits],
  );
  const endedWaits = useMemo(
    () =>
      browser.waits.filter((wait): wait is EndedWait => wait.state === "ended"),
    [browser.waits],
  );
  const items = useMemo(
    () =>
      waitItems.length +
        approvalItems.length +
        rows.live.length +
        mineItems.length ===
      0
        ? (rows.read as Item[])
        : [
            ...waitItems,
            ...approvalItems,
            ...rows.live,
            ...mineItems,
            ...rows.read,
          ],
    [waitItems, approvalItems, rows, mineItems],
  );
  /*
   * What the list draws: the rows, with each line the subthread's job ended on at its moment, and under the last thing
   * said the strip that closes it while its end stands and nothing runs here now (../src/main-chat/job-ended.tsx).
   */
  const busyHere =
    sending || mineItems.length > 0 || runs.some((run) => !run.ended);
  const drawnItems = useMemo<Item[]>(() => {
    if (!job || (job.endings.length === 0 && !job.end)) return items;
    const read = withEndings(rows.read, job);
    const strip: Item[] =
      job.end && job.label && !busyHere
        ? [
            {
              kind: "jobEnded",
              key: "job-ended",
              end: job.end,
              label: job.label,
            },
          ]
        : [];
    return [
      ...strip,
      ...waitItems,
      ...approvalItems,
      ...rows.live,
      ...mineItems,
      ...read,
    ];
  }, [job, items, rows, waitItems, approvalItems, mineItems, busyHere]);
  /*
   * The steps of the latest turn of a job the person stopped: a step their Stop cut off there says "stopped", as the
   * web app's does, never "interrupted" (../src/run-steps.ts `CutOffWord`). Read from the job's state, live and after a
   * reload; an earlier turn's cut-off step was cut off by nobody's choice.
   */
  const stoppedSteps = useMemo(() => {
    if (!job?.stoppedByYou) return null;
    for (const item of items) {
      if (item.kind === "message" && item.message.role === "person")
        return null;
      if (item.kind === "steps") return item.key;
    }
    return null;
  }, [job?.stoppedByYou, items]);
  const { cancel, cancelling, problem } = browser;
  // A run of steps is said in the words of the calls the socket carried, which can come after its messages; a step
  // still under way, as what the Bot is doing now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: toolNames says when a step's words change, once learned
  const drawRow = useCallback<ListRenderItem<Item>>(
    (info) => {
      const item = info.item;
      if (item.kind === "browserWait") {
        const wait = item.wait;
        const requestId = wait.requestId;
        return (
          <ComputerWaitCard
            botName={botName(wait.botId)?.trim() || "Your Bot"}
            {...(wait.reason ? { reason: wait.reason } : {})}
            holding={wait.holding}
            busy={cancelling}
            {...(problem ? { error: problem } : {})}
            onTakeControl={() =>
              router.push({
                pathname: "/computer",
                params: { botId: wait.botId },
              })
            }
            {...(requestId
              ? { onCancel: () => void cancel(wait.botId, requestId) }
              : {})}
          />
        );
      }
      if (item.kind === "jobEnding") return <JobEndingLine text={item.text} />;
      if (item.kind === "jobEnded")
        return (
          <JobEndedStrip
            end={item.end}
            label={item.label}
            bot={{
              name: speaker.name,
              seed: speaker.seed,
              finish: speaker.finish,
            }}
          />
        );
      if (item.kind !== "steps") return renderItem(info);
      if (item.going)
        return (
          <MessageWorking
            seed={speaker.seed}
            finish={speaker.finish}
            name={speaker.name}
            label={`${item.going}…`}
          />
        );
      // A request from the computer that is over, under the step it named, while it is still the computer's last word.
      const ended = endedWaits.find((wait) =>
        item.steps.some(
          (step) =>
            step.id === wait.toolCallId ||
            liveStepCall(step) === wait.toolCallId,
        ),
      );
      const line = (
        <StepsLine
          steps={stepLines(
            item.steps,
            known,
            item.key === stoppedSteps ? "stopped" : "interrupted",
          )}
        />
      );
      if (!ended) return line;
      return (
        <View className="gap-3">
          {line}
          <ComputerWaitEnded
            title={ended.ended.title}
            done={ended.ended.done}
            {...(ended.reason ? { reason: ended.reason } : {})}
          />
        </View>
      );
    },
    [
      renderItem,
      known,
      speaker,
      botName,
      cancel,
      cancelling,
      problem,
      endedWaits,
      stoppedSteps,
      toolNames,
    ],
  );
  const drawnFrom = useMemo(
    () => ({
      known,
      endedWaits,
      cancelling,
      problem,
      stoppedSteps,
      toolNames,
    }),
    [known, endedWaits, cancelling, problem, stoppedSteps, toolNames],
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
  /*
   * The app cards that are the latest thing here: newest first, the cards before anything the person said or has on its
   * way, while the Bot is not working. Only these carry the task on (../src/carry-on.ts), as on the web app.
   */
  const working = sending || runs.some((run) => !run.ended);
  const latest = useMemo(() => {
    const found = new Set<string>();
    if (working || mineItems.length) return found;
    for (const item of items) {
      if (item.kind !== "message") continue;
      if (item.message.role === "person") break;
      if (item.message.role === "tool" && appPromptOf(item.message.text))
        found.add(item.message.id);
    }
    return found;
  }, [items, working, mineItems.length]);
  // OpenBot's note on a stopped run offers Continue only as the conversation's last word, with the Bot free.
  const continueId = continueOn(items, {
    busy: working || stopped.busy,
    canSend: stopped.canSend,
  });
  const onContinue = stopped.onContinue;
  const stoppedHere = useMemo(
    () => ({ on: continueId, onContinue }),
    [continueId, onContinue],
  );
  const cards = useMemo(
    () => ({
      group: carryOn,
      botId,
      botName,
      latest,
      people,
      refusals,
      ...(me ? { me } : {}),
    }),
    [carryOn, botId, botName, latest, me, people, refusals],
  );
  return (
    <AppCardsContext.Provider value={cards}>
      <StoppedContext.Provider value={stoppedHere}>
        <DrawnContext.Provider value={setting}>
          <FlatList
            ref={list}
            className="flex-1"
            inverted
            data={drawnItems}
            // A run of steps is named from the calls, and a computer's request is read from the computer: either can
            // change while the messages don't.
            extraData={drawnFrom}
            keyExtractor={keyOf}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            {...scroll}
            // Drawn bottom up, so a long conversation opens at its newest message; a short one is pushed to the top
            // rather than hanging at the bottom over an empty page. On the list itself, so the messages' own margins
            // stay inside the column.
            style={side ? { paddingHorizontal: side } : undefined}
            contentContainerClassName="grow justify-end px-4 py-5"
            // The lines' gap, and a line that draws nothing gives it back (../src/transcript-rows.ts).
            contentContainerStyle={TRANSCRIPT_CONTENT}
            CellRendererComponent={TranscriptCell}
            ListHeaderComponent={header}
            // The top of an inverted list: room for the header, and the older messages are read once the person
            // scrolls near it.
            ListFooterComponent={footer}
            onEndReached={onLoadOlder}
            onEndReachedThreshold={0.5}
            renderItem={drawRow}
          />
        </DrawnContext.Provider>
      </StoppedContext.Provider>
    </AppCardsContext.Provider>
  );
});

/** A pill behind the header's names: iOS 26's glass, and the scheme's fill elsewhere. */
function NamePill({ children }: { children: ReactNode }) {
  if (Platform.OS === "ios" && isLiquidGlassAvailable())
    return (
      <GlassView
        glassEffectStyle="regular"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 999,
        }}
      >
        {children}
      </GlassView>
    );
  return (
    <View className="flex-row items-center gap-0.5 rounded-full bg-fill px-2 py-[3px]">
      {children}
    </View>
  );
}

/**
 * The note on a stopped run that offers Continue (../src/run-guard-notice.ts), by its message's id, and what Continue
 * does. Null outside a conversation's list.
 */
const StoppedContext = createContext<{
  on: string | null;
  onContinue: () => void;
} | null>(null);

/** OpenBot's note on a run it stopped: the app's notice, with Continue where it is the conversation's last word. */
function StoppedNote({ message }: { message: ConversationMessage }) {
  const stopped = useContext(StoppedContext);
  return (
    <RunGuardNotice
      text={message.text}
      {...(stopped && stopped.on === message.id
        ? { onContinue: stopped.onContinue }
        : {})}
    />
  );
}

/** The Bot a line of the conversation is from, for its orb while it works. */
type Speaker = {
  seed: string | null;
  finish: string | null | undefined;
  name: string;
};
// No Bot record to read a finish from: drawn from the empty seed, as before.
const NO_SPEAKER: Speaker = { seed: "", finish: null, name: "Bot" };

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
  handRows,
}: {
  message: ConversationMessage;
  bot: Speaker;
  /** In a main chat or a subthread: the rows for the work this reply handed out (src/main-chat/hand-row.ts). */
  handRows?: MainChat["handRows"];
  /** In a group, each Bot's reply carries its orb and name, as the web app's group conversation does. */
  named?: boolean;
  /** What it waits on is decided in this chat, on its card: the reply only says it is waiting. */
  decidingHere?: boolean;
  /** Opens what the Bot is waiting on: the approval inbox, where its request or question is. */
  onReview: () => void;
}) {
  // The conversation this is, so Work on it on an item raised here sends here.
  const { channelId: here } = useLocalSearchParams<{ channelId?: string }>();
  // What started a turn nobody typed (Work on it, a routine, a task handed off, another Bot's ask, a follow-up, a
  // goal): the app's own line, as on the web app. The Bot was sent its instruction; nothing here is in the person's
  // name (David, 2026-12-08).
  const origin = originLine(message.origin);
  if (origin?.kind === "chip")
    return (
      <MessageItemOrigin
        icon={ORIGIN_ICONS[origin.icon]}
        // Which Bot sent a task, or passed something on to it, and the way back to where it was asked.
        label={
          origin.taskId ? <TaskSentFrom taskId={origin.taskId} /> : origin.label
        }
        title={origin.text}
      />
    );
  if (origin?.kind === "event")
    return <MessageEvent icon={EVENT_ICONS[origin.icon]} text={origin.text} />;
  // An origin this app does not know draws nothing, as a client should.
  if (message.origin) return null;
  // A check-in the person watches (a Chief of Staff's first look) starts with the server's words to its Bot, which
  // nobody here wrote: drawn as the event it is, as on the web app.
  if (message.role === "person" && readLiveCheckIn(message.text) !== null)
    return (
      <MessageEvent
        icon={IconRadar}
        text="Looking across your connectors and Bots for what needs your input."
      />
    );
  if (message.role === "person") {
    const said = named ? (
      <PersonHere message={message} />
    ) : (
      <SentLine text={message.text} />
    );
    // The files the message carries, a file given in answer to a Bot's question included, as the
    // shared conversation draws them (MessageFiles); none on a server from before it served them.
    const files = filesOn(message);
    if (!files.length) return said;
    return (
      <View className="items-end" style={{ gap: 5 }}>
        <MessageFiles files={files} />
        {message.text ? said : null}
      </View>
    );
  }
  // What the person told a job in its thread: their words, where they said them, never the Bot's (`isSteerLine`).
  if (isSteerLine(message))
    return message.text.trim() ? (
      <MessageEvent
        icon={IconCornerDownRight}
        text={`${TOLD_IT} “${message.text.trim()}”`}
      />
    ) : null;
  // OpenBot's own note on a run it stopped: the app's notice, never more of what the Bot said, in a group too.
  if (message.role === "bot" && isRunGuardNotice(message.id))
    return message.text ? <StoppedNote message={message} /> : null;
  // A turn that was stopped (the person's Stop, or on the server): said quietly, never as a failure (../src/live-run.ts).
  if (message.role === "bot" && stoppedNote(message))
    return <TurnStoppedNotice text={message.text} />;
  if (message.role === "bot") {
    const hand = handRows?.(message);
    const unfinished =
      message.status === "queued" || message.status === "running";
    // The cards the Bot drew in this message, under what it said, in the order it drew them. A group's reply saves its
    // steps (a group lists no tool lines): an app it couldn't use or an item it raised is drawn from them, as its card.
    const raisedCards = savedCards(message);
    const drew = drawable(message).length > 0 || raisedCards.length > 0;
    if (unfinished && !message.text && !drew)
      return (
        <MessageWorking
          seed={bot.seed}
          finish={bot.finish}
          name={bot.name}
          label={message.status === "queued" ? "Starting…" : "Thinking…"}
        />
      );
    const content =
      message.text || drew ? (
        <View className="gap-3">
          {message.text ? (
            <Message from="bot" text={message.text} streaming={unfinished} />
          ) : null}
          {raisedCards.map((card) => (
            <StepCard
              key={card.id}
              text={card.text}
              stepId={card.id}
              here={here}
            />
          ))}
          {drew ? <DrawnCards message={message} /> : null}
        </View>
      ) : null;
    const said = content ? (
      named ? (
        <View className="gap-1">
          <View className="flex-row items-center gap-2">
            <BotOrb
              seed={bot.seed}
              finish={bot.finish}
              name={bot.name}
              size={20}
            />
            <Text variant="caption" tone="muted" className="font-medium">
              {bot.name}
            </Text>
          </View>
          <View className="pl-7">{content}</View>
        </View>
      ) : (
        content
      )
    ) : message.toolCalls && !hand?.noCount ? (
      <ToolLine count={message.toolCalls} />
    ) : null;
    // The work it handed out, as the design's row under its reply, in place of a count of its calls.
    const rows = hand?.jobs.length ? <HandRows jobs={hand.jobs} /> : null;
    // Waiting on the person: one quiet line, as the web app says it; the decision's card is below it in this
    // chat, or, when it isn't one this chat can answer, a link to where it is.
    // A Team Bot asking to use the person's own account (a group's reply): their card, or for anybody else, the ask.
    if (message.consent)
      return (
        <View className="gap-2">
          {named ? said : null}
          <ConsentHere message={message} />
        </View>
      );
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
    // In a group, as the web app's group says it: the failure's own words in red, or that the Bot couldn't answer.
    if (message.status === "failed" && !message.declined && named)
      return (
        <View className="gap-2">
          <View className="flex-row items-center gap-2">
            <BotOrb
              seed={bot.seed}
              finish={bot.finish}
              name={bot.name}
              size={20}
            />
            <Text variant="caption" tone="muted" className="font-medium">
              {bot.name}
            </Text>
          </View>
          <Text
            tone="danger"
            accessibilityRole="alert"
            className="pl-7 text-sm leading-5"
          >
            {message.text || "This Bot couldn't answer."}
          </Text>
          <ConnectAi reasons={[message.text, message.reason]} />
        </View>
      );
    if (message.status === "failed" && !message.declined)
      return (
        <View className="gap-2">
          {said}
          <MessageEvent
            icon={IconAlertCircle}
            tone="danger"
            text={REPLY_STOPPED}
          />
          <ConnectAi reasons={[message.text, message.reason]} />
          <FailedReplyDetails message={message} />
        </View>
      );
    if (message.declined && message.text)
      return (
        <View className="gap-2">
          <MessageEvent text={message.text} />
          <ConnectAi reasons={[message.text, message.reason]} />
        </View>
      );
    // A finished reply in a Bot's chat: a long press says which model wrote it (../src/reply-menu.tsx).
    const shown =
      said && !named && !unfinished && message.text ? (
        <ReplyMenu id={message.id} text={message.text}>
          {said}
        </ReplyMenu>
      ) : (
        said
      );
    if (rows)
      return (
        <View className="gap-1">
          {shown}
          {rows}
        </View>
      );
    if (hand?.noCount) return shown;
    return shown ?? <ToolLine count={0} />;
  }
  if (message.role === "tool") {
    if (cardOf(message.text))
      return <StepCard text={message.text} stepId={message.id} here={here} />;
    return message.text ? (
      <MessageEvent icon={IconTool} text={message.text} />
    ) : (
      <ToolLine count={0} />
    );
  }
  return message.text ? <MessageEvent text={message.text} /> : null;
});

/**
 * A message, and under it why the server refused the turn it started, where it did: the web app's notice, one outlined
 * row with the sentence in the foreground and a warning beside it.
 */
function WithRefusal({ id, children }: { id: string; children: ReactNode }) {
  const refusal = useContext(AppCardsContext)?.refusals?.get(id);
  if (!refusal) return <>{children}</>;
  return (
    <View className="gap-3">
      {children}
      <RefusalNotice said={refusal} />
    </View>
  );
}

/**
 * A person's message in a group: their own on the right, anybody else's on the left under their name, as the web app's
 * group conversation names them: in it or not (those who left are named by the pages), "Deleted user" for a line whose
 * sender deleted their account (it has no sender), in the words both apps read (shared/conversation-names.ts).
 */
function PersonHere({ message }: { message: ConversationMessage }) {
  const cards = useContext(AppCardsContext);
  const id = message.personId;
  if (id && id === cards?.me)
    return <Message from="person" text={message.text} />;
  const sender = senderSaid(id, {
    me: cards?.me,
    people: cards?.people ?? NO_PEOPLE,
  });
  return <Message from="person" text={message.text} sender={sender} />;
}
const NO_PEOPLE: ReadonlyMap<string, string> = new Map();

/**
 * A Team Bot's ask in a group: only the person whose account it asked for answers it; everyone else sees the ask, as on
 * the web app's group conversation.
 */
function ConsentHere({ message }: { message: ConversationMessage }) {
  const cards = useContext(AppCardsContext);
  const consent = message.consent;
  if (!consent) return null;
  return message.personId && message.personId === cards?.me ? (
    <TeamBotConsentCard
      botId={consent.botId}
      serverId={consent.serverId}
      message={message.text}
    />
  ) : (
    <Text tone="muted" className="text-sm leading-5">
      {`Asked someone else for permission to use their own ${consent.serverId} account.`}
    </Text>
  );
}

/**
 * A Bot's request to act, waiting in this chat, on the web app's decision card: what it wants to do,
 * why it asks, what it would send, and the answers the server takes.
 */
const ApprovalHere = memo(function ApprovalHere({
  request,
  botName,
  busy,
  error,
  onDecide,
}: {
  request: Approval;
  botName?: string;
  busy: boolean;
  /** Why the last decision didn't go through. */
  error?: string;
  /** Decides the request with the given id. */
  onDecide: (id: string, decision: PhoneDecision) => Promise<void>;
}) {
  const card = approvalCard(request.action);
  return (
    <DecisionCard
      title={approvalTitle(request.action, botName)}
      caption={card.caption}
      busy={busy}
      error={error}
      options={approvalChoices(request.action, request.allowedDecisions).map(
        (choice) => ({
          value: choice,
          label: decisionLabel(request.action, choice),
          description: decisionDescription(request.action, choice),
        }),
      )}
      onSubmit={(choice) => void onDecide(request.id, choice as PhoneDecision)}
    >
      <View className="gap-2">
        <ApprovalPictures
          approvalId={request.id}
          pictures={request.action.pictures}
        />
        <ApprovalLines card={card} />
      </View>
    </DecisionCard>
  );
});

/**
 * "Share details" under a reply that stopped: why it stopped, and the run or the message the server finds it by. A failure the run said live is drawn as `error:<run>` (../src/live-run.ts).
 */
function FailedReplyDetails({ message }: { message: ConversationMessage }) {
  const share = useShareDetails();
  const runId = message.id.startsWith("error:")
    ? message.id.slice("error:".length)
    : undefined;
  // A failure the run said live is its error. A failed reply the server keeps may hold the start of what the Bot
  // wrote, so only its reason goes: what anybody wrote stays out of a report (../src/error-details.ts).
  const why = (runId ? message.text : message.reason)?.trim();
  return (
    <Text
      accessibilityRole="button"
      onPress={() =>
        share(why || "This reply stopped before it finished.", {
          ...(runId ? { runId } : { messageId: message.id }),
        })
      }
      variant="caption"
      className="self-start pl-[22px] font-medium text-foreground underline"
    >
      Share details
    </Text>
  );
}

/**
 * "Connect your AI", under a reply that failed because no AI is connected (the server's own sentence, ../src/setup.ts),
 * to the screen that connects one. Under any other failure, nothing.
 */
function ConnectAi({ reasons }: { reasons: (string | null | undefined)[] }) {
  const route = reasons
    .map((reason) => connectAiRouteFor(reason))
    .find((found) => found !== null);
  // A conversation the provider won't take again: the sentence asks for a new one, as the web app's button does.
  if (
    !route &&
    reasons.some((reason) => /\bstart a new conversation\b/i.test(reason ?? ""))
  )
    return (
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        onPress={() => router.push("/new-conversation")}
      >
        New conversation
      </Button>
    );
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
  bots: {
    id: string;
    name: string;
    seed: string | null;
    finish: string | null | undefined;
  }[];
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
      className="items-center active:opacity-60"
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
              finish={bot.finish}
              name={bot.name}
              size={22}
              state={working && index === 0 ? "working" : "idle"}
            />
          </View>
        ))}
      </Animated.View>
      {/* The names on a small pill of the phone's glass, so they read over the page scrolling under them. */}
      <Animated.View style={label} className="-mt-1">
        <NamePill>
          <Text
            numberOfLines={1}
            className="max-w-52 font-medium text-[11px] leading-[14px]"
          >
            {names}
          </Text>
          <Icon icon={IconChevronRight} size={10} color="accent-muted" />
        </NamePill>
      </Animated.View>
    </Pressable>
  );
}
