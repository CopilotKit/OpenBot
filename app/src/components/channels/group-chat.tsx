import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import {
  ANSWER_PROMPT,
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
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
import {
  awaitingFirstReply,
  type GroupMessage,
  groupKeys,
  groupQueryOptions,
  loadOlderGroupLinesMutationOptions,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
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

export function GroupChat({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const group = useQuery(groupQueryOptions(channelId));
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
          },
        ]
      : read;
  const working = read.some(
    (message) => message.status === "running" || message.status === "queued",
  );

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
  /*
   * OLDER LINES AS THE PERSON SCROLLS BACK. A group opens with its newest page (`GROUP_PAGE`); near
   * the top, the page before is read and put in above, and the reader is kept on the line they were
   * reading: the view moves down by exactly what went in above it. Also when the first page doesn't
   * fill the view, so a short screen never shows a top with nothing to scroll to.
   */
  const olderLines = useMutation(
    loadOlderGroupLinesMutationOptions(queryClient, channelId),
  );
  const olderCursor = group.data?.olderCursor ?? null;
  const prepending = useRef<{ height: number; top: number } | null>(null);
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
    prepending.current = {
      height: element.scrollHeight,
      top: element.scrollTop,
    };
    olderLines.mutate(undefined, {
      // Once the page is drawn, or there was none to draw: nothing is held in place after that.
      onSettled: () =>
        requestAnimationFrame(() => {
          prepending.current = null;
        }),
    });
  };
  const readOlderRef = useRef(readOlderNearTop);
  readOlderRef.current = readOlderNearTop;
  const oldestId = messages[0]?.id;
  useLayoutEffect(() => {
    const element = viewportRef.current;
    const before = prepending.current;
    if (element === null || before === null || oldestId === undefined) return;
    prepending.current = null;
    element.scrollTop = before.top + (element.scrollHeight - before.height);
  }, [oldestId]);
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
  if (group.data === undefined)
    return (
      <div
        className={cn("flex flex-col items-start gap-3 py-8", transcriptColumn)}
        role="alert"
      >
        <p className="text-sm text-destructive">
          {loadFailure(
            group.error,
            "Couldn't load this conversation. Try again.",
          )}
        </p>
        <Button
          disabled={group.isFetching}
          onClick={() => void group.refetch()}
          size="sm"
          variant="outline"
        >
          {group.isFetching ? "Retrying…" : "Retry"}
        </Button>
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
          /*
           * While a page is on its way, where the reader is now is what is held when it lands: a
           * scroll carries on after the read began (WebKit keeps a wheel's going), and the place
           * taken then put the reader most of a screen away from where they had come to rest.
           */
          if (prepending.current && olderLines.isPending)
            prepending.current = {
              height: event.currentTarget.scrollHeight,
              top: event.currentTarget.scrollTop,
            };
          readOlderNearTop();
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
          {olderCursor !== null ? (
            <div
              className="flex h-8 items-center justify-center gap-1 text-muted-foreground text-sm"
              data-older-messages={
                olderLines.isError
                  ? "failed"
                  : olderLines.isPending
                    ? "reading"
                    : "more"
              }
              role="status"
            >
              {olderLines.isError ? (
                <>
                  <span>Couldn’t load earlier messages.</span>
                  <Button
                    onClick={() => {
                      olderLines.reset();
                      const element = viewportRef.current;
                      if (element)
                        prepending.current = {
                          height: element.scrollHeight,
                          top: element.scrollTop,
                        };
                      olderLines.mutate();
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Try again
                  </Button>
                </>
              ) : olderLines.isPending ? (
                <span className="tool-line-running">
                  Loading earlier messages…
                </span>
              ) : null}
            </div>
          ) : null}
          {messages.length === 0 && olderCursor === null ? (
            <p className="text-sm text-muted-foreground">
              Say something to {bots.map((bot) => bot.name).join(" and ")}.
              Every Bot answers in turn; start with @Name to ask just one.
            </p>
          ) : null}
          {messages.map((message, index) => (
            <Fragment key={message.id}>
              {/*
               * The day the lines under it were said on, when the day changes: a conversation read
               * over days reads as one run without that, and the reader cannot tell where one
               * working session ends and the next begins.
               */}
              {opensNewDay(
                messages[index - 1]?.createdAt,
                message.createdAt,
              ) ? (
                <GroupDayDivider at={message.createdAt} />
              ) : null}
              <GroupLine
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
            </Fragment>
          ))}
          {/*
           * A person's message the server has taken and no Bot has started on yet. Each Bot's line
           * says "Thinking" once its run starts, but the page only learns that on its next read, up
           * to a second and a half later: a first message sat alone under the box for that long,
           * and read as broken. Which Bot goes first is the server's to say, so the line names none.
           */}
          {sending !== undefined || awaitingFirstReply(group.data) ? (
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
        {/* The same drawer a conversation with one Bot draws its question in. */}
        {question ? (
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
        <Composer
          agents={toAgentOptions(bots)}
          className="relative mt-auto w-full"
          commands={[]}
          compact
          disabled={bots.length === 0}
          pending={send.isPending || answer.isPending || working}
          autoFocus
          draftKey={`conversation:${channelId}`}
          // While it waits, what is sent next answers it (below), and the box says so.
          {...(question ? ANSWER_PROMPT : {})}
          onSubmit={async (draft) => {
            if (!draft.text) return;
            if (question && (!draft.agentId || draft.agentId === askerId)) {
              await answerTo(draft.text, question);
              return;
            }
            await send.mutateAsync({
              id: newId(),
              text: draft.text,
              agentId: draft.agentId,
            });
          }}
        />
      </ComposerColumn>
    </div>
  );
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

/** The clock time of a line, on the reader's own clock and in their own language. */
const messageTime = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

/**
 * When a line was said, on the reader's own clock.
 *
 * The server keeps the time for every line (`createdAt` on the API's message), and the transcript
 * draws it under the line: a reader who comes back to a long conversation can see whether a reply
 * came seconds or days after the question, and line a reply up against the audit trail.
 *
 * A line with no time keeps none: the server answers null where the time was not kept, and a
 * missing time is drawn as nothing rather than as a wrong one.
 */
function GroupMessageTime({ createdAt }: { createdAt: string }) {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time
      className="text-xs text-muted-foreground tabular-nums"
      data-slot="message-time"
      dateTime={createdAt}
      title={date.toLocaleString()}
    >
      {messageTime.format(date)}
    </time>
  );
}

/**
 * The day a line was said on, in the reader's own words: "Today", "Yesterday", or the date.
 *
 * Exported so it can be checked without mounting anything.
 */
export function dayLabel(at: string, now: number = Date.now()): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * Whether a line opens a new day in the transcript, and so needs a divider saying so.
 *
 * A line whose day differs from the line before it opens a new day. The first line of a
 * conversation opens one only when it is not today's: a conversation opened today needs no
 * divider, but one read the next morning does, or the reader cannot tell how old the lines are.
 *
 * Exported so it can be checked without mounting anything.
 */
export function opensNewDay(
  previous: string | undefined,
  next: string,
  now: number = Date.now(),
): boolean {
  const date = new Date(next);
  if (!Number.isFinite(date.getTime())) return false;
  if (previous === undefined)
    return date.toDateString() !== new Date(now).toDateString();
  const before = new Date(previous);
  if (!Number.isFinite(before.getTime())) return true;
  return before.toDateString() !== date.toDateString();
}

/** The divider that says which day the lines under it were said on. */
function GroupDayDivider({ at }: { at: string }) {
  return (
    <div
      className="flex items-center gap-3 text-xs font-medium text-muted-foreground"
      data-slot="group-day-divider"
    >
      <span>{dayLabel(at)}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** One attributed line: a person's bubble, and a Bot's named reply on the left. */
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
          <GroupMessageTime createdAt={message.createdAt} />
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
            {message.text ||
              "This Bot couldn't answer. Send your message again."}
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
        <GroupMessageTime createdAt={message.createdAt} />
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
