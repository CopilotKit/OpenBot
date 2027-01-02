import type { Attachment } from "@copilotkit/react-core/v2";
import {
  BOT_NO_LONGER_HERE,
  personSaid,
  senderSaid,
  UNNAMED_BOT,
} from "@openbot/shared/conversation-names";
import {
  type MembershipEvent,
  membershipRuns,
  membershipSaid,
} from "@openbot/shared/membership-words";
import { mentionableIds } from "@openbot/shared/mentionable";
import { SHARE_ANSWER_FOR_GOOD } from "@openbot/shared/private-answer-words";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { KnownBotsProvider } from "@/components/agents/known-bots";
import {
  ANSWER_PROMPT,
  QuestionNotice,
  questionUsesComposer,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import {
  ConversationApprovals,
  SkipApprovalsLine,
} from "@/components/approvals/skip-approvals";
import { ReadOnlyComposerLine } from "@/components/bot-admin/sharing/read-only";
import {
  forgetUnsent,
  keepUnsent,
  leaveUnsent,
  noteSentUnder,
  putBackUnsent,
  takeBackDelivered,
  watchForLateArrival,
} from "@/components/channels/composer/kept-first-message";
import { keepWhileAddingBots } from "@/components/channels/composer/saved-draft";
import { sendBoxAgain } from "@/components/channels/composer/send-on-open";
import { useHeldHint } from "@/components/channels/requests/held-hint";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { SharedWaits } from "@/components/channels/shared-waits";
import { StartElsewhereButton } from "@/components/channels/start-elsewhere-button";
import { IconLock } from "@/components/icons";
import {
  AnsweringLine,
  DrivingLine,
  otherDriver,
  turnDrivenByOther,
} from "@/components/shared-chat/answering-line";
import {
  SHARED_COMPOSER_COLUMN,
  SHARED_TRANSCRIPT_COLUMN,
} from "@/components/shared-chat/columns";
import { GroupStart } from "@/components/shared-chat/group-start";
import {
  type Mentionable,
  MentionText,
  OpensBots,
} from "@/components/shared-chat/mention-text";
import {
  PersonMessage,
  personMessageSpacing,
  SentMessage,
} from "@/components/shared-chat/person-message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  MessageContent,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { SCROLL_ROOT } from "@/hooks/use-scroll-parent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalQueueData,
  answerPersonQuestionMutationOptions,
  approvalQueueOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { refreshConversationFiles } from "@/lib/channels/conversation-files";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useOpenedUnread } from "@/lib/channels/mark-read";
import { GROUP_PROMPT, messagePrompt } from "@/lib/channels/message-box-words";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  type ChatPlace,
  findChatPlace,
  landOn,
  sayPlaceGone,
  useShowAddressedMessage,
  useShowInChat,
} from "@/lib/channels/show-in-chat";
import {
  answerLine,
  NOT_SENT,
  settleUnsent,
  type Unsent,
} from "@/lib/channels/unsent";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { ClientError } from "@/lib/client";
import {
  useAttachmentLimits,
  useRedesign,
  useSharedConversationAttachments,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import {
  addGroupBotMutationOptions,
  awaitingFirstReply,
  type GroupMessage,
  groupHasMessage,
  groupKeys,
  groupQueryOptions,
  holdsMessage,
  loadOlderGroupLinesMutationOptions,
  namedBots,
  namedPeople,
  readNewestLines,
  readOnlyMember,
  respondSharedQuestionMutationOptions,
  sendGroupMessageMutationOptions,
  sharedFailureSaid,
  sharedRefusalSaid,
  sharedWaitsQueryOptions,
  sharePrivateAnswerMutationOptions,
  stopTurnMutationOptions,
} from "@/lib/groups";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import type { RunReply } from "@/lib/live/run-reply";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useTakeOver } from "@/lib/main-chat/mutations";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import { organizationSignal } from "@/lib/organizations/current";
import { isReplyDraftKey } from "@/lib/requests/dock-memory";
import { waitingSaid } from "@/lib/requests/drawn-once";
import { HeldForRequestError } from "@/lib/requests/held-for";
import { requestKeys } from "@/lib/requests/queries";
import { sentFilesOf } from "@/lib/shared-conversations/sent-files";
import { labelledLines } from "@/lib/shared-conversations/speakers";
import { cn } from "@/lib/utils";
import { AccessLost } from "./access-lost";
import { ChannelAvatar } from "./avatar";
import { RestoringTranscript, TurnEndedNotice } from "./chat-transcript";
import { Composer, type ComposerDraft, toAgentOptions } from "./composer";
import { ConnectAppCard } from "./connect-app-card";
import { ComposerColumn, transcriptColumn } from "./conversation-columns";
import { PictureFileCard } from "./generated-image-card";
import {
  answered,
  DayLabel,
  OwnToolsRow,
  ReplyBubble,
  ReplyToolsRow,
  useDayLabels,
  useTapShowsTools,
} from "./message-tools";
import { firstUnreadLine, openOnRow, rowIn } from "./opening-place";
import { SentFileCard } from "./sent-file-card";
import { TeamBotConsentCard } from "./team-bot-consent";
import { TranscriptWindow, useTranscriptWindow } from "./transcript-window";
import { BotTurnSteps, type LineStep, stepFileUrls } from "./turn-steps";
import { useSharedTurnStreams } from "./use-shared-turn-streams";
import { typingLine, useSayTyping, useWhoIsTyping } from "./use-typing";

/** A conversation that is not shared follows no run. */
const NO_LINES: readonly GroupMessage[] = [];
const NO_LABELS: ReadonlySet<string> = new Set();

/** Why a shared conversation's box takes no files, on a server that doesn't take them in one. */
export const SHARED_NO_FILES =
  "Files can't be sent in a shared conversation here yet.";

/** The line after this one is the same person's next message, carrying no name of its own. */
function continuesRun(
  lines: readonly GroupMessage[],
  index: number,
  labelled: ReadonlySet<string>,
): boolean {
  const line = lines[index];
  const next = lines[index + 1];
  return (
    line !== undefined &&
    next !== undefined &&
    !next.event &&
    next.agentId === null &&
    next.ownerUserId === line.ownerUserId &&
    !labelled.has(next.id)
  );
}

/**
 * One conversation with several Bots, read from the server's shared transcript.
 *
 * Not the CopilotKit chat. Each Bot answers in a thread of its own on the server, so there is no one
 * agent for a browser run to bind to; the person posts a message, the server runs every addressed
 * Bot through the ordinary headless AG-UI path, and this draws what each of them said, attributed.
 * `@Name` in the composer addresses one Bot; otherwise every Bot answers, one after another.
 *
 * A Bot here can ask the person something (`ask_person`), as it can in a conversation of its own.
 * The question waits above the composer, and what the person sends while it does is their answer,
 * unless they address another Bot. The server puts the answer in the transcript and runs the Bot
 * that asked on it (`approvals/questions.ts`).
 */
/** How near the top, in pixels, the reader gets before the older page of lines is read. */
export const OLDER_LINES_MARGIN_PX = 800;

/** Where a line a group opens on sits under the top of the view: the lines' own top padding (`py-6`). */
const LINE_INSET_PX = 24;

/** A group or a shared conversation, where a Bot's chip opens that Bot (`OpensBots`). */
export function GroupChat(props: Parameters<typeof GroupChatHere>[0]) {
  return (
    <OpensBots>
      <GroupChatHere {...props} />
    </OpensBots>
  );
}

function GroupChatHere({
  channelId,
  threadId,
  shared = false,
  contextLine,
}: {
  channelId: string;
  /** The person's own thread in it, which their approvals name. Undefined while it is read. */
  threadId?: string;
  /** A shared conversation offered to this person: its Bots work for it, its turns stream live. */
  shared?: boolean;
  /**
   * In the new design, the line at the top of a shared conversation's or a group's transcript saying
   * who is in it ("3 people · 2 Bots"), drawn by the people part. Nothing is drawn without it.
   */
  contextLine?: ReactNode;
}) {
  const queryClient = useQueryClient();
  // The lines followed live: the transcript is not read every second and a half for their words.
  const streamed = useRef<ReadonlySet<string>>(new Set());
  const group = useQuery(
    groupQueryOptions(channelId, { shared, streamed: () => streamed.current }),
  );
  const stop = useMutation(stopTurnMutationOptions(queryClient, channelId));
  const decide = useMutation(
    sharePrivateAnswerMutationOptions(queryClient, channelId),
  );
  const me = useQuery(currentUserQueryOptions()).data;
  const visit = organizationSignal();
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, channelId, visit),
  );
  const addBot = useMutation(
    addGroupBotMutationOptions(queryClient, channelId, visit),
  );
  /*
   * A MESSAGE THAT WASN'T SENT IS SAID AS A CONVERSATION WITH ONE BOT SAYS IT (lib/channels/unsent.ts):
   * the app's notice under the conversation, the words back in the box, and Try again sending them
   * once, under the id the message first went under. SEEN IN REAL USE: here it was red
   * text over the box ("Couldn't reach OpenBot..."), with no notice and no Try again.
   *
   * Settled by the message's id first: the request went, so the server may have taken it and its
   * answer been lost. The conversation holds it: it was sent, nothing is said and the box empties.
   */
  const [unsent, setUnsent] = useState<
    | (Unsent & {
        id: string;
        /** Its words and the Bots it was for: a refusal's way on carries them. */
        text: string;
        botIds: readonly string[];
      })
    | null
  >(null);
  // The id Try again sends under: the one the message first went under.
  const sendAgainAs = useRef<string | null>(null);
  const nextId = () => {
    const again = sendAgainAs.current;
    sendAgainAs.current = null;
    return again ?? newId();
  };
  /*
   * A MESSAGE TYPED IN THE BOX IS KEPT IN THIS BROWSER UNTIL THE SERVER HAS IT, as every other box's
   * is (kept-first-message.ts, the one store): the box empties at Send, and a page closed, reloaded or
   * killed before the server answered lost the words, while a conversation with one Bot kept them. Kept
   * per person and conversation, under the message's id, from the press; let go once the server has
   * it; a failed send's words go back in the box, which settles the copy (`keptFor`); and the next page
   * to open the conversation puts back one the server never had (below).
   */
  const sendMessage = async (
    input: Parameters<typeof send.mutateAsync>[0],
    /** What must happen first, such as adding a picked Bot; its failure is the send's. */
    first?: () => Promise<void>,
    /** A message typed in this conversation's own box, with its files: kept until the server has it. */
    typed?: { attachments: readonly Attachment[] },
  ): Promise<void> => {
    setUnsent(null);
    if (typed) keepUnsent(channelId, input.text, typed.attachments, input.id);
    // Left for the next opening to settle: nothing on this page holds the words now.
    const leave = () => {
      if (typed) leaveUnsent(channelId, input.id);
    };
    try {
      if (first) {
        const draft = keepWhileAddingBots(channelId);
        try {
          await first();
        } finally {
          draft.release();
        }
      }
      if (visit.aborted) {
        leave();
        return;
      }
      await send.mutateAsync(input);
      // The server has it.
      if (typed) forgetUnsent(channelId, input.id);
    } catch (error) {
      if (visit.aborted) {
        leave();
        return;
      }
      // What puts the words back (the box) settles the kept copy by this id (`sentUnderOf`).
      if (typed) noteSentUnder(error, input.id);
      // Held for a request, not failed: nothing to settle or say (lib/requests/held-for.ts).
      if (error instanceof HeldForRequestError) throw error;
      const said = await settleUnsent(
        error,
        () => holdsMessage(channelId, input.id, visit),
        // A shared conversation's own refusals keep its own words.
        sharedRefusalSaid,
      );
      if (visit.aborted) {
        leave();
        return;
      }
      // The conversation has it: sent, and the box lets its words go.
      if (said === null) {
        if (typed) forgetUnsent(channelId, input.id);
        return;
      }
      setUnsent({
        ...said,
        id: input.id,
        text: input.text,
        botIds: input.agentIds?.length
          ? input.agentIds
          : input.agentId
            ? [input.agentId]
            : (group.data?.bots ?? []).map((bot) => bot.id),
      });
      // Thrown on to the box, which puts the words back.
      throw error;
    }
  };
  const sendUnsentAgain = () => {
    if (!unsent) return;
    sendAgainAs.current = unsent.id;
    // Nothing in the box to send: nothing changes.
    if (!sendBoxAgain(channelId)) {
      sendAgainAs.current = null;
      return;
    }
    setUnsent(null);
  };
  /*
   * A MESSAGE AN EARLIER PAGE KEPT AND NEVER SAW THE SERVER TAKE (`keepUnsent`), settled once the
   * conversation's lines are read, as a conversation with one Bot settles it (channel-chat.tsx): by
   * its id, never its words. In the lines, it is let go with nothing said. Otherwise its words go back
   * in the box, ahead of anything typed since, said as not sent, and Try again sends it once under the
   * id it first went under. What an earlier page's failed send put in the box comes out again if the
   * server had that message after all (`takeBackDelivered`). Once per opening; the box is drawn again
   * on what changed in it (`boxOpenings`).
   */
  const [boxOpenings, setBoxOpenings] = useState(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const linesRead = useRef(group.data);
  linesRead.current = group.data;
  const unsentId = useRef<string | null>(null);
  unsentId.current = unsent?.id ?? null;
  const settled = useRef(false);
  const loaded = group.data !== undefined;
  useEffect(() => {
    const lines = linesRead.current;
    if (!loaded || !lines || settled.current) return;
    settled.current = true;
    const still = () => here.current && !visit.aborted;
    const inThread = new Set(lines.messages.map(({ id }) => id));
    const readAgain = () => readNewestLines(channelId);
    // The lines read are not the whole conversation: the server is asked for the one message.
    const askServer =
      (lines.olderCursor ?? null) !== null
        ? (id: string) => groupHasMessage(channelId, id)
        : undefined;
    const reopen = () => setBoxOpenings((count) => count + 1);
    void takeBackDelivered(
      channelId,
      inThread,
      still,
      readAgain,
      askServer,
    ).then((changed) => {
      if (changed && still()) reopen();
    });
    void putBackUnsent(channelId, inThread, still, readAgain, askServer).then(
      (found) => {
        if (found === null || !still()) return;
        if (found.said === "put back") reopen();
        const { id, putBack } = found;
        if (id === null) return;
        setUnsent({
          ending: { message: NOT_SENT },
          sendsAgain: true,
          id,
          text: putBack?.words ?? "",
          botIds: (linesRead.current?.bots ?? []).map((bot) => bot.id),
        });
        if (!putBack) return;
        // A request that left just before its page went can land after that read: looked for again.
        void watchForLateArrival(
          channelId,
          putBack,
          readAgain,
          () => still() && unsentId.current === id,
        ).then((arrived) => {
          if (!arrived || !still()) return;
          setUnsent((shown) => (shown?.id === id ? null : shown));
          if (arrived.tookOut) reopen();
          void queryClient.invalidateQueries({
            queryKey: groupKeys.detail(channelId),
          });
        });
      },
    );
  }, [loaded, channelId, queryClient, visit]);
  /*
   * THE NEW DESIGN, for a shared conversation only: its people's messages headed with their faces,
   * the reader's own on the right, the design's columns, Mention someone, and which Bot is
   * answering whom. A plain group keeps its simpler headers.
   */
  const redesign = useRedesign();
  const newLook = redesign && shared;
  /*
   * A PERSON'S FILES GO WITH THEIR MESSAGE only where the server says it takes them; elsewhere the
   * box says why it takes none, rather than offering what the send would drop.
   */
  const takesFiles = useSharedConversationAttachments() && newLook;
  const attachmentLimits = useAttachmentLimits();
  const agents = useQuery(agentListQueryOptions()).data;
  const listed = agents;
  // Which of the person's Bots `@` may offer: never the coordinator (the one rule).
  const listedBot = useListedBot();
  /*
   * EVERY BOT IN IT IN ITS OWN COLOURS, FOR EVERYONE. The members list says what each Bot's orb is
   * drawn from, the same for everyone in it; the person's own record wins where they have one. A Bot
   * somebody else brought in, which the reader can't use elsewhere, was a blank orb before.
   */
  const inIt = group.data?.bots;
  const bots = useMemo(
    () =>
      (inIt ?? []).map((bot) => {
        const own = listed?.find((one) => one.id === bot.id);
        return own
          ? { ...bot, avatarSeed: own.avatarSeed, finish: own.finish }
          : bot;
      }),
    [inIt, listed],
  );
  // Those taken out first, so a Bot in it now wins.
  const takenOut = group.data?.former?.bots;
  const knownBots = useMemo(
    () => [...(takenOut ?? []), ...bots],
    [takenOut, bots],
  );
  const looks = new Map(knownBots.map((bot) => [bot.id, bot]));
  // No record of the Bot anywhere: the neutral orb, never a colour from its id.
  const seedOf = (botId: string) => looks.get(botId)?.avatarSeed ?? null;
  // The finish the Bot saved; null where it saved none, drawn in the finish named like its seed.
  const finishOf = (botId: string) => looks.get(botId)?.finish ?? null;
  // The lead Bot colours the conversation. Scope each Bot's drawings to their own finish,
  // including a Bot that has since left. A missing profile never gets a colour from its id.
  const finishFor = (id: string | null) => {
    const seed = id ? seedOf(id) : null;
    return redesign && id && seed !== null
      ? finishAttributes(seed, finishOf(id))
      : undefined;
  };
  const conversationFinish = finishFor(bots[0]?.id ?? null);
  /*
   * READ ONLY, from its Bot's sharing (Bot Admin): this person reads along live but may not post,
   * reply, add anyone or answer a Bot, so a plain line takes the box's place.
   */
  const botAdmin = useBotAdmin();
  const readOnly =
    botAdmin &&
    shared &&
    readOnlyMember(
      group.data?.people.find((person) => person.userId === me?.id),
    );
  /*
   * WHO THE LINES NAME, IN IT OR NOT. The people and Bots in it now, as its members list names them,
   * and those who left it or were taken out, as the pages name them (`formerMembers`): what they
   * said, asked and did keeps their name, as Slack and Teams keep it, never "Someone who left".
   */
  const names = namedBots(group.data, bots);
  const people = namedPeople(group.data);
  /*
   * In a shared conversation `@` lists its Bots and its people together, as Slack's and Teams' do:
   * naming a Bot asks it, naming a person tells them (the server notifies them).
   */
  const otherPeople = (group.data?.people ?? [])
    .filter((person) => person.userId !== me?.id)
    .map((person) => ({
      id: person.userId,
      name: person.name || person.email,
      description: person.name ? person.email : undefined,
      avatarSeed: null,
      person: { email: person.email },
    }));
  /*
   * Whom a sent message can mention, to draw each mention as the design's chip: the Bots with their
   * orbs, the people (the reader too) with their faces.
   */
  const chipsFor: readonly Mentionable[] = [
    ...bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      bot: { seed: seedOf(bot.id), finish: finishOf(bot.id) },
    })),
    ...(group.data?.people ?? []).map((person) => ({
      id: person.userId,
      name: person.name || person.email,
    })),
  ];
  /*
   * Whom `@` offers (the one rule, shared/mentionable.ts): in the new design the Bots in it,
   * then every other Bot the person can use, which a send adds to it first. Today's design: those in it.
   */
  const inItIds = bots.map((bot) => bot.id);
  const others = redesign
    ? toAgentOptions(
        agents,
        mentionableIds({
          usable: agents,
          inIt: inItIds,
          shows: listedBot.shows,
          anyBot: true,
        }).filter((id) => !inItIds.includes(id)),
      )
    : [];
  const botOptions = [...toAgentOptions(bots), ...others];
  // The new design's mention list names the people first, then the Bots.
  const mentionable = shared
    ? newLook
      ? [...otherPeople, ...botOptions]
      : [...botOptions, ...otherPeople]
    : botOptions;
  /*
   * THE MESSAGE BEING SENT IS DRAWN AT ONCE, with "Thinking" under it: the send writes it into the
   * transcript as it starts (`sendGroupMessageMutationOptions`). And from the send's own words while
   * it goes, too, so a read of the transcript that lands before the server has taken it (the page
   * reads it every second and a half while a turn is owed) can't take the line away again. Under the
   * id the server stores it under, so the line read back takes its place without a move. A send that
   * fails is not drawn: its words go back in the box, with why above it.
   */
  const sending = send.isPending ? send.variables : undefined;
  const read = group.data?.messages ?? [];
  const messages: GroupMessage[] =
    sending && !read.some((message) => message.id === sending.id)
      ? [
          ...read,
          {
            id: sending.id,
            channelId,
            ownerUserId: me?.id ?? "",
            agentId: null,
            text: sending.text,
            status: "completed",
            createdAt: new Date().toISOString(),
            ...(sending.files?.length ? { files: sending.files } : {}),
          },
        ]
      : read;
  // A shared conversation follows each running Bot line live, from its run on the gateway.
  /*
   * A conversation the server no longer finds for this person (they were taken out of a shared one,
   * or it went away) is not kept on screen from what was read before: it is gone for them.
   */
  const gone = group.error instanceof ClientError && group.error.status === 404;
  /*
   * GONE, EVERY LIVE RUN IS LEFT AT ONCE. A run's stream is checked when it is joined and not after,
   * so a person taken out mid-reply went on reading it; the page leaving it is what cuts it.
   */
  const live = useSharedTurnStreams(
    channelId,
    shared && !gone ? read : NO_LINES,
  );
  streamed.current = live.streamed;
  /*
   * TAKEN OUT WHILE A REPLY STREAMS: the server closes the reply's socket (4404) or refuses a new
   * join (404), and the streams say so (`live.gone`) before the transcript's next read does.
   */
  const lostAccess = gone || live.gone === true;
  // Who else is typing, and saying so as the person types: a shared conversation only.
  const sayTyping = useSayTyping(channelId);
  const typing = typingLine(useWhoIsTyping(channelId, me?.id));
  /*
   * In a shared conversation a Bot answers only when named, so a send naming none owes no reply;
   * except while the person is alone in it with one Bot, which the server answers as it would in a
   * conversation with that Bot alone.
   */
  const aloneWithOneBot =
    shared &&
    bots.length === 1 &&
    (group.data?.people ?? []).every((person) => person.userId === me?.id);
  const sendOwesReply =
    sending !== undefined &&
    (!shared ||
      aloneWithOneBot ||
      (sending.agentIds !== undefined && sending.agentIds.length > 0));
  // Membership lines, back-to-back ones by the same person merged into one, as Slack merges joins.
  const membership = membershipRuns(messages);
  /*
   * THE MESSAGE TOOLS AND DAY LABELS EVERY TRANSCRIPT DRAWS, in the new design (message-tools.tsx):
   * the day over the first line written on it, counted over the lines drawn; Copy and Quote reply
   * under a Bot's finished answer; Copy your message beside the reader's own. Quote reply only while
   * the reader has a box to write in, so never for a read-only member or a locked box.
   */
  const dayLabels = useDayLabels(
    messages.filter(
      (message) => !message.event || (shared && membership.has(message.id)),
    ),
    redesign,
    group.data !== undefined,
  );
  // Only the conversation's very first line is the one the label opens it with.
  const firstLine =
    (group.data?.olderCursor ?? null) === null ? messages[0]?.id : undefined;
  const dayLabel = (id: string) => {
    const label = dayLabels.get(id);
    return label ? <DayLabel first={id === firstLine} label={label} /> : null;
  };
  const replyTools = (message: GroupMessage) =>
    redesign && message.agentId && answered(message) ? (
      <ReplyToolsRow
        copy={message.text}
        messageId={message.id}
        // A line of a group is no thread's message: nothing to count a copy or report against.
        threadId={undefined}
      />
    ) : undefined;
  /** Who sent a person's line, as the reader sees them named. */
  // A deleted account's line stays with no sender; anyone else is named whether still in it or not
  // (shared/conversation-names.ts, which OpenBot Mobile reads too).
  const personName = (ownerUserId: string) =>
    senderSaid(ownerUserId, { me: me?.id, people });
  // In the new design, the people's lines headed with their name: the first of each run of theirs.
  const speakerLabels = newLook ? labelledLines(messages, me?.id) : NO_LABELS;
  // The turn someone else is driving now, if any: said above the box in the new design.
  const drivenTurn = newLook ? turnDrivenByOther(read, me?.id) : undefined;
  /*
   * WHO DRIVES IT, in the new design: the member the server names (`driverPersonId`), its owner until
   * somebody takes it over, and nobody before anything is said in it. Another person driving is said
   * above the box, with Take over for anyone who can post. Taken over from another tab or by another
   * person, or named by its first message, the live event moves it at once.
   */
  const conversation = useQuery({
    ...channelQueryOptions(channelId),
    enabled: newLook,
  }).data;
  const driverId = newLook
    ? otherDriver(conversation?.driverPersonId, me?.id)
    : undefined;
  const takeOver = useTakeOver(channelId);
  // Someone besides the reader is in it: the box is a message to the group.
  const othersHere = otherPeople.length > 0;
  const working = read.some(
    (message) => message.status === "running" || message.status === "queued",
  );
  // A Bot waiting for an answer has asked for something: read what it waits for until it shows.
  const waitsLive =
    working || messages.some((message) => message.status === "waiting");

  const inbox = useQuery(approvalQueueOptions());
  /*
   * In a shared conversation what its Bots wait on comes from its own list, and only the waits for
   * this person (the one who asked) can be answered: their question waits in the drawer above the
   * box as in a conversation with one Bot, and their approval on its card.
   */
  const sharedWaits =
    useQuery({
      ...sharedWaitsQueryOptions(channelId, waitsLive),
      enabled: shared,
    }).data ?? [];
  const myQuestionWait = shared
    ? sharedWaits.find(
        (wait) =>
          wait.askedFor === me?.id &&
          wait.kind === "question" &&
          wait.question !== undefined,
      )
    : undefined;
  // What the Bots wait on someone else for: said, with nothing to press, to everyone but them.
  const othersWaits = sharedWaits.filter(
    (wait) =>
      wait.askedFor !== me?.id &&
      (wait.kind === "approval" || wait.kind === "question"),
  );
  // Today's way, where the dock isn't in charge (below): the question waits above the box.
  const askedAboveBox = shared
    ? myQuestionWait?.question
    : groupQuestion(inbox.data, channelId);
  // The Bot whose conversation it is: for a hand-off, the one that handed the work on.
  const askerId = shared
    ? myQuestionWait?.botId
    : (askedAboveBox?.conversationBotId ?? askedAboveBox?.botId);
  const asker = listed?.find((bot) => bot.id === askerId);
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const answerShared = useMutation(
    respondSharedQuestionMutationOptions(queryClient, channelId),
  );
  const answerTo = async (text: string, asked: WaitingQuestion) => {
    if (stopIfReadOnly()) return;
    if (shared)
      await answerShared.mutateAsync({ questionId: asked.id, response: text });
    else await answer.mutateAsync({ id: asked.id, response: text });
    // The answer is in the transcript now, and the Bot's turn on it is queued.
    await queryClient.invalidateQueries({
      queryKey: groupKeys.detail(channelId),
    });
  };
  /*
   * THE NEW DESIGN'S DECISION DOCK, as a conversation with one Bot has it (`useRequestDock`): what the
   * group's Bots wait on THIS person for, every Bot's, answered there by its id and nowhere else. A
   * message sent here is then always a message: "yes" typed in the box never answers a question or
   * allows an action. In a shared conversation the server lists a wait to its asker alone, so
   * everyone else reads only whom a Bot waits on (the answering line, below).
   */
  // Every held message reaches the dock through here, and the box says why (`useHeldHint`).
  const requestDock = useHeldHint(
    useRequestDock({
      conversationId: channelId,
      botId: null,
      botName: bots[0]?.name ?? "A Bot",
      nameOf: (botId) => names.get(botId),
      seedOf: (botId) => seedOf(botId) ?? undefined,
      savedFinishOf: finishOf,
      active: !readOnly && !lostAccess,
      // A reply to an approval is a message to the conversation, which decides nothing.
      onReplyMessage: async (_request, text) => {
        await sendMessage(
          sendInputOf(shared, nextId(), { text, agentId: null }),
        );
      },
    }),
    channelId,
  );
  const dockOn = requestDock.on;
  const dockReply = requestDock.reply;
  // With the dock in charge nothing waits above the box, and nothing typed there answers.
  const question = dockOn ? undefined : askedAboveBox;
  // Answered in the dock: the answer is in the transcript now, and the Bot's turn on it is queued.
  const waitingCount = requestDock.requests.length;
  const waitedBefore = useRef(waitingCount);
  useEffect(() => {
    if (waitingCount < waitedBefore.current) {
      void queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
    }
    waitedBefore.current = waitingCount;
  }, [waitingCount, queryClient, channelId]);
  /*
   * The inbox is read again on the server's word that it changed, and a Bot that asks ends its turn
   * on the question. Read again the moment the Bots stop too, so the question is above the composer
   * when the reply that asks it is, whichever arrives first.
   */
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) {
      void queryClient.invalidateQueries({
        queryKey: approvalQueueOptions().queryKey,
      });
      // And what waits in the dock, on the same word: a Bot that asks ends its turn on it.
      void queryClient.invalidateQueries({ queryKey: requestKeys.all });
      // What the Bots made, sent, said and read, for the group's Files and links.
      refreshConversationFiles(queryClient, channelId);
    }
    wasWorking.current = working;
  }, [working, queryClient, channelId]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // The new design, on a touch screen: a tap on a line shows its tools, as in every transcript.
  useTapShowsTools(viewportRef, redesign);
  const atBottom = useRef(true);
  // Once per mount, which is once per channel: the route keys `GroupChat` on its channel id.
  const landed = useRef(false);
  const newest = messages.at(-1);
  const newestIsMine = newest !== undefined && newest.ownerUserId === me?.id;
  const lastKey = `${messages.length}:${newest?.status ?? ""}`;
  /*
   * AND A READER AT THE END STAYS AT THE END WHILE THE LINES GROW. Landed once and then moved only for
   * a new line, the view kept its place from the top while whatever came in late grew the lines above
   * the end (the stylesheet or a font, a name read in after the lines, a card drawn): the end went
   * out of view, and the newest line sat under the box, one row short in the shared conversations
   * end-to-end run. So, as chat lists that stick to the bottom do (`use-stick-to-bottom`, and the
   * message scroller a conversation with one Bot follows in), the lines are watched for a change of
   * height, and a reader still at the end is put back there before the frame is painted. A reader who
   * has scrolled back, or a group opened on its first unread line, is left where they are.
   */
  const stayAtEnd = useRef<(() => void) | null>(null);
  const linesRef = useCallback((lines: HTMLDivElement | null) => {
    stayAtEnd.current?.();
    stayAtEnd.current = null;
    if (lines === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const view = viewportRef.current;
      if (view === null || !landed.current || !atBottom.current) return;
      view.scrollTop = view.scrollHeight;
    });
    observer.observe(lines);
    stayAtEnd.current = () => observer.disconnect();
  }, []);
  /*
   * OLDER LINES AS THE PERSON SCROLLS BACK. A group opens with its newest page (`GROUP_PAGE`); near
   * the top, the page before is read and put in above. Also when the first page doesn't fill the
   * view, so a short screen never shows a top with nothing to scroll to.
   *
   * THE READER STAYS ON THE LINE THEY WERE READING. In a windowed list TanStack holds this line
   * as it measures the new page. Otherwise the message scroller holds it, as a conversation
   * with one Bot is: it notes the first line in view on every scroll, sees lines go in above it as
   * they go into the page (a mutation observer on the lines), and puts that line back where it was
   * before anything is painted. This was our own hold, taken when the read began and let go a frame
   * after the read settled. The lines are drawn on a timer of the query cache's, so on a busy page
   * the frame came first, the hold was gone when the lines went in, and the reader was pushed down
   * by the whole page (CI run 48646095832, WebKit at a phone's width).
   */
  const olderLines = useMutation(
    loadOlderGroupLinesMutationOptions(queryClient, channelId),
  );
  const readOlder = () => {
    // Two scrolls can reach the margin before React draws isPending. The cache
    // knows about the first read immediately, including one from Show in chat.
    if (!queryClient.isMutating({ mutationKey: groupKeys.older(channelId) }))
      olderLines.mutate();
  };
  const olderCursor = group.data?.olderCursor ?? null;
  const readOlderNearTop = () => {
    const element = viewportRef.current;
    if (
      element === null ||
      olderCursor === null ||
      olderLines.isPending ||
      olderLines.isError ||
      element.scrollTop >= OLDER_LINES_MARGIN_PX
    )
      return;
    readOlder();
  };
  const readOlderRef = useRef(readOlderNearTop);
  readOlderRef.current = readOlderNearTop;
  const oldestId = messages[0]?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each page lands, which is a change of `oldestId`.
  useEffect(() => {
    /*
     * After each page lands (or the first), only a view the lines don't fill yet reads the next one
     * by itself; otherwise it is the reader scrolling back that asks. Asked on every landing, a group
     * opening while its replies were still being laid out read three pages it never showed.
     */
    const element = viewportRef.current;
    if (
      !olderLines.isPending &&
      element !== null &&
      element.scrollHeight <= element.clientHeight + OLDER_LINES_MARGIN_PX
    )
      readOlderRef.current();
  }, [oldestId, olderLines.isPending]);
  /*
   * OPENED ON THE FIRST LINE A BOT SAID SINCE THE PERSON LAST READ IT, when landing at the bottom
   * would cut that line's start off (`opening-place.ts`), as Slack and Teams open on the first unread
   * message. A group keeps a time on each line, so this is the first unread line itself. Held there
   * until the person moves, and not followed down while they read on.
   */
  const { windowProps, preserveScrollOnPrepend } = useTranscriptWindow(
    redesign,
    messages.length,
  );
  const openedUnread = useOpenedUnread(channelId);
  const firstRead = !landed.current && redesign ? openedUnread() : null;
  const unreadTarget = firstRead?.unseen
    ? firstUnreadLine(messages, firstRead.readAt)
    : null;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const releaseRef = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseRef.current?.(), []);
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null || lastKey === "0:") return;
    const opening = !landed.current;
    if (
      shouldFollowGroup({
        landed: landed.current,
        atBottom: atBottom.current,
        newestIsMine,
      })
    ) {
      element.scrollTop = element.scrollHeight;
      landed.current = true;
      atBottom.current = true;
    }
    if (!opening) return;
    const { unseen, readAt } = openedUnread();
    const first = unseen ? firstUnreadLine(messagesRef.current, readAt) : null;
    if (first === null) return;
    releaseRef.current = openOnRow(first, element, () => {
      const row = rowIn(element, first);
      if (row === null) return false;
      element.scrollTop +=
        row.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        LINE_INSET_PX;
      atBottom.current = false;
      return true;
    });
  }, [lastKey, newestIsMine, openedUnread]);

  /*
   * SHOW IN CHAT, from the group's Files and links (`lib/channels/show-in-chat.ts`): the line looked
   * for among those read, and older pages read until it is found or there are none, then put in the
   * middle of the view and ringed for a moment.
   */
  const [showing, setShowing] = useState<ChatPlace | null>(null);
  useShowInChat(channelId, setShowing);
  // An address that names a line (`#message-<id>`, `conversationAt`) lands on it by the same path.
  useShowAddressedMessage(channelId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked for again as each older page lands.
  useLayoutEffect(() => {
    const place = showing;
    const element = viewportRef.current;
    if (place === null || element === null || group.data === undefined) return;
    const found = findChatPlace(element, place);
    if (found) {
      setShowing(null);
      // Landed here, not on the first unread line the group opened on.
      releaseRef.current?.();
      releaseRef.current = null;
      landed.current = true;
      landOn(element, found);
      atBottom.current = false;
      return;
    }
    // An older page that failed says so with its Try again; the line is looked for after it.
    if (olderLines.isError) return;
    if (olderCursor !== null) {
      if (!olderLines.isPending) readOlder();
      return;
    }
    // Not in this conversation any more: said, and the view stays where it is.
    setShowing(null);
    sayPlaceGone();
  }, [
    showing,
    oldestId,
    olderLines.isPending,
    olderLines.isError,
    group.data === undefined,
  ]);

  if (group.isPending)
    return (
      <div className={cn("py-6", transcriptColumn)}>
        <RestoringTranscript />
      </div>
    );
  // Only when nothing ever loaded: a refetch that fails keeps the conversation on screen, unless gone.
  // A shared conversation the person no longer has says so, with the way back (access-lost.tsx).
  if (shared && lostAccess) return <AccessLost />;
  if (group.data === undefined || gone)
    return (
      <div
        className={cn("flex flex-col items-start gap-3 py-8", transcriptColumn)}
        role="alert"
      >
        <p className="text-sm text-destructive">
          {gone
            ? // Trying again does not bring back a conversation that is not there.
              conversationLoadFailure(group.error)
            : loadFailure(
                group.error,
                "Couldn't load this conversation. Try again.",
              )}
        </p>
        {gone ? null : (
          <Button
            disabled={group.isFetching}
            onClick={() => void group.refetch()}
            size="sm"
            variant="outline"
          >
            {group.isFetching ? "Retrying…" : "Retry"}
          </Button>
        )}
      </div>
    );

  const inlineQuestion = question && questionUsesComposer(question);
  const acceptsAnswer = (draft: ComposerDraft) =>
    answersQuestion(shared, { asker: askerId }, draft);
  const questionNotice =
    question && !readOnly ? (
      <QuestionNotice
        key={question.id}
        avatarSeed={asker?.avatarSeed ?? null}
        botName={(askerId && names.get(askerId)) || asker?.name || UNNAMED_BOT}
        finish={asker?.finish}
        onAnswered={(text) => answerTo(text, question)}
        question={question}
      />
    ) : undefined;

  return (
    // Every Bot it names drawn in its own colours, one somebody else brought in too (known-bots.tsx).
    <KnownBotsProvider bots={knownBots}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        // In the new design the lines run on under the message box's glass, as a conversation with one
        // Bot's do (`useUnderlap`, message-box.css): it finds the conversation and its lines by these.
        data-slot={redesign ? "conversation" : undefined}
        {...conversationFinish}
      >
        {/*
         * The message scroller a conversation with one Bot is drawn in (`MessageScroller`): its
         * scrollbar, and its hold on the reader's place as older lines go in above. It follows nothing
         * by itself and lands nowhere of its own; where the view goes is this page's, as above.
         */}
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-slot={redesign ? "conversation-transcript" : undefined}
        >
          <MessageScrollerProvider autoScroll={false}>
            <MessageScroller className="flex-1">
              <MessageScrollerViewport
                preserveScrollOnPrepend={preserveScrollOnPrepend}
                {...SCROLL_ROOT}
                // The view's own size and scrolling, named here as well as in the scroller: the group
                // reads older lines when its lines don't fill this view, so it must be one from the
                // first frame (the tests style a group from the classes its own files name).
                className="min-h-0 flex-1 overflow-y-auto"
                onScroll={(event) => {
                  atBottom.current = isNearBottom(event.currentTarget);
                  readOlderNearTop();
                }}
                ref={viewportRef}
              >
                {/*
                 * Over the lines, not among them: the scroller reads "the first line moved" as lines put
                 * in above, and a row of its own first would hide that.
                 */}
                {olderCursor !== null ? (
                  <OlderLinesRow
                    onTryAgain={() => {
                      olderLines.reset();
                      readOlder();
                    }}
                    state={
                      olderLines.isError
                        ? "failed"
                        : olderLines.isPending
                          ? "reading"
                          : "more"
                    }
                  />
                ) : null}
                {/*
                 * The transcript's column and the composer's below are a conversation with one Bot's
                 * (`conversation-columns.tsx`), so a group keeps its side margin on a phone too.
                 */}
                <TranscriptWindow
                  // Under the line over the lines, the lines start a gap below it, as they did when it
                  // was one of them; that line takes the column's top padding (`OlderLinesRow`).
                  className={cn(
                    "gap-5 py-6",
                    olderCursor !== null && "pt-5",
                    newLook ? SHARED_TRANSCRIPT_COLUMN : transcriptColumn,
                  )}
                  data-transcript-column
                  ref={linesRef}
                  intro={
                    <>
                      {/*
                       * Who is in it ("3 people · 2 Bots"), at the top of the transcript in the new design,
                       * in a shared conversation and a plain group alike: the people part's line, passed in
                       * by the screen. It is where the People panel opens from.
                       */}
                      {redesign && contextLine ? (
                        <div data-slot="shared-context-line">{contextLine}</div>
                      ) : null}
                      {newLook &&
                      messages.length === 0 &&
                      olderCursor === null ? (
                        <GroupStart
                          bots={bots.map((bot) => ({
                            id: bot.id,
                            name: bot.name,
                            seed: seedOf(bot.id),
                            finish: finishOf(bot.id),
                          }))}
                        >
                          {aloneWithOneBot
                            ? `Say something to ${bots[0]?.name}. Once someone else is here, start with @ and its name to ask it.`
                            : "Use @ to ask a Bot in this group."}
                        </GroupStart>
                      ) : messages.length === 0 && olderCursor === null ? (
                        <p className="text-sm text-muted-foreground">
                          {/* In a shared conversation a Bot answers only when named, as in Slack and Teams. */}
                          {aloneWithOneBot
                            ? `Say something to ${bots[0]?.name}. Once someone else is here, start with @ and its name to ask it.`
                            : shared
                              ? "Say something to everyone here. To ask a Bot, start with @ and its name."
                              : `Say something to ${bots.map((bot) => bot.name).join(" and ")}. Every Bot answers in turn; start with @Name to ask just one.`}
                        </p>
                      ) : null}
                    </>
                  }
                  {...windowProps}
                  rows={messages}
                  gap={20}
                  rowId={(message) =>
                    message.event && (!shared || !membership.has(message.id))
                      ? null
                      : message.id
                  }
                  target={
                    showing ? showing.messageId : (unreadTarget ?? undefined)
                  }
                  render={(message, index, measure) =>
                    newLook &&
                    !message.event &&
                    message.agentId === null &&
                    !(
                      message.private &&
                      message.private.state !== "shared" &&
                      message.ownerUserId !== me?.id
                    ) ? (
                      /*
                       * A person's message in the new design: the reader's own on the right,
                       * anyone else's under their face and name, once per run of their messages. An
                       * answer kept private to someone else stays the line saying so, below.
                       */
                      message.ownerUserId === me?.id ? (
                        <MessageScrollerItem
                          // The line is the hover and tap that bring out its Copy (message-tools.tsx).
                          className="group/message"
                          key={message.id}
                          {...measure}
                          messageId={message.id}
                        >
                          {dayLabel(message.id)}
                          <SentMessage
                            files={message.files}
                            mentionable={chipsFor}
                            text={message.text}
                          />
                          {message.text.trim() ? (
                            <OwnToolsRow text={message.text} />
                          ) : null}
                        </MessageScrollerItem>
                      ) : (
                        <MessageScrollerItem
                          className={personMessageSpacing(
                            speakerLabels.has(message.id),
                            continuesRun(messages, index, speakerLabels),
                          )}
                          key={message.id}
                          {...measure}
                          messageId={message.id}
                        >
                          {dayLabel(message.id)}
                          <PersonMessage
                            files={message.files}
                            labelled={speakerLabels.has(message.id)}
                            mentionable={chipsFor}
                            name={personName(message.ownerUserId)}
                            text={message.text}
                          />
                        </MessageScrollerItem>
                      )
                    ) : message.event ? (
                      shared && membership.has(message.id) ? (
                        <MessageScrollerItem
                          key={message.id}
                          {...measure}
                          messageId={message.id}
                        >
                          {dayLabel(message.id)}
                          <MembershipLine
                            line={membershipSaid(
                              membership.get(message.id) ?? [],
                              {
                                me: me?.id,
                                people,
                                bots: names,
                              },
                            )}
                            run={membership.get(message.id) ?? []}
                          />
                        </MessageScrollerItem>
                      ) : null
                    ) : (
                      <MessageScrollerItem
                        key={message.id}
                        {...measure}
                        messageId={message.id}
                        {...finishFor(message.agentId)}
                      >
                        {dayLabel(message.id)}
                        {shared && message.agentId ? (
                          <SharedBotLine
                            message={message}
                            tools={replyTools(message)}
                            name={
                              names.get(message.agentId) ?? BOT_NO_LONGER_HERE
                            }
                            askedBy={personSaid(askerOf(message), {
                              me: me?.id,
                              people,
                            })}
                            stoppedBy={
                              message.stoppedBy === undefined
                                ? undefined
                                : personSaid(message.stoppedBy, {
                                    me: me?.id,
                                    people,
                                  })
                            }
                            mine={askerOf(message) === me?.id}
                            dockOwnsQuestions={dockOn}
                            live={live.replies.get(message.id)}
                            onStop={() => stop.mutate(message.id)}
                            stopping={
                              stop.isPending && stop.variables === message.id
                            }
                            onDecide={(decision) =>
                              decide.mutate({ messageId: message.id, decision })
                            }
                            deciding={
                              decide.isPending &&
                              decide.variables?.messageId === message.id
                            }
                          />
                        ) : (
                          <GroupLine
                            redesign={redesign}
                            message={message}
                            tools={
                              message.agentId ? (
                                replyTools(message)
                              ) : redesign &&
                                message.ownerUserId === me?.id &&
                                message.text.trim() ? (
                                <OwnToolsRow text={message.text} />
                              ) : undefined
                            }
                            name={
                              message.agentId
                                ? (names.get(message.agentId) ??
                                  BOT_NO_LONGER_HERE)
                                : personName(message.ownerUserId)
                            }
                            answeredBy={
                              message.answeredBy
                                ? (names.get(message.answeredBy) ??
                                  "another Bot")
                                : undefined
                            }
                            mine={message.ownerUserId === me?.id}
                            mentionable={redesign ? chipsFor : []}
                          />
                        )}
                      </MessageScrollerItem>
                    )
                  }
                >
                  {/*
                   * A person's message the server has taken and no Bot has started on yet. Each Bot's
                   * line says "Thinking" once its run starts, but the page only learns that on its next
                   * read, up to a second and a half later: a first message sat alone under the box for
                   * that long, and read as broken. Which Bot goes first is the server's to say, so the
                   * line names none.
                   */}
                  {sendOwesReply ||
                  awaitingFirstReply(group.data, Date.now(), shared) ? (
                    <p
                      className="tool-line-running text-sm text-muted-foreground"
                      role="status"
                    >
                      Thinking
                    </p>
                  ) : null}
                  {/* A message that wasn't sent: the app's notice, as under a conversation with one Bot. */}
                  {unsent && !readOnly ? (
                    <div className="mt-4 w-full">
                      <TurnEndedNotice
                        // Said by a send from this screen: seen where it was sent.
                        bringIntoView
                        reason={unsent.ending}
                        onDismiss={() => setUnsent(null)}
                        {...(unsent.sendsAgain
                          ? { onSendUnsent: sendUnsentAgain }
                          : {})}
                        way={
                          unsent.way === "new-conversation" ? (
                            <StartElsewhereButton
                              botIds={unsent.botIds}
                              names={unsent.botIds.map((id) => names.get(id))}
                              text={unsent.text}
                            />
                          ) : undefined
                        }
                      />
                    </div>
                  ) : null}
                </TranscriptWindow>
              </MessageScrollerViewport>
            </MessageScroller>
          </MessageScrollerProvider>
        </div>
        {/* The same column and the same compact composer as a conversation with one Bot. */}
        <ComposerColumn
          className={newLook ? SHARED_COMPOSER_COLUMN : undefined}
          // The dock on the box's glass, drawn by its stack (`MessageBoxDock`).
          dock={readOnly ? null : requestDock.dock}
        >
          {/* An answer the person typed is a send: said by the one rule, never its error's text. */}
          {answer.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {failureSaid(answerLine(answer.error))}
            </p>
          ) : null}
          {answerShared.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {sharedRefusalSaid(answerShared.error) ??
                failureSaid(answerLine(answerShared.error))}
            </p>
          ) : null}
          {/* A reply that had already ended is not a failure: the mutation takes that answer as done. */}
          {stop.error ? (
            <p className="pb-2 text-sm text-destructive" role="alert">
              {sharedFailureSaid(stop.error)}
            </p>
          ) : null}
          {/*
           * A shared conversation's approvals for this person, and who the others' Bots wait on: today's
           * panel, where the dock isn't in charge. With the dock, this person's own waits are in it and
           * everyone else's are said on the answering line, below.
           */}
          {shared && !dockOn ? (
            <div className="mx-5 mb-2 empty:hidden">
              <SharedWaits
                bots={bots}
                channelId={channelId}
                meId={me?.id}
                named={people}
                people={group.data?.people ?? []}
                waits={sharedWaits}
              />
            </div>
          ) : null}
          {threadId && !shared ? (
            <SkipApprovalsLine threadId={threadId} />
          ) : null}
          {/* The same drawer a conversation with one Bot draws its question in. */}
          {questionNotice && !inlineQuestion ? (
            <Card className="mb-2 rounded-xl" data-slot="composer-drawer">
              {questionNotice}
            </Card>
          ) : null}
          {shared && typing ? (
            <p
              aria-live="polite"
              className="mx-5 mb-1 text-xs text-muted-foreground"
              data-slot="typing-line"
            >
              {typing}
            </p>
          ) : null}
          {/* WHO DRIVES IT, when it isn't the reader: "{Person} is driving", and Take over. */}
          {driverId ? (
            <div className="mb-1.5">
              <DrivingLine
                error={takeOver.error}
                onTakeOver={
                  readOnly || !takeOver.ready
                    ? undefined
                    : () => {
                        takeOver.takeOver().catch(() => {
                          // Said on the line, from the mutation's error.
                        });
                      }
                }
                pending={takeOver.pending}
                person={{ id: driverId, name: personName(driverId) }}
              />
            </div>
          ) : null}
          {/*
           * WHOSE TURN IT IS, while a Bot works for someone else: "{Bot} is answering {Person}", in the
           * subthread driver bar's look. Only the one who asked stops or answers it.
           */}
          {newLook &&
          drivenTurn?.agentId &&
          // A turn stopped to ask is said once, by whom it waits on (below).
          !(
            dockOn &&
            drivenTurn.status === "waiting" &&
            othersWaits.some((wait) => wait.botId === drivenTurn.agentId)
          ) ? (
            <div className="mb-1.5">
              <AnsweringLine
                bot={{
                  name: names.get(drivenTurn.agentId) ?? UNNAMED_BOT,
                  seed: seedOf(drivenTurn.agentId),
                  finish: finishOf(drivenTurn.agentId),
                }}
                person={{
                  id: askerOf(drivenTurn),
                  name: personName(askerOf(drivenTurn)),
                }}
              />
            </div>
          ) : null}
          {/*
           * WHOM THE OTHERS' BOTS WAIT ON, with the dock in charge: "{Bot} is waiting on {Person} to
           * answer", in the same look. Nothing to press: only the person asked answers, in their dock.
           */}
          {newLook && dockOn
            ? othersWaits.map((wait) => (
                <div
                  className="mb-1.5"
                  key={wait.question?.id ?? wait.approval?.id ?? wait.messageId}
                >
                  <AnsweringLine
                    bot={{
                      name: names.get(wait.botId) ?? "A Bot",
                      seed: seedOf(wait.botId),
                      finish: finishOf(wait.botId),
                    }}
                    person={{
                      id: wait.askedFor,
                      name: personName(wait.askedFor),
                    }}
                    waiting={wait.kind === "approval" ? "approve" : "answer"}
                  />
                </div>
              ))
            : null}
          {readOnly ? (
            <ReadOnlyComposerLine className="relative mt-auto w-full" />
          ) : (
            <Composer
              // A reply to a request keeps a draft of its own: the box opens again on it, and back.
              // Opened again too on words an earlier page's message put back in it (`boxOpenings`).
              key={
                dockReply && isReplyDraftKey(dockReply.draftKey)
                  ? dockReply.draftKey
                  : `conversation:${boxOpenings}`
              }
              agents={mentionable}
              answerPrompt={
                inlineQuestion && questionNotice
                  ? { content: questionNotice, acceptsDraft: acceptsAnswer }
                  : undefined
              }
              className="relative mt-auto w-full"
              commands={[]}
              compact
              // The new design's box on its glass, the one a conversation with one Bot has: one row,
              // + and @ at its start (the design's `team` and `multi` scenes).
              {...(redesign ? { glass: "conversation" as const } : {})}
              // A reply to a request answered elsewhere, or changed, stays to copy, never to send.
              disabled={bots.length === 0 || dockReply?.sendable === false}
              // In a shared conversation others keep talking while a Bot works: only a send in flight waits.
              pending={
                send.isPending ||
                answer.isPending ||
                answerShared.isPending ||
                (!shared && working)
              }
              autoFocus
              // Typing anywhere in the conversation writes here, as ChatGPT's does.
              takesPageTyping
              draftKey={dockReply?.draftKey ?? `conversation:${channelId}`}
              // Try again on a message that wasn't sent presses this box's Send (`sendUnsentAgain`).
              sendAgainKey={channelId}
              // Its messages are kept until the server has them; a failed Send's words settle the copy.
              keptFor={channelId}
              // A shared conversation's Bots work for everybody in it, so there they always ask.
              modelPicker={
                threadId && !shared ? (
                  <ConversationApprovals threadId={threadId} />
                ) : undefined
              }
              // While it waits, what is sent next answers it (below), and the box says so.
              {...(question ? ANSWER_PROMPT : {})}
              severalAgents={shared}
              {...(shared ? { onTyping: sayTyping } : {})}
              // Why a held "yes" didn't go, in the box, for whoever can't hear the dock say so.
              hint={requestDock.hint}
              {...(redesign
                ? {
                    // In a group the design's @ beside +, "Mention someone" (`#tagBot`).
                    mentionButton: true,
                    /*
                     * The design's words (its `msg`): a reply to a request says so; otherwise a
                     * group is "Message the group…", and a person alone with one Bot messages it.
                     */
                    ...(dockReply
                      ? {
                          placeholder: dockReply.placeholder,
                          label: dockReply.label,
                        }
                      : question
                        ? {}
                        : aloneWithOneBot && !othersHere
                          ? messagePrompt(bots[0]?.name ?? "the Bot")
                          : GROUP_PROMPT),
                  }
                : {})}
              {...(newLook
                ? {
                    /*
                     * Files where the server takes them in a shared conversation, uploaded as a
                     * conversation with one Bot uploads them; elsewhere the box says why not.
                     */
                    ...(takesFiles
                      ? { channelId, attachmentLimits }
                      : { noFilesReason: SHARED_NO_FILES }),
                  }
                : {})}
              onSubmit={async (draft) => {
                if (!draft.text) return;
                /*
                 * The id a Try again left is this press's, whichever way it goes: taken here, so a
                 * press that goes as an answer or a reply never leaves it for the next message.
                 */
                const id = nextId();
                // A reply to one request goes to that request alone, by its id.
                if (dockReply) {
                  if (dockReply.sendable) await dockReply.send(draft.text);
                  return;
                }
                if (question && acceptsAnswer(draft)) {
                  await answerTo(draft.text, question);
                  return;
                }
                const files = takesFiles ? sentFilesOf(draft.attachments) : [];
                // A Bot picked that isn't in it yet is added first, as a subthread adds one; a
                // failure to add it is said as the send's own.
                const addFirst = redesign
                  ? taggedBots(draft).filter((id) => !inItIds.includes(id))
                  : [];
                try {
                  await sendMessage(
                    {
                      ...sendInputOf(shared, id, draft),
                      ...(files.length ? { files } : {}),
                    },
                    addFirst.length
                      ? async () => {
                          for (const botId of addFirst) {
                            if (visit.aborted) return;
                            await addBot.mutateAsync(botId);
                          }
                        }
                      : undefined,
                    { attachments: draft.attachments },
                  );
                } catch (error) {
                  /*
                   * Held for a request (lib/requests/held-for.ts): the words go back in the box
                   * (composer.tsx) and the request comes forward, said again to a screen reader.
                   */
                  if (error instanceof HeldForRequestError)
                    requestDock.messageSent(error.held.requestId);
                  throw error;
                }
              }}
            />
          )}
        </ComposerColumn>
      </div>
    </KnownBotsProvider>
  );
}

/**
 * A membership line: small, muted and centred, as Slack and Teams draw who joined and left. It
 * carries what happened and to whom as data too, so a check reads the change and not its words.
 */
function MembershipLine({
  line,
  run,
}: {
  line: string;
  run: readonly MembershipEvent[];
}) {
  const ids = (pick: (event: MembershipEvent) => string | undefined) =>
    run.flatMap((event) => pick(event) ?? []).join(" ") || undefined;
  return (
    <p
      className="text-center text-muted-foreground text-xs"
      data-action={run[0]?.action}
      data-actor-id={run[0]?.actorId}
      data-bot-ids={ids((event) => event.botId)}
      data-person-ids={ids((event) => event.personId)}
      data-slot="membership-line"
    >
      {line}
    </p>
  );
}

/** Who asked a shared Bot line: the server says (`askedBy`); an older one, whose run it was. */
function askerOf(message: GroupMessage): string {
  return message.askedBy ?? message.ownerUserId;
}

/** The line over a group's lines while older ones are still to come: reading them, or Try again. */
function OlderLinesRow({
  state,
  onTryAgain,
}: {
  state: "more" | "reading" | "failed";
  onTryAgain: () => void;
}) {
  return (
    <div
      className={cn(
        "mt-6 flex h-8 items-center justify-center gap-1 text-muted-foreground text-sm",
        transcriptColumn,
      )}
      data-older-messages={state}
      role="status"
    >
      {state === "failed" ? (
        <>
          <span>Couldn’t load earlier messages.</span>
          <Button onClick={onTryAgain} size="sm" variant="ghost">
            Try again
          </Button>
        </>
      ) : state === "reading" ? (
        <span className="tool-line-running">Loading earlier messages…</span>
      ) : null}
    </div>
  );
}

/** The Bots a message names with a chip, whoever is in the conversation. */
export function taggedBots(draft: {
  agentId: string | null;
  agentIds?: string[];
}): string[] {
  if (draft.agentIds?.length) return draft.agentIds;
  return draft.agentId ? [draft.agentId] : [];
}

/**
 * What a message sends. In a shared conversation every Bot the person named with a chip, in the
 * order written, and none for a message with no chip, whatever its text says, plus the people it
 * mentions; in a group, the one Bot named, as always.
 */
export function sendInputOf(
  shared: boolean,
  id: string,
  draft: {
    text: string;
    agentId: string | null;
    agentIds?: string[];
    personIds?: string[];
  },
): {
  id: string;
  text: string;
  agentId: string | null;
  agentIds?: string[];
  personIds?: string[];
} {
  if (!shared) return { id, text: draft.text, agentId: draft.agentId };
  return {
    id,
    text: draft.text,
    agentId: null,
    ...(draft.agentIds?.length ? { agentIds: draft.agentIds } : {}),
    // The people it @-mentions, whom the server tells (Slack's and Teams' @ for a person).
    ...(draft.personIds?.length ? { personIds: draft.personIds } : {}),
  };
}

/**
 * Whether what was typed answers the Bot's open question, which waits in the drawer above the box.
 * In a group, a message that names no other Bot does. In a shared conversation the question is only
 * ever the person's own (only the asker answers), and a message that names nobody does; one that
 * names a Bot or a person with @ is a message to them, so the person can still talk to the room.
 */
export function answersQuestion(
  shared: boolean,
  question: { asker: string | undefined } | undefined,
  draft: { agentId: string | null; agentIds?: string[]; personIds?: string[] },
): boolean {
  if (!question) return false;
  // Naming a Bot or a person with @ makes it a message to them, not the answer.
  if (shared)
    return (
      !draft.agentIds?.length && !draft.agentId && !draft.personIds?.length
    );
  return !draft.agentId || draft.agentId === question.asker;
}

/**
 * The newest open question a Bot asked in this group, from an inbox read. Each Bot here asks from a
 * thread of its own, so it is found by the conversation, not by a thread.
 */
export function groupQuestion(
  inbox: ApprovalQueueData | undefined,
  channelId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find((question) => question.channelId === channelId);
}

/**
 * A Bot's line in a shared conversation: who asked it, and, for that person only, its Cancel or
 * Stop. Everyone else sees whom it is waiting on. Stopped, it keeps its words and says who stopped it.
 */
function SharedBotLine({
  message,
  name,
  askedBy,
  stoppedBy,
  mine,
  dockOwnsQuestions = false,
  live,
  onStop,
  stopping,
  onDecide,
  deciding,
  tools,
}: {
  message: GroupMessage;
  name: string;
  askedBy: string;
  stoppedBy?: string;
  mine: boolean;
  /** The dock draws what it waits on: its line says only that it waits (`drawn-once.ts`). */
  dockOwnsQuestions?: boolean;
  /** Its answer's tools, once it is finished, on the reply's line (message-tools.tsx). */
  tools?: ReactNode;
  /** Its run as it streams, while it is followed live (useSharedTurnStreams). */
  live?: RunReply;
  onStop: () => void;
  stopping: boolean;
  /** Share with the chat or Keep to me, on an answer from the asker's own apps. */
  onDecide: (decision: "share" | "keep") => void;
  deciding: boolean;
}) {
  const agentId = message.agentId ?? "";
  if (message.private && message.private.state !== "shared")
    return (
      <PrivateBotLine
        message={message}
        name={name}
        askedBy={askedBy}
        mine={mine}
        dockOwnsQuestions={dockOwnsQuestions}
        onDecide={onDecide}
        deciding={deciding}
      />
    );
  const running = message.status === "running";
  // Running and followed, the stream's words: from the run's own start, so they outgrow the saved
  // ones. While the stream is down the refresh may bring more: the longer of the two is drawn.
  const streamText = running ? (live?.text ?? "") : "";
  const text =
    streamText && streamText.length >= message.text.length
      ? streamText
      : message.text;
  /*
   * Its tool calls, each drawn as a conversation of one draws it (`BotTurnSteps`): the run's own while
   * it streams, arguments and answers as they come, so a chart draws as the Bot writes it, for the
   * person who asked and everyone watching; the saved ones once the turn is over, which take the
   * streamed ones' place under the same ids, so nothing is drawn again.
   */
  const savedSteps = message.steps ?? [];
  const steps: readonly LineStep[] =
    running && live && live.steps.length >= Math.max(savedSteps.length, 1)
      ? live.steps
      : savedSteps;
  /*
   * ONLY THE PERSON WHO ASKED STOPS IT, as in Claude in Slack and Microsoft Teams: everyone else
   * sees the turn and who it is waiting on, with no control. The server refuses anyone else
   * (CONVERSATION_ONLY_ASKER).
   */
  const control = !mine
    ? null
    : message.status === "queued"
      ? "Cancel"
      : message.status === "running" || message.status === "waiting"
        ? "Stop"
        : null;
  // Its words are drawn (`SharedReply`, below): its line takes its tools.
  const worded =
    message.status !== "queued" &&
    !(running && !text && steps.length === 0) &&
    message.status !== "waiting" &&
    message.status !== "failed" &&
    Boolean(text);
  return (
    <MessageRow align="start" data-speaker={agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[agentId]} size={24} />
      </div>
      <MessageContent>
        <BotLineHeader className="gap-2">
          <span>
            {name} · asked by {askedBy}
          </span>
          {control ? (
            <Button
              className="ml-auto"
              disabled={stopping}
              onClick={onStop}
              size="xs"
              variant="ghost"
            >
              {control}
            </Button>
          ) : null}
        </BotLineHeader>
        {message.status === "queued" ? (
          <p className="text-sm text-muted-foreground" role="status">
            Waiting for its turn
          </p>
        ) : running && !text && steps.length === 0 ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            Thinking
          </p>
        ) : (
          <>
            {/* What it did before it waited, failed or answered stays drawn above. */}
            {steps.length ? (
              <BotTurnSteps
                lineId={message.id}
                running={running}
                spoke={Boolean(text)}
                steps={steps}
              />
            ) : null}
            {message.status === "waiting" ? (
              <p className="text-sm text-muted-foreground" role="status">
                {mine
                  ? waitingSaid(message.reason, dockOwnsQuestions)
                  : `Waiting on ${askedBy}.`}
              </p>
            ) : message.status === "failed" ? (
              <p className="text-sm text-destructive" role="alert">
                {message.text || "This Bot couldn't answer."}
              </p>
            ) : (
              <SharedReply
                running={running}
                stoppedBy={message.status === "stopped" ? stoppedBy : undefined}
                text={text}
                files={message.files}
                tools={worded ? tools : undefined}
              />
            )}
            {message.private ? (
              <p className="text-xs text-muted-foreground">
                {mine ? "You shared this" : `Shared by ${askedBy}`}, from{" "}
                {appsSaid(message.private.apps, mine ? "your" : "their")}.
              </p>
            ) : null}
          </>
        )}
        {worded ? null : tools}
      </MessageContent>
    </MessageRow>
  );
}

/** The apps a private answer used, in words: "their own Gmail", or "their own apps". */
function appsSaid(apps: readonly string[] | undefined, whose: string) {
  const named = apps?.filter(Boolean) ?? [];
  return named.length === 0
    ? `${whose} own connectors`
    : `${whose} own ${named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`}`;
}

/**
 * A BOT'S ANSWER FROM ONE PERSON'S OWN APPS, BEFORE THEY SHARE IT (Bot Admin): theirs alone, as
 * Copilot in Teams and Claude in Slack show such an answer to its asker first. The asker reads it,
 * with Share with the chat and Keep to me, or the card to connect the app it needed; everybody else
 * reads only that the Bot is working with that person's own apps, or that they kept the answer.
 */
function PrivateBotLine({
  message,
  name,
  askedBy,
  mine,
  dockOwnsQuestions,
  onDecide,
  deciding,
}: {
  message: GroupMessage;
  name: string;
  askedBy: string;
  mine: boolean;
  dockOwnsQuestions: boolean;
  onDecide: (decision: "share" | "keep") => void;
  deciding: boolean;
}) {
  const agentId = message.agentId ?? "";
  const privately = message.private;
  const kept = privately?.state === "kept";
  const working =
    message.status === "queued" ||
    message.status === "running" ||
    message.status === "waiting";
  const finished = message.status === "completed";
  return (
    <MessageRow align="start" data-speaker={agentId} data-private-answer>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[agentId]} size={24} />
      </div>
      <MessageContent>
        <BotLineHeader className="gap-1.5">
          <IconLock aria-hidden className="size-3" />
          <span>
            {name} · {mine ? "only you can see this" : `private to ${askedBy}`}
          </span>
        </BotLineHeader>
        {!mine ? (
          <p className="text-sm text-muted-foreground" role="status">
            {kept
              ? `${askedBy} kept this answer to themselves.`
              : working
                ? `Checking ${appsSaid(privately?.apps, `${askedBy}'s`)} for them. Only ${askedBy} sees the answer.`
                : `${name} answered ${askedBy} from ${appsSaid(privately?.apps, "their")}. Only ${askedBy} sees it.`}
          </p>
        ) : working ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            {message.status === "waiting"
              ? waitingSaid(message.reason, dockOwnsQuestions)
              : `Checking ${appsSaid(privately?.apps, "your")}`}
          </p>
        ) : (
          <>
            {message.status === "failed" ? (
              <p className="text-sm text-destructive" role="alert">
                {message.text || "This Bot couldn't answer."}
              </p>
            ) : message.text ? (
              <ReplyBubble>
                <BotMarkdown
                  components={markdownComponents}
                  files={message.files}
                  plugins={markdownPlugins}
                  remarkPlugins={replyRemarkPlugins}
                >
                  {message.text}
                </BotMarkdown>
              </ReplyBubble>
            ) : null}
            {privately?.connectApp ? (
              <ConnectAppCard
                serverId={privately.connectApp.appId}
                title={privately.connectApp.title}
                message={`Connect your own ${privately.connectApp.title} account, then ask again. Nobody else's is used for you.`}
              />
            ) : null}
            {kept ? (
              <p className="text-xs text-muted-foreground">
                You kept this to yourself.
              </p>
            ) : finished && message.text && !privately?.connectApp ? (
              <div
                className="flex flex-wrap gap-2 pt-1"
                data-slot="share-private-answer"
              >
                {/* Said before the choice, so it is made knowing it can't be undone. */}
                <p
                  className="w-full text-xs text-muted-foreground"
                  id={`share-for-good-${message.id}`}
                >
                  {SHARE_ANSWER_FOR_GOOD}
                </p>
                <Button
                  aria-describedby={`share-for-good-${message.id}`}
                  disabled={deciding}
                  onClick={() => onDecide("share")}
                  size="sm"
                >
                  Share with the chat
                </Button>
                <Button
                  disabled={deciding}
                  onClick={() => onDecide("keep")}
                  size="sm"
                  variant="outline"
                >
                  Keep to me
                </Button>
              </div>
            ) : null}
          </>
        )}
      </MessageContent>
    </MessageRow>
  );
}

/** A shared line's words, its tools on their line (`ReplyBubble`), and who stopped it, once it was. */
function SharedReply({
  text,
  files,
  running,
  stoppedBy,
  tools,
}: {
  text: string;
  files: GroupMessage["files"];
  running: boolean;
  stoppedBy?: string;
  tools?: ReactNode;
}) {
  return (
    <>
      {text ? (
        <ReplyBubble aria-busy={running} tools={tools}>
          <BotMarkdown
            components={markdownComponents}
            files={files}
            plugins={markdownPlugins}
            remarkPlugins={replyRemarkPlugins}
          >
            {text}
          </BotMarkdown>
        </ReplyBubble>
      ) : null}
      {stoppedBy ? (
        <p className="text-xs text-muted-foreground">Stopped by {stoppedBy}.</p>
      ) : null}
    </>
  );
}

/**
 * THE NAME OVER A BOT'S LINE, STARTING WHERE ITS WORDS START. A message's header is inset to line up
 * with a person's bubble, and drops the inset only beside a Bot's answer, which has no bubble. A Bot's
 * line still thinking, waiting, asking or failed has no bubble either, only words, so its name sat
 * 12px to the right of them and of every other Bot's name (seen on a line waiting for an approval in
 * the shared conversations end-to-end run). Its name starts where its line starts, the new design's
 * replies included (`ReplyBubble`), so it is never inset: one header for every Bot's line,
 * whatever it shows below.
 */
function BotLineHeader({
  className,
  ...props
}: ComponentProps<typeof MessageHeader>) {
  return (
    <MessageHeader
      className={cn(
        "px-0 text-xs font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** One attributed line: a person's message, and a Bot's named reply on the left. */
function GroupLine({
  redesign,
  message,
  name,
  answeredBy,
  mine,
  mentionable,
  tools,
}: {
  redesign: boolean;
  message: GroupMessage;
  name: string;
  answeredBy?: string;
  mine: boolean;
  /**
   * The tools every transcript draws (message-tools.tsx), where it has them: a Bot's on its reply
   * line (`ReplyBubble`), the person's own under their words.
   */
  tools?: ReactNode;
  /** In the new design, whom the words can mention: each mention drawn as the design's chip. */
  mentionable: readonly Mentionable[];
}) {
  // A person's answer to a Bot working privately with their own apps: theirs alone, until shared.
  if (
    message.agentId === null &&
    message.private &&
    message.private.state !== "shared" &&
    !mine
  )
    return (
      <MessageRow align="start" data-private-answer>
        <MessageContent>
          <p className="text-xs text-muted-foreground" role="status">
            <IconLock aria-hidden className="mr-1 inline size-3" />
            {name} answered a Bot privately.
          </p>
        </MessageContent>
      </MessageRow>
    );
  if (message.agentId === null)
    return (
      <MessageRow align={mine ? "end" : "start"}>
        <MessageContent>
          {mine ? null : (
            <MessageHeader className="text-xs font-medium text-muted-foreground">
              {name}
            </MessageHeader>
          )}
          <Bubble
            align={mine ? "end" : "start"}
            variant={redesign ? "ghost" : "muted"}
          >
            <BubbleContent
              className={
                redesign
                  ? "border-0 text-conversation wrap-anywhere phone:text-16 phone:leading-[1.55]"
                  : undefined
              }
            >
              <span className="whitespace-pre-wrap">
                <MentionText mentionable={mentionable} text={message.text} />
              </span>
            </BubbleContent>
          </Bubble>
          {tools}
        </MessageContent>
      </MessageRow>
    );
  /*
   * ITS TOOL CALLS, AS A CONVERSATION OF ONE DRAWS THEM (`BotTurnSteps`). A group's line drew none of
   * its tools, so a chart a Bot drew here was only the words around it. The files it sent and the
   * pictures it made are its steps' own cards then; a file the line lists that no step drew (an older
   * server's line, with no steps) is drawn under its words as before.
   */
  const steps = message.steps ?? [];
  const running = message.status === "running";
  const drawnFiles = stepFileUrls(steps);
  const files = message.files?.filter((file) => !drawnFiles.has(file.url));
  const lineSteps = steps.length ? (
    <BotTurnSteps
      lineId={message.id}
      running={running}
      spoke={Boolean(message.text)}
      steps={steps}
    />
  ) : null;
  // Its words are drawn (below): its line takes its tools (`ReplyBubble`).
  const worded =
    !(
      (message.status === "running" || message.status === "queued") &&
      !message.text &&
      !lineSteps
    ) &&
    message.status !== "waiting" &&
    !message.consent &&
    message.status !== "failed" &&
    Boolean(message.text || !lineSteps);
  return (
    <MessageRow align="start" data-speaker={message.agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[message.agentId]} size={24} />
      </div>
      <MessageContent>
        <BotLineHeader>
          {name}
          {answeredBy ? ` · answer from ${answeredBy}` : null}
        </BotLineHeader>
        {message.status !== "queued" ? lineSteps : null}
        {(message.status === "running" || message.status === "queued") &&
        !message.text &&
        !lineSteps ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            Thinking
          </p>
        ) : message.status === "waiting" ? (
          /*
           * Only the person whose turn it was can answer what the Bot is waiting on, on the Bot's
           * page. Everyone else reads why it waits, in words the server writes for them, and is
           * given nothing to do: the link would open a page with nothing of theirs to answer.
           */
          <p className="text-sm text-muted-foreground" role="status">
            {message.reason ??
              (mine
                ? "Waiting for your response."
                : "Waiting for someone else to answer.")}
            {mine ? (
              <>
                {" "}
                <Link
                  className="underline"
                  params={{ agentId: message.agentId }}
                  to="/bots/$agentId"
                >
                  Open {name}
                </Link>
              </>
            ) : null}
          </p>
        ) : message.consent ? (
          // Only the person whose account it asked for can answer; everyone else sees the ask.
          mine ? (
            <TeamBotConsentCard
              botId={message.consent.botId}
              message={message.text}
              serverId={message.consent.serverId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Asked someone else for permission to use their own{" "}
              {message.consent.serverId} account.
            </p>
          )
        ) : message.status === "failed" && message.declined ? (
          // A reply its person chose not to share is a choice, not a fault: a notice, never red.
          <p className="text-sm text-muted-foreground" role="status">
            {message.text}
          </p>
        ) : message.status === "failed" ? (
          <p className="text-sm text-destructive" role="alert">
            {message.text ||
              "This Bot couldn't answer. Send your message again."}
          </p>
        ) : (
          <>
            {worded ? (
              <ReplyBubble
                aria-busy={message.status === "running"}
                bare={!message.text.trim()}
                tools={tools}
              >
                <BotMarkdown
                  components={markdownComponents}
                  files={message.files}
                  // Half-written markers closed only while the reply still arrives (`BotMarkdown`).
                  parseIncompleteMarkdown={message.status === "running"}
                  plugins={markdownPlugins}
                  remarkPlugins={replyRemarkPlugins}
                >
                  {message.text}
                </BotMarkdown>
              </ReplyBubble>
            ) : null}
            {/*
             * The files the Bot sent from its computer with this reply, each as the card a
             * conversation of its own draws, under its words: the reply is all a group keeps of a
             * turn, so without them the file was a name in the words and nothing to open. A picture
             * is the picture card, as a picture a Bot makes is in a conversation of its own.
             */}
            {files?.map((file) =>
              file.mimeType.toLowerCase().startsWith("image/") ? (
                <PictureFileCard file={file} key={file.attachmentId} />
              ) : (
                <SentFileCard file={file} key={file.attachmentId} />
              ),
            )}
          </>
        )}
        {worded ? null : tools}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Whether a scrolled element is close enough to its end to count as reading the newest line.
 *
 * Exported so it can be checked without mounting anything.
 */
export function isNearBottom(
  element: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 80,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
  );
}

/**
 * Whether the group chat moves to its newest line.
 *
 * Always on opening, and always for the person's own message: they just sent it and are looking for
 * it. A Bot's line only for a reader already at the bottom, so somebody reading an earlier answer
 * keeps their place.
 *
 * Exported so it can be checked without mounting anything.
 */
export function shouldFollowGroup({
  landed,
  atBottom,
  newestIsMine,
}: {
  landed: boolean;
  atBottom: boolean;
  newestIsMine: boolean;
}): boolean {
  return !landed || atBottom || newestIsMine;
}
