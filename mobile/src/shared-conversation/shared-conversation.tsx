/**
 * A shared conversation on the phone: people and Bots in one conversation, as the web app's (app/src/components/
 * channels/group-chat.tsx, shared). Shown only to a person the server offers shared conversations to; anyone else
 * opens the same conversation as a plain group (../../app/conversation.tsx).
 *
 * - Everyone's lines, each with its author's face and name; a Bot's line says who asked it, and only that person can
 *   Cancel it while it is queued or Stop it while it works. Running turns stream live for everyone.
 * - What a Bot's turn drew (a chart, a table, a question, an app it couldn't use), live and read back, as a
 *   conversation of one draws each call (./line-draws.ts); its other steps as their lines.
 * - Membership lines ("Ada added Grace"), merged back to back, with the server's own sentence where the app can't name
 *   everyone.
 * - Who else has it open, as faces in the header, and who is typing, over the box.
 * - One @ list for the people and Bots in it: a Bot answers only when named, except while the person is alone in it
 *   with one Bot. Naming a person tells them (the server's push).
 * - What its Bots wait on: the asker's approval card and their question (answered by what they send next); everyone
 *   else reads whom it waits on.
 * - Taken out, or deleted, live or on opening it again: it says so in place.
 */
import { useQuery } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import { router, Stack, useFocusEffect } from "expo-router";
import { Button } from "heroui-native/button";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  FlatList,
  type ListRenderItem,
  Pressable,
  View,
} from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { ApiError, ORGANIZATION_ID } from "../api";
import {
  addConversationBot,
  decideConversationApproval,
  listConversationMessages,
  respondToConversationQuestion,
  sendConversationMessage,
  stopConversationTurn,
  takeOverConversation,
} from "../api/generated/conversations/conversations";
import type {
  Conversation,
  ConversationMessage,
  ConversationWait,
  FormerConversationMember,
} from "../api/generated/model";
import { ApprovalLines } from "../approval-lines";
import { ApprovalPictures } from "../approval-pictures";
import {
  approvalCard,
  approvalTitle,
  sharedApprovalChoices,
} from "../approval-words";
import type { FinishedBot } from "../bot-finish";
import { useChatFiles } from "../chat-extras";
import {
  AccessLost,
  BotOrb,
  Composer,
  DecisionCard,
  Icon,
  KeyboardBar,
  Message,
  MessageEvent,
  Notice,
  PersonAvatar,
  Screen,
  Text,
} from "../components";
import { BotMarkdown } from "../components/bot-markdown";
import {
  type Mentionable,
  MentionableContext,
} from "../components/mention-words";
import {
  TRANSCRIPT_CONTENT,
  TranscriptCell,
} from "../components/transcript-cell";
import {
  botNames,
  botsHere,
  formerIn,
  namedBots,
  namedPeople,
} from "../conversation-names";
import { readConversation } from "../conversation-read";
import {
  askedIn,
  DrawnContext,
  DrawnList,
  type DrawnSetting,
  readReportAs,
} from "../gallery";
import { sendWaitsOn } from "../held-files";
import {
  HidingHeader,
  useHeaderHeight,
  useHidingHeader,
} from "../hiding-header";
import { IconChevronRight, IconTool } from "../icons";
import {
  ConversationMenu,
  drawsConversationMenu,
} from "../main-chat/conversation-menu";
import { conversationOf, showConversation } from "../on-screen";
import { plainMarkdown } from "../plain-markdown";
import { queries } from "../queries";
import { readAgain } from "../query-client";
import {
  BOT_NO_LONGER_HERE,
  personSaid,
  SOMEONE_WHO_LEFT,
  senderSaid,
  UNNAMED_BOT,
} from "../shared-copy/conversation-names";
import {
  listSaid,
  type MembershipEvent,
  membershipSaid,
} from "../shared-copy/membership-words";
import { mentionLabel } from "../shared-copy/mention-words";
import { mentionableIds } from "../shared-copy/mentionable";
import { readToolName } from "../shared-copy/tool-name";
import { StepCard } from "../step-card";
import { useToolNames } from "../tool-names";
import { pressSaid, unsentSaid } from "../unsent";
import { useShowsBot } from "../use-listed-bots";
import { useLoad } from "../use-load";
import { useRedesign } from "../use-redesign";
import { READING, sideRoom } from "../wide";
import {
  afterTakeOver,
  canType,
  type DriverState,
  drivenState,
} from "./driver";
import { DriverBar } from "./driver-bar";
import { BotFace, PersonFace } from "./faces";
import { lineDraws } from "./line-draws";
import { takeMention } from "./mention-request";
import { MessageFiles } from "./message-files";
import { noteSharedRefusal } from "./offered";
import { type RunReply, shownText } from "./run-reply";
import {
  attachmentIdsOf,
  filesOn,
  sharedAttachingOffered,
} from "./shared-files";
import {
  SHARED_PAGE,
  sharedKeys,
  useAccessLost,
  useSayTyping,
  useSharedLines,
  useSharedMembers,
  useSharedPresence,
  useSharedTurnStreams,
  useSharedWaits,
  useWhoIsTyping,
} from "./use-shared";
import {
  aloneWithOneBot,
  answersQuestion,
  askedBySaid,
  botLineControl,
  botLineNote,
  CONVERSATION_TURN_OVER,
  CONVERSATION_WAIT_ANSWERED,
  emptyLine,
  membershipRuns,
  mentionQuery,
  type Names,
  namedIn,
  owesReply,
  sharedFailureSaid,
  sharedSendBody,
  typingLine,
  waitingOnSaid,
  withMention,
} from "./words";

const SideSafe = withUniwind(SafeAreaView);

type Bot = {
  id: string;
  name: string;
  seed: string | null;
  /** Its finish (its orb's colour); null where the server names none. */
  finish: FinishedBot["finish"] | undefined;
};
type Pick = { kind: "bot" | "person"; id: string; name: string };

/**
 * The new design is on for this person (useRedesign): faces are drawn its way, a person's circle and a Bot's orb in
 * its finish. Off, everything is drawn as before.
 */
export const NewDesign = createContext(false);

/** A Bot's face: its orb in its finish in the new design, its seed orb before. */
function BotMark({
  bot,
  id,
  name,
  size,
  working = false,
}: {
  bot: Bot | undefined;
  id: string;
  name: string;
  size: number;
  working?: boolean;
}) {
  if (useContext(NewDesign))
    return (
      <BotFace
        bot={{
          id,
          name,
          avatarSeed: bot?.seed ?? null,
          finish: bot?.finish ?? null,
        }}
        size={size}
      />
    );
  return (
    <BotOrb
      seed={bot?.seed ?? null}
      finish={bot?.finish ?? null}
      name={name}
      size={size}
      state={working ? "working" : "idle"}
    />
  );
}

/** A person's face: the new design's circle, or the avatar before. */
function PersonMark({ name, size }: { name: string; size: number }) {
  if (useContext(NewDesign)) return <PersonFace name={name} size={size} />;
  return <PersonAvatar name={name} size={size} />;
}

/** A failure in the person's words: a shared refusal by its code, else the server's own. */
function said(error: unknown, fallback: string): string {
  if (error instanceof ApiError)
    return sharedFailureSaid(error.code, pressSaid(error, fallback));
  return pressSaid(error, fallback);
}

/** A write whose answer may say it was over already: a turn ended, or a wait someone else answered. */
async function doneIfOver(write: Promise<unknown>, code: string) {
  try {
    await write;
  } catch (error) {
    if (error instanceof ApiError && error.code === code) return;
    throw error;
  }
}

export function SharedConversation({
  channelId,
  conversation,
  me,
  inPane = false,
}: {
  channelId: string;
  conversation: Conversation;
  me: string | undefined;
  inPane?: boolean;
}) {
  const hiding = useHidingHeader();
  const headerHeight = useHeaderHeight();
  const keyboard = useReanimatedKeyboardAnimation();
  const aboveKeyboard = useAnimatedStyle(() => ({
    paddingBottom: Math.abs(keyboard.height.value),
  }));
  const [width, setWidth] = useState(0);
  const side = sideRoom(width);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Pick[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState<{
    id: string;
    text: string;
    owes: boolean;
  } | null>(null);
  // The lines before the newest page, read a page at a time as the person scrolls back to them.
  const [older, setOlder] = useState<{
    lines: ConversationMessage[];
    /** Who those pages name that is no longer in it (`formerMembers`). */
    former: readonly FormerConversationMember[];
    cursor: string | null | undefined;
    reading: boolean;
    error: boolean;
  }>(NO_OLDER);
  const [stopping, setStopping] = useState<string | null>(null);
  // The new design (useRedesign): faces its way, who drives and Take over, and files where the server takes them.
  const redesign = useRedesign(Boolean(me)).on;
  const deployment = useLoad(queries.deployment(), Boolean(me)).data;
  const attaching = redesign && sharedAttachingOffered(deployment);
  // Its bar's options, in the new design (../main-chat/conversation-menu.tsx).
  const menu = drawsConversationMenu(conversation, redesign);
  const chatFiles = useChatFiles(channelId);
  // Take over pressed, or its answer: null while the conversation's own reading stands.
  const [taking, setTaking] = useState<DriverState | null>(null);

  const [streamed, setStreamed] = useState<ReadonlySet<string>>(new Set());
  const lines = useSharedLines(channelId, true, streamed);
  // Read with its error as the server gave it, so a 404 is seen as one (useLoad keeps only the message).
  const conversationQuery = useQuery(queries.conversation(channelId));
  const conversationRead = {
    data: conversationQuery.data,
    error: conversationQuery.error,
    pending: conversationQuery.isFetching,
    refresh: conversationQuery.refetch,
  };
  // Taken out, or deleted: told on the socket or refused on a read, it lets go at once (./access.ts).
  const gone = useAccessLost(channelId, {
    linesError: lines.error,
    linesReadAt: lines.dataUpdatedAt,
    conversationError: conversationRead.error,
    conversationPending: conversationRead.pending,
  });
  const newest = gone ? undefined : lines.data?.messages;
  const read = useMemo(() => {
    if (gone || !newest) return NO_LINES;
    if (!older.lines.length) return newest;
    const held = new Set(newest.map((line) => line.id));
    return [...newest, ...older.lines.filter((line) => !held.has(line.id))];
  }, [gone, newest, older.lines]);
  // Nothing of it stays in memory either: the earlier pages read go too.
  useEffect(() => {
    if (gone) setOlder(NO_OLDER);
  }, [gone]);
  // Lost mid-reply, every live follow closes: the gateway would go on sending it otherwise.
  const live = useSharedTurnStreams(
    channelId,
    newest ?? NO_LINES,
    undefined,
    gone,
  );
  const firstCursor = lines.data?.nextCursor;
  const loadOlder = async () => {
    const cursor = older.cursor === undefined ? firstCursor : older.cursor;
    if (!cursor || older.reading || gone) return;
    setOlder((now) => ({ ...now, reading: true, error: false }));
    try {
      const page = await listConversationMessages(ORGANIZATION_ID, channelId, {
        limit: SHARED_PAGE,
        cursor,
      });
      setOlder((now) => ({
        lines: [...now.lines, ...page.messages],
        former: formerIn({ formerMembers: now.former }, page) ?? [],
        cursor: page.nextCursor ?? null,
        reading: false,
        error: false,
      }));
    } catch {
      setOlder((now) => ({ ...now, reading: false, error: true }));
    }
  };
  useEffect(() => setStreamed(live.streamed), [live.streamed]);
  const members = useSharedMembers(channelId, !gone).data;
  const botsHeld = useLoad(queries.bots()).data;

  // The people in it now: who the @ list, the title and the faces name.
  const people = useMemo(
    () =>
      new Map(
        (members ?? [])
          .filter((member) => member.kind === "person")
          .map((member) => [
            member.id,
            member.name?.trim() || member.email?.trim() || SOMEONE_WHO_LEFT,
          ]),
      ),
    [members],
  );
  /*
   * WHO THE LINES NAME, IN IT OR NOT (../conversation-names.ts): those in it now, and those who left it or were taken
   * out, as every page read names them (`formerMembers`), so what they said, asked and did keeps their name, as the
   * web app keeps it. Each Bot is drawn from the reader's own record of it, else from what the conversation says of it:
   * a Bot somebody else brought in is drawn in its own finish.
   */
  const former = useMemo(
    () => formerIn(lines.data ?? undefined, { formerMembers: older.former }),
    [lines.data, older.former],
  );
  const everyBot = useMemo(() => {
    const listed = (members ?? []).filter((member) => member.kind === "bot");
    const ids = listed.length
      ? listed.map((member) => member.id)
      : conversation.botIds;
    return namedBots(ids, members, former, botsHeld, "Bot");
  }, [members, former, botsHeld, conversation.botIds]);
  const bots = useMemo<Bot[]>(() => botsHere(everyBot), [everyBot]);
  /*
   * Whom @ offers beyond the Bots in it (the one rule, shared-copy/mentionable.ts): in the new design every other Bot
   * the person can use, added to the conversation as the message goes, as the web app adds one.
   */
  const showsBot = useShowsBot(redesign, Boolean(me));
  const botsToAdd = useMemo<Bot[]>(() => {
    if (!redesign || !showsBot || !botsHeld) return [];
    const inIt = bots.map((bot) => bot.id);
    return mentionableIds({
      usable: botsHeld,
      inIt,
      shows: showsBot,
      anyBot: true,
    })
      .filter((id) => !inIt.includes(id))
      .flatMap((id) => {
        const own = botsHeld.find((bot) => bot.id === id);
        return own
          ? [
              {
                id,
                name: own.name,
                seed: own.avatarSeed ?? null,
                finish: own.finish ?? null,
                here: false,
              },
            ]
          : [];
      });
  }, [redesign, showsBot, botsHeld, bots]);
  const names: Names = useMemo(
    () => ({
      me,
      people: namedPeople(members, former),
      bots: botNames(everyBot),
    }),
    [me, members, former, everyBot],
  );
  const alone = aloneWithOneBot([...people.keys()], bots.length, me);
  // In the new design, whom a line can tag, each drawn as the design's chip: the Bots in it, then its people.
  const mentionable = useMemo<Mentionable[]>(
    () =>
      redesign
        ? [
            ...bots.map((bot) => ({
              id: bot.id,
              name: bot.name,
              bot: { seed: bot.seed, finish: bot.finish ?? null },
            })),
            ...[...people].map(([id, name]) => ({ id, name })),
          ]
        : [],
    [redesign, bots, people],
  );
  // What every Bot line's cards share: how a report reads its figures, as the Bot that drew it, and the Bots' names.
  // Each line adds which of its cards are arriving and what its questions were answered (BotLine).
  const drawnSetting = useMemo<DrawnSetting>(
    () => ({
      arriving: NO_IDS,
      answers: NO_ANSWERS,
      readReport: (botId, name, args) => readReportAs(botId ?? "", name, args),
      botName: (id) => names.bots.get(id),
    }),
    [names],
  );

  const working = read.some(
    (line) => line.status === "running" || line.status === "queued",
  );
  const waitsLive = working || read.some((line) => line.status === "waiting");
  const waits = useSharedWaits(channelId, !gone, waitsLive).data ?? NO_WAITS;
  const myQuestion = waits.find(
    (wait) => wait.askedFor === me && wait.kind === "question" && wait.question,
  );

  const present = useSharedPresence(channelId, !gone);
  const here = present.filter(
    (person) => person.personId !== me && people.has(person.personId),
  );
  const sayTyping = useSayTyping(channelId);
  const typing = typingLine(useWhoIsTyping(channelId, me));

  // In front: the conversation is on screen for the server and the push, and what was said is marked read.
  const [inFront, setInFront] = useState(false);
  const refetchLines = lines.refetch;
  useFocusEffect(
    useCallback(() => {
      const leave = showConversation(channelId);
      setInFront(AppState.currentState === "active");
      const appState = AppState.addEventListener("change", (state) =>
        setInFront(state === "active"),
      );
      const arrived = Notifications.addNotificationReceivedListener(
        (notification) => {
          if (conversationOf(notification.request.content.data) === channelId)
            void refetchLines();
        },
      );
      return () => {
        leave();
        setInFront(false);
        appState.remove();
        arrived.remove();
      };
    }, [channelId, refetchLines]),
  );
  // Back from the People sheet with someone to mention ("Mention in conversation"): the message starts with them.
  useFocusEffect(
    useCallback(() => {
      const pick = takeMention(channelId);
      if (!pick) return;
      setText((now) =>
        withMention(
          `${now}${now && !now.endsWith(" ") ? " " : ""}@`,
          pick.name,
        ),
      );
      setPicked((now) =>
        now.some((held) => held.id === pick.id) ? now : [...now, pick],
      );
    }, [channelId]),
  );
  const newestId = read[0]?.id;
  useEffect(() => {
    if (inFront && newestId && !gone)
      // Read in every list at once, then told to the server, as a chat is (../conversation-read.ts).
      void readConversation(channelId).catch(() => {});
  }, [inFront, channelId, newestId, gone]);

  // The message being sent is drawn at once, under the id the server keeps it by.
  const shown = useMemo(
    () =>
      sending && !read.some((line) => line.id === sending.id)
        ? [
            {
              id: sending.id,
              role: "person",
              personId: me ?? null,
              botId: null,
              text: sending.text,
              status: "completed",
              createdAt: new Date().toISOString(),
            } satisfies ConversationMessage,
            ...read,
          ]
        : read,
    [sending, read, me],
  );
  const heads = useMemo(() => membershipRuns([...shown].reverse()), [shown]);

  const settle = () =>
    readAgain(sharedKeys.lines(channelId), sharedKeys.waits(channelId));

  // Who drives a shared subthread (./driver.ts): the newest reading of the conversation, unless Take over was pressed.
  const current = conversationRead.data?.conversation ?? conversation;
  const readAt = conversationQuery.dataUpdatedAt;
  useEffect(() => {
    // A new reading of who drives settles what Take over left.
    if (readAt) setTaking(null);
  }, [readAt]);
  // S6 seam: pass `driverPersonId` here once the generated Conversation carries it.
  const driving: DriverState = redesign
    ? (taking ?? drivenState(current, { me }))
    : "free";
  const driverBot = bots[0];

  async function takeOver() {
    setTaking("taking");
    setError("");
    try {
      const change = await takeOverConversation(ORGANIZATION_ID, channelId, {
        expectedRun: current.run ?? 0,
      });
      setTaking(afterTakeOver({ kind: "taken", driver: change.driver }));
      void conversationRead.refresh();
    } catch (failure) {
      // Somebody else first, or no clear answer: it says so until the person presses Refresh.
      setTaking(
        afterTakeOver(
          failure instanceof ApiError
            ? { kind: "refused", code: failure.code }
            : { kind: "lost" },
        ),
      );
    }
  }
  function readWhoDrives() {
    setTaking(null);
    void conversationRead.refresh();
  }

  async function stop(line: ConversationMessage) {
    setStopping(line.id);
    setError("");
    try {
      await doneIfOver(
        stopConversationTurn(ORGANIZATION_ID, channelId, line.id),
        CONVERSATION_TURN_OVER,
      );
    } catch (failure) {
      noteSharedRefusal(failure);
      setError(said(failure, "That reply could not be stopped."));
    } finally {
      setStopping(null);
      settle();
    }
  }

  async function decide(approvalId: string, decision: "allow" | "deny") {
    setError("");
    try {
      await doneIfOver(
        decideConversationApproval(ORGANIZATION_ID, channelId, approvalId, {
          decision,
        }),
        CONVERSATION_WAIT_ANSWERED,
      );
    } catch (failure) {
      noteSharedRefusal(failure);
      setError(said(failure, "Your answer could not be sent."));
    } finally {
      settle();
    }
  }

  async function send() {
    const words = text.trim();
    if (!words || sending) return;
    if (!canType(driving)) return;
    // A file still on its way isn't held yet: the message waits for it (../held-files.ts).
    const waitingOn = attaching ? sendWaitsOn(chatFiles.files) : null;
    if (waitingOn) {
      setError(waitingOn);
      return;
    }
    const attachmentIds = attaching ? attachmentIdsOf(chatFiles.files) : [];
    const named = namedIn(text, picked);
    setError("");
    setText("");
    setPicked([]);
    hiding.show();
    try {
      if (myQuestion?.question && answersQuestion(named)) {
        await doneIfOver(
          respondToConversationQuestion(
            ORGANIZATION_ID,
            channelId,
            myQuestion.question.id,
            { response: words },
          ),
          CONVERSATION_WAIT_ANSWERED,
        );
      } else {
        const id = Crypto.randomUUID();
        setSending({ id, text: words, owes: owesReply(alone, named) });
        // A Bot picked that isn't in it yet is added first, as the web app adds one.
        for (const botId of named.botIds.filter((one) =>
          botsToAdd.some((bot) => bot.id === one),
        ))
          await addConversationBot(ORGANIZATION_ID, channelId, { botId });
        await sendConversationMessage(
          ORGANIZATION_ID,
          channelId,
          sharedSendBody(id, words, named, attachmentIds),
        );
        if (attachmentIds.length) chatFiles.sent();
      }
      await lines.refetch();
    } catch (failure) {
      noteSharedRefusal(failure);
      setText(text);
      setPicked(picked);
      // Said as every send says it (../unsent.ts), a shared refusal by its code.
      setError(
        failure instanceof ApiError
          ? sharedFailureSaid(failure.code, unsentSaid(failure))
          : unsentSaid(failure),
      );
    } finally {
      setSending(null);
      settle();
    }
  }

  const query = mentionQuery(text);
  const choices = useMemo<Pick[]>(() => {
    if (query === null) return [];
    const wanted = query.toLowerCase();
    const all: Pick[] = [
      ...[...bots, ...botsToAdd].map((bot) => ({
        kind: "bot" as const,
        id: bot.id,
        name: bot.name,
      })),
      ...[...people]
        .filter(([id]) => id !== me)
        .map(([id, name]) => ({ kind: "person" as const, id, name })),
    ];
    return all
      .filter((one) => one.name.toLowerCase().includes(wanted))
      .slice(0, 6);
  }, [query, bots, botsToAdd, people, me]);

  // Stop as pressed now, from a row drawn earlier: the rows aren't drawn again for it.
  const stopNow = useRef(stop);
  stopNow.current = stop;
  const onStop = useCallback(
    (line: ConversationMessage) => void stopNow.current(line),
    [],
  );
  const renderItem: ListRenderItem<ConversationMessage> = useCallback(
    ({ item }) => {
      if (item.role === "system") {
        const run = heads.get(item.id);
        return run ? <MembershipLine run={run} names={names} /> : null;
      }
      if (item.botId) {
        // In it now or taken out, named and drawn as the conversation says.
        const bot = everyBot.get(item.botId);
        return (
          <BotLine
            line={item}
            bot={bot}
            names={names}
            reply={live.replies.get(item.id)}
            stopping={stopping === item.id}
            onStop={onStop}
            here={channelId}
          />
        );
      }
      return <PersonLine line={item} names={names} />;
    },
    [heads, names, everyBot, live.replies, stopping, onStop, channelId],
  );

  const back = inPane
    ? undefined
    : () => (router.canGoBack() ? router.back() : router.replace("/"));
  if (gone)
    return (
      <Screen>
        {inPane ? null : (
          <Stack.Screen options={{ title: "", headerShown: false }} />
        )}
        <View className="flex-1" style={{ paddingTop: headerHeight }}>
          <AccessLost onBack={inPane ? undefined : () => router.replace("/")} />
        </View>
        <HidingHeader shown={hiding.shown} back={!inPane} />
      </Screen>
    );

  const title =
    conversation.name ||
    listSaid([
      ...[...people].filter(([id]) => id !== me).map(([, name]) => name),
      ...bots.map((bot) => bot.name),
    ]);
  const empty = lines.isSuccess && shown.length === 0;
  return (
    <NewDesign.Provider value={redesign}>
      <MentionableContext.Provider value={mentionable}>
        <Screen>
          <SideSafe
            edges={inPane ? [] : ["left", "right"]}
            mode="margin"
            className="flex-1"
          >
            {inPane ? null : (
              <Stack.Screen options={{ title, headerShown: false }} />
            )}
            <Animated.View
              style={aboveKeyboard}
              className="flex-1"
              onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
            >
              <View className="flex-1">
                <DrawnContext.Provider value={drawnSetting}>
                  <FlatList
                    className="flex-1"
                    inverted
                    data={shown}
                    keyExtractor={(line) => line.id}
                    renderItem={renderItem}
                    {...hiding.scroll}
                    keyboardDismissMode="interactive"
                    keyboardShouldPersistTaps="handled"
                    style={side ? { paddingHorizontal: side } : undefined}
                    contentContainerClassName="grow justify-end px-4 py-5"
                    // The lines' gap, and a line that draws nothing gives it back (../transcript-rows.ts).
                    contentContainerStyle={TRANSCRIPT_CONTENT}
                    CellRendererComponent={TranscriptCell}
                    // The bottom of an inverted list: "Thinking" while a send that owes a reply waits for its Bot.
                    ListHeaderComponent={
                      sending?.owes && !working ? (
                        <Text variant="caption" tone="muted">
                          Thinking
                        </Text>
                      ) : undefined
                    }
                    // The top: room for the header, and the older lines are read once the person scrolls near it.
                    ListFooterComponent={
                      <View>
                        <View style={{ height: headerHeight }} />
                        {older.error ? (
                          <Notice message="Couldn't load earlier messages." />
                        ) : null}
                      </View>
                    }
                    onEndReached={() => void loadOlder()}
                    onEndReachedThreshold={0.5}
                  />
                </DrawnContext.Provider>
                {empty ? (
                  <View
                    pointerEvents="none"
                    className="absolute inset-0 items-center justify-center gap-4 px-10"
                    style={{ paddingTop: headerHeight }}
                  >
                    <Faces
                      bots={bots}
                      people={[...people].map(([id, name]) => ({ id, name }))}
                      size={56}
                    />
                    <Text variant="title" className="text-center">
                      {title}
                    </Text>
                    <Text tone="muted" className="text-center">
                      {emptyLine(alone, bots[0]?.name)}
                    </Text>
                  </View>
                ) : null}
              </View>
              <KeyboardBar className="px-3 pt-1">
                <View
                  className="gap-2"
                  style={
                    side
                      ? {
                          width: "100%",
                          maxWidth: READING,
                          alignSelf: "center",
                        }
                      : undefined
                  }
                >
                  <Notice
                    message={
                      error ||
                      (attaching ? chatFiles.error : "") ||
                      (lines.error
                        ? pressSaid(
                            lines.error,
                            "Couldn't load this conversation. Try again in a moment.",
                          )
                        : "") ||
                      undefined
                    }
                  />
                  <Waits
                    waits={waits}
                    me={me}
                    names={names}
                    onDecide={(id, decision) => void decide(id, decision)}
                  />
                  {typing ? (
                    <Text
                      variant="caption"
                      tone="muted"
                      accessibilityLiveRegion="polite"
                      className="px-2"
                    >
                      {typing}
                    </Text>
                  ) : null}
                  {choices.length ? (
                    <MentionList
                      choices={choices}
                      bots={[...bots, ...botsToAdd]}
                      // The design's head over the list, in the new design: a group's, Mention someone.
                      {...(redesign ? { heading: mentionLabel("group") } : {})}
                      onPick={(one) => {
                        setText(withMention(text, one.name));
                        setPicked((now) =>
                          now.some((held) => held.id === one.id)
                            ? now
                            : [...now, one],
                        );
                      }}
                    />
                  ) : null}
                  {driving !== "free" && driverBot ? (
                    // While someone else drives, the bar stands in for the box; it never answers an approval.
                    <DriverBar
                      state={driving}
                      bot={{
                        id: driverBot.id,
                        name: driverBot.name,
                        avatarSeed: driverBot.seed,
                        finish: driverBot.finish ?? null,
                      }}
                      onTakeOver={() => void takeOver()}
                      onRefresh={readWhoDrives}
                    />
                  ) : (
                    <Composer
                      value={text}
                      onChangeText={(next) => {
                        setText(next);
                        if (next.trim()) sayTyping();
                      }}
                      onSend={() => void send()}
                      placeholder={
                        myQuestion
                          ? "Answer the question, or start with @ to ask someone else"
                          : alone && bots[0]
                            ? `Message ${bots[0].name}`
                            : "Message everyone, or @ a Bot"
                      }
                      onAttach={
                        attaching
                          ? (from) => void chatFiles.attach(from)
                          : undefined
                      }
                      files={attaching ? chatFiles.files : undefined}
                      onRemoveFile={attaching ? chatFiles.remove : undefined}
                      disabled={!conversation.active}
                      sending={Boolean(sending)}
                    />
                  )}
                </View>
              </KeyboardBar>
            </Animated.View>
            <HidingHeader
              shown={hiding.shown}
              back={Boolean(back)}
              /*
               * The new design: its bar ends in Subthread options, as the web app's shared conversation and every other
               * conversation's bar: People in this group, Rename, Pin, Archive, and Leave group or Delete
               * (../main-chat/conversation-menu.tsx). Its heading still opens its people.
               */
              {...(menu
                ? {
                    trailing: (
                      <ConversationMenu
                        addPeople={false}
                        conversation={conversation}
                      />
                    ),
                  }
                : {})}
            >
              <SharedHeading
                title={title}
                bots={bots}
                working={working}
                onPress={() =>
                  router.push({
                    pathname: "/conversation-people",
                    params: { channelId },
                  })
                }
              />
            </HidingHeader>
            {here.length ? (
              <View
                pointerEvents="none"
                // Beside the options where the bar ends in them (a 44pt glyph), else at the bar's end.
                className={menu ? "absolute right-[60px]" : "absolute right-4"}
                style={{ top: headerHeight - 36 }}
                accessible
                accessibilityLabel={`Here now: ${listSaid(here.map((one) => one.name))}`}
              >
                <View className="flex-row">
                  {here.slice(0, 3).map((one, index) => (
                    <View
                      key={one.personId}
                      className={index > 0 ? "-ml-2" : undefined}
                    >
                      <PersonMark name={one.name} size={24} />
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </SideSafe>
        </Screen>
      </MentionableContext.Provider>
    </NewDesign.Provider>
  );
}

const NO_LINES: ConversationMessage[] = [];
const NO_OLDER = {
  lines: [],
  former: [],
  cursor: undefined,
  reading: false,
  error: false,
};
const NO_WAITS: ConversationWait[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_FILES: ReturnType<typeof filesOn> = [];
const NO_ANSWERS: DrawnSetting["answers"] = new Map();

/** The Bots' orbs and the people's faces, overlapping, as the header and an empty conversation show who is in it. */
export function Faces({
  bots,
  people,
  size,
}: {
  bots: readonly Bot[];
  people: readonly { id: string; name: string }[];
  size: number;
}) {
  const overlap = { marginLeft: -size / 4 };
  return (
    <View className="flex-row">
      {bots.slice(0, 3).map((bot, index) => (
        <View key={bot.id} style={index > 0 ? overlap : undefined}>
          <BotMark bot={bot} id={bot.id} name={bot.name} size={size} />
        </View>
      ))}
      {people.slice(0, 3).map((person, index) => (
        <View
          key={person.id}
          style={bots.length || index > 0 ? overlap : undefined}
        >
          <PersonMark name={person.name} size={size} />
        </View>
      ))}
    </View>
  );
}

/** The header's title: who is in it, and the way to the people in it, as iMessage's group header is. */
export function SharedHeading({
  title,
  bots,
  working,
  onPress,
}: {
  title: string;
  bots: readonly Bot[];
  working: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint="Shows the people and Bots in this conversation"
      hitSlop={8}
      onPress={onPress}
      className="items-center active:opacity-60"
    >
      <View className="flex-row">
        {bots.slice(0, 4).map((bot, index) => (
          <View key={bot.id} className={index > 0 ? "-ml-2" : undefined}>
            <BotMark
              bot={bot}
              id={bot.id}
              name={bot.name}
              size={22}
              working={working && index === 0}
            />
          </View>
        ))}
      </View>
      <View className="-mt-1 flex-row items-center gap-0.5 rounded-full border border-border bg-surface px-2 py-0.5">
        <Text
          numberOfLines={1}
          className="max-w-52 font-medium text-[11px] leading-[14px]"
        >
          {title}
        </Text>
        <Icon icon={IconChevronRight} size={10} color="accent-muted" />
      </View>
    </Pressable>
  );
}

/** A membership line: small, muted and centred, as Slack and Teams draw who joined and left. */
export const MembershipLine = memo(function MembershipLine({
  run,
  names,
}: {
  run: readonly MembershipEvent[];
  names: Names;
}) {
  return (
    <Text
      variant="caption"
      tone="muted"
      className="self-center px-6 text-center"
      accessibilityRole="text"
    >
      {membershipSaid(run, names)}
    </Text>
  );
});

/** A person's line: the reader's on the right; anyone else's on the left, with their face and name. */
export const PersonLine = memo(function PersonLine({
  line,
  names,
}: {
  line: ConversationMessage;
  names: Names;
}) {
  // The files sent with it, for everyone in it (S6); none on a server from before.
  const files = useContext(NewDesign) ? filesOn(line) : NO_FILES;
  if (line.personId === names.me)
    return files.length ? (
      <View className="items-end" style={{ gap: 5 }}>
        <MessageFiles files={files} />
        <Message from="person" text={line.text} />
      </View>
    ) : (
      <Message from="person" text={line.text} />
    );
  // Named whether still in it or not; a deleted account's line has no sender (shared conversation-names).
  const name = senderSaid(line.personId, names);
  return (
    <View className="flex-row items-start gap-2">
      <PersonMark name={name} size={24} />
      <View
        className="min-w-0 flex-1"
        style={files.length ? { gap: 5 } : undefined}
      >
        <Message from="person" text={line.text} sender={name} />
        <MessageFiles files={files} />
      </View>
    </View>
  );
});

/**
 * A Bot's line: its orb and name, who asked it, and for that person only its Cancel or Stop. Running and followed, the
 * stream's words; stopped, its words and who stopped it.
 */
export const BotLine = memo(function BotLine({
  line,
  bot,
  names,
  reply,
  stopping,
  onStop,
  here,
}: {
  line: ConversationMessage;
  bot: Bot | undefined;
  names: Names;
  reply: RunReply | undefined;
  stopping: boolean;
  onStop: (line: ConversationMessage) => void;
  /** The conversation it is in. */
  here?: string;
}) {
  const name = bot?.name ?? BOT_NO_LONGER_HERE;
  const mine = line.askedBy === names.me;
  const askedBy = askedBySaid(line.askedBy, names);
  const running = line.status === "running";
  const words = running ? shownText(line.text, reply) : line.text;
  // The tools its turn used, drawn as a conversation of one draws each call (./line-draws.ts).
  const draws = useMemo(() => lineDraws(line, reply), [line, reply]);
  const { steps, components, cards } = draws;
  // Its steps say an action's own title, as its approval card does: drawn again once the names are learned.
  useToolNames();
  const outer = useContext(DrawnContext);
  const setting = useMemo<DrawnSetting>(
    () => ({ ...outer, arriving: draws.arriving, answers: draws.answers }),
    [outer, draws.arriving, draws.answers],
  );
  const control = botLineControl(line.status, mine);
  const note = botLineNote(line, {
    mine,
    askedBy,
    hasWords:
      Boolean(words) ||
      steps.length > 0 ||
      components.length > 0 ||
      cards.length > 0,
  });
  // What the Bot drew stays drawn whatever its line comes to: waiting on someone, failed or stopped.
  // Stacked under its words, a card's width each, as a conversation of one draws them.
  const drew =
    line.status === "queued" ||
    (cards.length === 0 && components.length === 0) ? null : (
      <DrawnContext.Provider value={setting}>
        <View className="gap-3 self-stretch pt-1.5">
          {cards.map((card) => (
            <StepCard
              key={card.id}
              text={card.text}
              stepId={card.id}
              here={here}
            />
          ))}
          <DrawnList
            components={components}
            botId={line.botId}
            asked={askedIn(line)}
          />
        </View>
      </DrawnContext.Provider>
    );
  const stepRows =
    line.status === "queued"
      ? null
      : steps.map((step) => (
          <MessageEvent
            key={step.id}
            icon={IconTool}
            text={readToolName(step.name, !step.done).label}
          />
        ));
  const stoppedBy =
    line.status === "stopped" && line.stoppedBy
      ? personSaid(line.stoppedBy, names)
      : null;
  return (
    <View className="gap-1.5 self-stretch">
      <View className="flex-row items-center gap-2">
        <BotMark
          bot={bot}
          id={line.botId ?? ""}
          name={name}
          size={20}
          working={running}
        />
        <Text
          variant="caption"
          tone="muted"
          numberOfLines={1}
          className="min-w-0 flex-1 font-medium"
        >
          {name} · asked by {askedBy}
        </Text>
        {control ? (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={stopping}
            onPress={() => onStop(line)}
          >
            {control}
          </Button>
        ) : null}
      </View>
      {note && line.status !== "running" ? (
        <>
          {stepRows}
          <Text
            variant="caption"
            tone={note.tone}
            accessibilityRole={note.tone === "danger" ? "alert" : undefined}
          >
            {note.text}
          </Text>
          {drew}
        </>
      ) : (
        <>
          {stepRows}
          {note ? (
            <Text variant="caption" tone="muted">
              {note.text}
            </Text>
          ) : null}
          {words ? (
            <Message from="bot" text={words} streaming={running} />
          ) : null}
          {drew}
          {stoppedBy ? (
            <Text variant="caption" tone="muted">
              Stopped by {stoppedBy}.
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
});

/**
 * What the Bots wait on, over the box. Only the person who asked answers: their approval card here, and their question
 * by what they send next. Everyone else reads one quiet line, with nothing to press.
 */
export function Waits({
  waits,
  me,
  names,
  onDecide,
}: {
  waits: readonly ConversationWait[];
  me: string | undefined;
  names: Names;
  onDecide: (approvalId: string, decision: "allow" | "deny") => void;
}) {
  const botName = (id: string) => names.bots.get(id) ?? UNNAMED_BOT;
  const personName = (id: string) => personSaid(id, names);
  // A card only where the server takes an answer from this reader (`sharedApprovalChoices`).
  const mine = waits.filter(
    (wait) =>
      wait.askedFor === me &&
      wait.kind === "approval" &&
      wait.approval &&
      sharedApprovalChoices(wait.approval.allowedDecisions).length > 0,
  );
  const myQuestions = waits.filter(
    (wait) => wait.askedFor === me && wait.kind === "question" && wait.question,
  );
  const others = waits.filter(
    (wait) =>
      wait.askedFor !== me &&
      (wait.kind === "approval" || wait.kind === "question"),
  );
  if (!mine.length && !others.length && !myQuestions.length) return null;
  return (
    <View className="gap-2">
      {mine.map((wait) => {
        const approval = wait.approval;
        if (!approval) return null;
        // Only what the server takes from this reader: Don't allow alone for a member who may only read.
        const choices = sharedApprovalChoices(approval.allowedDecisions);
        const allows = choices.includes("allow_once");
        // Headed as a chat's approval is, the Bot first ("Planner wants to run a command on its computer"), so
        // "its" is the Bot's; with what it would do under it, as the web card shows the command.
        return (
          <DecisionCard
            key={approval.id}
            title={approvalTitle(approval.action, botName(wait.botId))}
            caption={
              allows
                ? `${botName(wait.botId)} asks before it does this. A shared conversation offers no standing answer.`
                : `${botName(wait.botId)} asks before it does this. You can read this conversation but not post in it, so you can stop this but not allow it.`
            }
            options={choices.map((choice) =>
              choice === "allow_once"
                ? { value: "allow", label: "Allow once" }
                : { value: "deny", label: "Don't allow" },
            )}
            onSubmit={(value) =>
              onDecide(approval.id, value === "allow" ? "allow" : "deny")
            }
          >
            <View className="gap-2">
              <ApprovalPictures
                approvalId={approval.id}
                pictures={approval.action.pictures}
              />
              <ApprovalLines card={approvalCard(approval.action)} />
            </View>
          </DecisionCard>
        );
      })}
      {myQuestions.map((wait) => (
        <View
          key={wait.question?.id}
          className="gap-0.5 rounded-xl border border-border bg-surface px-4 py-3"
          accessibilityLabel={`${botName(wait.botId)} asks: ${plainMarkdown(wait.question?.question)}`}
        >
          <Text variant="caption" tone="muted" className="font-medium">
            {botName(wait.botId)} asks
          </Text>
          {/* The Bot's words, drawn as the chat draws its reply: a list stays a list. */}
          <BotMarkdown size="card" text={wait.question?.question ?? ""} />
        </View>
      ))}
      {others.map((wait) => (
        <Text
          key={wait.question?.id ?? wait.approval?.id ?? wait.messageId}
          variant="caption"
          tone="muted"
          accessibilityRole="text"
          className="px-2"
        >
          {waitingOnSaid(
            botName(wait.botId),
            personName(wait.askedFor),
            wait.kind === "approval" ? "approval" : "question",
          )}
        </Text>
      ))}
    </View>
  );
}

/**
 * The @ list over the box: the people and Bots in the conversation whose names match what is typed after @. In the new
 * design it is headed with the @'s own words (the design's `.pickHead`, shared/mention-words.ts), and the menu is
 * named by them.
 */
export function MentionList({
  choices,
  bots,
  heading,
  onPick,
}: {
  choices: readonly Pick[];
  bots: readonly Bot[];
  heading?: string;
  onPick: (one: Pick) => void;
}) {
  return (
    <View
      accessibilityRole="menu"
      {...(heading ? { accessibilityLabel: heading } : {})}
      className="overflow-hidden rounded-xl border border-border bg-surface"
    >
      {heading ? (
        // The design's head in a list `@` opens: 12px, muted, 540, 9px 10px in, 3px over the rows.
        <Text
          accessibilityRole="header"
          weight={540}
          tone="muted"
          className="mb-[3px] px-[10px] py-[9px] text-[12px]"
        >
          {heading}
        </Text>
      ) : null}
      {choices.map((one) => {
        const bot = bots.find((each) => each.id === one.id);
        return (
          <Pressable
            key={`${one.kind}-${one.id}`}
            accessibilityRole="menuitem"
            accessibilityLabel={`${one.name}, ${one.kind === "bot" ? "Bot" : "person"}`}
            onPress={() => onPick(one)}
            className="flex-row items-center gap-3 px-3 py-2.5 active:bg-fill"
          >
            {one.kind === "bot" ? (
              <BotMark bot={bot} id={one.id} name={one.name} size={24} />
            ) : (
              <PersonMark name={one.name} size={24} />
            )}
            <Text numberOfLines={1} className="min-w-0 flex-1">
              {one.name}
            </Text>
            <Text variant="caption" tone="muted">
              {one.kind === "bot" ? "Bot" : "Person"}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
