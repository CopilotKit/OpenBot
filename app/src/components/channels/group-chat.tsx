import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  ANSWER_PROMPT,
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import { SharedWaits } from "@/components/channels/shared-waits";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  MessageContent,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalQueueData,
  answerPersonQuestionMutationOptions,
  approvalQueueOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { channelQueryOptions } from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import {
  awaitingFirstReply,
  type GroupMessage,
  groupKeys,
  groupQueryOptions,
  sendGroupMessageMutationOptions,
  stopTurnMutationOptions,
} from "@/lib/groups";
import type { RunReply } from "@/lib/live/run-reply";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import { DELETED_USER, isDeletedUser } from "@/lib/people/deleted-user";
import { cn } from "@/lib/utils";
import { ChannelAvatar } from "./avatar";
import { RestoringTranscript } from "./chat-transcript";
import { Composer, toAgentOptions } from "./composer";
import { ComposerColumn, transcriptColumn } from "./conversation-columns";
import { PictureFileCard } from "./generated-image-card";
import { SentFileCard } from "./sent-file-card";
import { TeamBotConsentCard } from "./team-bot-consent";
import { ToolActivity, type ToolGroup } from "./tool-activity";
import { useSharedTurnStreams } from "./use-shared-turn-streams";
import { typingLine, useSayTyping, useWhoIsTyping } from "./use-typing";
import { emptySharedSentence, whenNobodyNamedOf } from "./when-nobody-named";

/** A conversation that is not shared follows no run. */
const NO_LINES: readonly GroupMessage[] = [];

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
export function GroupChat({
  channelId,
  shared = false,
}: {
  channelId: string;
  /** A shared conversation: its Bots work for it, and anyone in it can stop a reply. */
  shared?: boolean;
}) {
  const queryClient = useQueryClient();
  // The lines followed live: the transcript is not read every second and a half for their words.
  const streamed = useRef<ReadonlySet<string>>(new Set());
  const group = useQuery(
    groupQueryOptions(channelId, { shared, streamed: () => streamed.current }),
  );
  const stop = useMutation(stopTurnMutationOptions(queryClient, channelId));
  const me = useQuery(currentUserQueryOptions()).data;
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, channelId),
  );
  const bots = group.data?.bots ?? [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  // The people in it, as its members list names them: a person's line is headed with who sent it.
  const people = new Map(
    (group.data?.people ?? []).map((person) => [
      person.userId,
      person.name || person.email,
    ]),
  );
  const messages = group.data?.messages ?? [];
  const live = useSharedTurnStreams(channelId, shared ? messages : NO_LINES);
  streamed.current = live.streamed;
  // Who else is typing, and saying so as the person types: a shared conversation only.
  const sayTyping = useSayTyping(channelId);
  // What a message naming nobody does, said in the empty transcript.
  const whenNobodyNamed = whenNobodyNamedOf(
    useQuery({ ...channelQueryOptions(channelId), enabled: shared }).data
      ?.whenNobodyNamed,
  );
  const typing = typingLine(useWhoIsTyping(channelId, me?.id));
  const working = messages.some(
    (message) => message.status === "running" || message.status === "queued",
  );
  // A Bot waiting for an answer has asked for something: read what it waits for until it shows.
  const waitsLive =
    working || messages.some((message) => message.status === "waiting");

  const inbox = useQuery(approvalQueueOptions());
  const question = groupQuestion(inbox.data, channelId);
  // The Bot whose conversation it is: for a hand-off, the one that handed the work on.
  const askerId = question?.conversationBotId ?? question?.botId;
  const asker = useQuery(agentListQueryOptions()).data?.find(
    (bot) => bot.id === askerId,
  );
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const answerTo = async (text: string, asked: WaitingQuestion) => {
    await answer.mutateAsync({ id: asked.id, response: text });
    // The answer is in the transcript now, and the Bot's turn on it is queued.
    await queryClient.invalidateQueries({
      queryKey: groupKeys.detail(channelId),
    });
  };
  /*
   * The inbox is read again on the server's word that it changed, and a Bot that asks ends its turn
   * on the question. Read again the moment the Bots stop too, so the question is above the composer
   * when the reply that asks it is, whichever arrives first.
   */
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working)
      void queryClient.invalidateQueries({
        queryKey: approvalQueueOptions().queryKey,
      });
    wasWorking.current = working;
  }, [working, queryClient]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  // Once per mount, which is once per channel: the route keys `GroupChat` on its channel id.
  const landed = useRef(false);
  const newest = messages.at(-1);
  const newestIsMine = newest !== undefined && newest.ownerUserId === me?.id;
  const lastKey = `${messages.length}:${newest?.status ?? ""}`;
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null || lastKey === "0:") return;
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
  }, [lastKey, newestIsMine]);

  if (group.isPending)
    return (
      <div className={cn("py-6", transcriptColumn)}>
        <RestoringTranscript />
      </div>
    );
  // Only when nothing ever loaded: a refetch that fails keeps the conversation on screen.
  /*
   * A conversation the server no longer finds for this person (they were taken out of a shared one,
   * or it went away) is not kept on screen from what was read before: it is gone for them.
   */
  const gone = group.error instanceof ClientError && group.error.status === 404;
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        // The scrollbar a conversation with one Bot draws (`MessageScroller`): thin, and its room
        // kept while nothing scrolls, so where scrollbars take room the column sits where that
        // conversation's does and does not shift when the lines first overflow.
        className="min-h-0 flex-1 scrollbar-thin scrollbar-gutter-stable overflow-y-auto"
        onScroll={(event) => {
          atBottom.current = isNearBottom(event.currentTarget);
        }}
        ref={viewportRef}
      >
        {/*
         * The transcript's column and the composer's below are a conversation with one Bot's
         * (`conversation-columns.tsx`), so a group keeps its side margin on a phone too.
         */}
        <div
          className={cn("flex flex-col gap-5 py-6", transcriptColumn)}
          data-transcript-column
        >
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {shared
                ? emptySharedSentence(whenNobodyNamed)
                : `Say something to ${bots.map((bot) => bot.name).join(" and ")}. Every Bot answers in turn; start with @Name to ask just one.`}
            </p>
          ) : null}
          {messages.map((message) =>
            shared && message.agentId ? (
              <SharedBotLine
                key={message.id}
                message={message}
                name={names.get(message.agentId) ?? "A Bot no longer here"}
                askedBy={
                  message.ownerUserId === me?.id
                    ? "you"
                    : people.get(message.ownerUserId) || "someone who left"
                }
                stoppedBy={
                  message.stoppedBy === undefined
                    ? undefined
                    : message.stoppedBy === me?.id
                      ? "you"
                      : people.get(message.stoppedBy) || "someone who left"
                }
                mine={message.ownerUserId === me?.id}
                live={live.replies.get(message.id)}
                onStop={() => stop.mutate(message.id)}
                stopping={stop.isPending && stop.variables === message.id}
              />
            ) : (
              <GroupLine
                key={message.id}
                message={message}
                name={
                  message.agentId
                    ? (names.get(message.agentId) ?? "A Bot no longer here")
                    : message.ownerUserId === me?.id
                      ? "You"
                      : // A message whose sender deleted their account stays, with no sender: a deleted user's.
                        !message.ownerUserId ||
                          isDeletedUser(message.ownerUserId)
                        ? DELETED_USER
                        : // Only the people still in it are named: someone taken out is no longer the reader's to see.
                          people.get(message.ownerUserId) || "Someone who left"
                }
                answeredBy={
                  message.answeredBy
                    ? (names.get(message.answeredBy) ?? "another Bot")
                    : undefined
                }
                mine={message.ownerUserId === me?.id}
              />
            ),
          )}
          {/*
           * A person's message the server has taken and no Bot has started on yet. Each Bot's line
           * says "Thinking" once its run starts, but the page only learns that on its next read, up
           * to a second and a half later: a first message sat alone under the box for that long,
           * and read as broken. Which Bot goes first is the server's to say, so the line names none.
           */}
          {awaitingFirstReply(group.data, Date.now(), shared) ? (
            <p
              className="tool-line-running text-sm text-muted-foreground"
              role="status"
            >
              Thinking
            </p>
          ) : null}
        </div>
      </div>
      {/* The same column and the same compact composer as a conversation with one Bot. */}
      <ComposerColumn>
        {send.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {failureSaid(send.error)}
          </p>
        ) : null}
        {answer.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {failureSaid(answer.error)}
          </p>
        ) : null}
        {/* A reply that had already ended is not a failure: the mutation takes that answer as done. */}
        {stop.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {failureSaid(stop.error)}
          </p>
        ) : null}
        {/* In a shared conversation anyone answers what a Bot waits for, on its card. */}
        {shared ? (
          <div className="mx-5 mb-2">
            <SharedWaits
              bots={bots}
              channelId={channelId}
              live={waitsLive}
              people={group.data?.people ?? []}
            />
          </div>
        ) : null}
        {/* The same drawer a conversation with one Bot draws its question in. */}
        {question && !shared ? (
          <div
            className="mx-5 -mb-4 rounded-t-2xl border border-border border-b-0 bg-muted pb-4"
            data-slot="composer-drawer"
          >
            <QuestionNotice
              avatarSeed={asker?.avatarSeed || (askerId ?? question.id)}
              botName={
                (askerId && names.get(askerId)) || asker?.name || "A Bot"
              }
              onAnswered={(text) => answerTo(text, question)}
              question={question}
            />
          </div>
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
        <Composer
          agents={toAgentOptions(bots)}
          className="relative mt-auto w-full"
          commands={[]}
          compact
          disabled={bots.length === 0}
          // In a shared conversation others keep talking while a Bot works: only a send in flight waits.
          pending={send.isPending || answer.isPending || (!shared && working)}
          autoFocus
          draftKey={`conversation:${channelId}`}
          // While it waits, what is sent next answers it (below), and the box says so.
          {...(question && !shared ? ANSWER_PROMPT : {})}
          severalAgents={shared}
          {...(shared ? { onTyping: sayTyping } : {})}
          onSubmit={async (draft) => {
            if (!draft.text) return;
            if (
              question &&
              answersQuestion(shared, { asker: askerId }, draft)
            ) {
              await answerTo(draft.text, question);
              return;
            }
            await send.mutateAsync(sendInputOf(shared, newId(), draft));
          }}
        />
      </ComposerColumn>
    </div>
  );
}

/**
 * What a message sends. In a shared conversation every Bot the person named with a chip, in the
 * order written, and none for a message with no chip, whatever its text says; in a group, the one
 * Bot named, as always.
 */
export function sendInputOf(
  shared: boolean,
  id: string,
  draft: { text: string; agentId: string | null; agentIds?: string[] },
): { id: string; text: string; agentId: string | null; agentIds?: string[] } {
  if (!shared) return { id, text: draft.text, agentId: draft.agentId };
  return {
    id,
    text: draft.text,
    agentId: null,
    ...(draft.agentIds?.length ? { agentIds: draft.agentIds } : {}),
  };
}

/**
 * Whether what was typed answers the Bot's open question. In a group, a message that names no other
 * Bot does. In a shared conversation never: with several people talking the next line is often not
 * the answer, so a question is answered on its card.
 */
export function answersQuestion(
  shared: boolean,
  question: { asker: string | undefined } | undefined,
  draft: { agentId: string | null },
): boolean {
  if (shared || !question) return false;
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

/** One attributed line: a person's bubble, and a Bot's named reply on the left. */
/**
 * A Bot's line in a shared conversation: whose turn it is, and what anyone in it can do about it.
 * Waiting for its Bot, its asker can cancel it; running or waiting for an answer, anyone can stop
 * it; stopped, it keeps its words and says who stopped it.
 */
function SharedBotLine({
  message,
  name,
  askedBy,
  stoppedBy,
  mine,
  live,
  onStop,
  stopping,
}: {
  message: GroupMessage;
  name: string;
  askedBy: string;
  stoppedBy?: string;
  mine: boolean;
  /** Its run as it streams, while it is followed live (useSharedTurnStreams). */
  live?: RunReply;
  onStop: () => void;
  stopping: boolean;
}) {
  const agentId = message.agentId ?? "";
  const running = message.status === "running";
  // Running and followed, the stream's words: from the run's own start, so they outgrow the saved
  // ones. While the stream is down the refresh may bring more: the longer of the two is drawn.
  const streamText = running ? (live?.text ?? "") : "";
  const text =
    streamText && streamText.length >= message.text.length
      ? streamText
      : message.text;
  const savedSteps = message.steps ?? [];
  const tools = toolsOf(
    message.id,
    running && live && live.steps.length >= Math.max(savedSteps.length, 1)
      ? live.steps
      : savedSteps,
  );
  const control =
    message.status === "queued"
      ? mine
        ? "Cancel"
        : null
      : message.status === "running" || message.status === "waiting"
        ? "Stop"
        : null;
  return (
    <MessageRow align="start" data-speaker={agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[agentId]} size={24} />
      </div>
      <MessageContent>
        <MessageHeader className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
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
        </MessageHeader>
        {message.status === "queued" ? (
          <p className="text-sm text-muted-foreground" role="status">
            Waiting for its turn
          </p>
        ) : running && !text && !tools ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            Thinking
          </p>
        ) : message.status === "waiting" ? (
          <p className="text-sm text-muted-foreground" role="status">
            {message.reason ?? "Waiting for an answer."}
          </p>
        ) : message.status === "failed" ? (
          <p className="text-sm text-destructive" role="alert">
            {message.text || "This Bot couldn't answer."}
          </p>
        ) : (
          <>
            {tools ? <ToolActivity active={running} group={tools} /> : null}
            {text ? (
              <Bubble
                align="start"
                aria-busy={running}
                variant="ghost"
                className="w-full"
              >
                <BubbleContent className="w-full">
                  <BotMarkdown
                    components={markdownComponents}
                    files={message.files}
                    plugins={markdownPlugins}
                    remarkPlugins={replyRemarkPlugins}
                  >
                    {text}
                  </BotMarkdown>
                </BubbleContent>
              </Bubble>
            ) : null}
            {message.status === "stopped" && stoppedBy ? (
              <p className="text-xs text-muted-foreground">
                Stopped by {stoppedBy}.
              </p>
            ) : null}
          </>
        )}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * A shared line's tools as the one-to-one transcript draws a turn's tools (`ToolActivity`): the run's
 * steps while it streams, each done once its result came; the saved names once the turn is over.
 */
function toolsOf(
  messageId: string,
  steps: readonly { name: string; id?: string; done?: boolean }[],
): ToolGroup | null {
  if (steps.length === 0) return null;
  return {
    kind: "tools",
    id: `${messageId}:tools`,
    steps: steps.map((step, at) => {
      const id = step.id ?? `${messageId}:tool:${at}`;
      return {
        kind: "tool" as const,
        id,
        toolCall: {
          id,
          type: "function" as const,
          function: { name: step.name, arguments: "{}" },
        },
        // A saved step is over; a streamed one is over once its result came.
        ...(step.done === false ? {} : { result: "" }),
      };
    }),
  };
}

function GroupLine({
  message,
  name,
  answeredBy,
  mine,
}: {
  message: GroupMessage;
  name: string;
  answeredBy?: string;
  mine: boolean;
}) {
  if (message.agentId === null)
    return (
      <MessageRow align={mine ? "end" : "start"}>
        <MessageContent>
          {mine ? null : (
            <MessageHeader className="text-xs font-medium text-muted-foreground">
              {name}
            </MessageHeader>
          )}
          <Bubble align={mine ? "end" : "start"} variant="muted">
            <BubbleContent>
              <span className="whitespace-pre-wrap">{message.text}</span>
            </BubbleContent>
          </Bubble>
        </MessageContent>
      </MessageRow>
    );
  return (
    <MessageRow align="start" data-speaker={message.agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[message.agentId]} size={24} />
      </div>
      <MessageContent>
        <MessageHeader className="text-xs font-medium text-muted-foreground">
          {name}
          {answeredBy ? ` · answer from ${answeredBy}` : null}
        </MessageHeader>
        {(message.status === "running" || message.status === "queued") &&
        !message.text ? (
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
            {message.text || "This Bot couldn't answer."}
          </p>
        ) : (
          <>
            <Bubble
              align="start"
              aria-busy={message.status === "running"}
              variant="ghost"
              className="w-full"
            >
              <BubbleContent className="w-full">
                <BotMarkdown
                  components={markdownComponents}
                  files={message.files}
                  plugins={markdownPlugins}
                  remarkPlugins={replyRemarkPlugins}
                >
                  {message.text}
                </BotMarkdown>
              </BubbleContent>
            </Bubble>
            {/*
             * The files the Bot sent from its computer with this reply, each as the card a
             * conversation of its own draws, under its words: the reply is all a group keeps of a
             * turn, so without them the file was a name in the words and nothing to open. A picture
             * is the picture card, as a picture a Bot makes is in a conversation of its own.
             */}
            {message.files?.map((file) =>
              file.mimeType.toLowerCase().startsWith("image/") ? (
                <PictureFileCard file={file} key={file.attachmentId} />
              ) : (
                <SentFileCard file={file} key={file.attachmentId} />
              ),
            )}
          </>
        )}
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
