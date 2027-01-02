import {
  readTurnOrigin,
  TURN_ORIGIN_ACTIVITY,
  type TurnOrigin,
} from "@openbot/shared/turn-origin";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconActivity, IconAlertTriangle } from "@/components/icons";
import {
  CONTEXT_BUTTON,
  CONTEXT_LINE,
} from "@/components/shared-conversation/people-look";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { failureSaid } from "@/lib/load-failure";
import {
  BotMarkdown,
  REPLY_TYPESET_CLASS,
  replyMarkdownComponents,
} from "@/lib/markdown";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { resolveSuggestionMutationOptions } from "@/lib/proactive";
import { tryTaskAgainMutationOptions } from "@/lib/tasks/mutations";
import { senderBotId } from "@/lib/tasks/opened-by";
import {
  type BotTask,
  canTryAgain,
  failureSentence,
  stoppedByYou,
  TASK_FAILED_LABEL,
  taskListQueryOptions,
} from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { SENT_BUBBLE, SentByBot } from "./message-tools";

/**
 * A FINDING'S WORK, AS THE NEW DESIGN OPENS IT (its `fix` scene): the subthread Work on it made for
 * something a Bot found, or the one the person's reply on the finding's page started. What the server
 * keeps at the top of that subthread is the app's own line naming the item (`shared/turn-origin.ts`,
 * kind `item`); this draws it the way the design draws a finding's subthread:
 *
 * - "Found by a proactive check", the design's context line, leading to the Bot's proactive checks;
 * - the finding's words, as its Bot's message;
 * - what the Bot was asked: Work on it is the Bot's own ask, the design's message "sent by {Bot}"
 *   (`SentByBot`), in the item's words (its title, as the server sends the Bot the item); a reply the
 *   person wrote on the finding's page is their own message on the right.
 *
 * The Bot's answer follows as the transcript's next row, its own message in the thread. The finding is
 * read again by its id; until it arrives, its title stands in, and nothing is guessed.
 */
export function FindingOrigin({
  origin,
}: {
  origin: Extract<TurnOrigin, { kind: "item" }>;
}) {
  const item = useQuery(checkInItemQueryOptions(origin.itemId)).data;
  const roster = useQuery(agentListQueryOptions()).data;
  const listed = useListedBot();
  // The Bot that works on it sends its ask (`openedBy`); until the finding is read, nobody is named.
  const botId = item ? senderBotId({ origin, item }) : null;
  const bot = botId ? roster?.find((one) => one.id === botId) : undefined;
  const ownName =
    bot?.name ??
    (botId ? item?.originBots?.find((one) => one.id === botId)?.name : null) ??
    "your Bot";
  // The coordinator's Bot is drawn as the checks across Bots, never as a Bot (the rule every list reads).
  const name = botId ? listed.from(botId, ownName) : ownName;
  const reply = origin.reply?.trim() ? origin.reply : undefined;
  return (
    <div
      className="flex w-full min-w-0 flex-col"
      data-kind="item"
      data-slot="turn-origin"
    >
      <div className={CONTEXT_LINE} data-slot="finding-context-line">
        {item ? (
          <FoundBy botId={item.botId} shows={listed.shows(item.botId)} />
        ) : (
          <span className={CONTEXT_BUTTON}>
            <IconActivity aria-hidden />
            {FOUND_BY}
          </span>
        )}
      </div>
      {item?.detail ? (
        <div
          className="text-(length:--text-conversation)/(--text-conversation--line-height) w-full"
          data-slot="finding-words"
        >
          <BotMarkdown
            className={REPLY_TYPESET_CLASS}
            components={replyMarkdownComponents}
          >
            {item.detail}
          </BotMarkdown>
        </div>
      ) : null}
      <div className="mt-9 flex w-full justify-end phone:mt-[27px]">
        {reply ? (
          <p
            className={cn(
              SENT_BUBBLE.wrap,
              SENT_BUBBLE.content,
              "text-(length:--text-conversation)/(--text-conversation--line-height) whitespace-pre-wrap",
            )}
            data-slot="turn-origin-reply"
          >
            {reply}
          </p>
        ) : (
          <SentByBot
            bot={{
              name,
              seed: bot?.avatarSeed ?? null,
              finish: bot?.finish ?? null,
            }}
          >
            {item?.title ?? origin.title}
          </SentByBot>
        )}
      </div>
    </div>
  );
}

/** Whether a transcript holds the app's line naming a finding (`shared/turn-origin.ts`, kind `item`). */
export function holdsFindingLine(
  messages: readonly { activityType?: string; content?: unknown }[],
): boolean {
  return messages.some(
    (message) =>
      message.activityType === TURN_ORIGIN_ACTIVITY &&
      readTurnOrigin(message.content)?.kind === "item",
  );
}

/**
 * The Work on it task whose conversation this is, from the person's task list (the server's own
 * link from the task to its finding, `suggestionId`), or null: not one, not read yet, or off the list.
 */
export function useFindingTask(
  channelId: string,
  enabled: boolean,
): BotTask | null {
  return (
    useQuery({
      ...taskListQueryOptions(),
      enabled,
      select: (tasks) =>
        tasks.find(
          (task) =>
            task.channelId === channelId &&
            task.origin === "check_in" &&
            task.suggestionId !== null,
        ) ?? null,
    }).data ?? null
  );
}

/**
 * What a finding's subthread draws of its task, once its history is read (`subthread`: the
 * conversation is a subthread in the new design):
 * - `head`, what heads the transcript when the turn never named the finding (`FindingHead`), or null:
 *   not a finding's, or the line is there already;
 * - `failure`, where the line is there, the task's Couldn't finish with Try again (`FindingFailure`),
 *   over the box. A turn the worker ran failed where the browser never heard it, so nothing else here
 *   says so (seen in real use: a run refused with a 400 left the subthread as if still to come).
 */
export function useFindingHead(
  channelId: string,
  messages: readonly TranscriptLine[],
  subthread: boolean,
  historyLoading: boolean,
): {
  head: ReactNode;
  /**
   * The finding's Couldn't finish, where its work failed. ONE FAILURE, ONE NOTICE: while this is
   * drawn it is the failure's only notice, and the transcript draws none of its own for the
   * finding's ask (`asks`) or its turn's end (`withOneFailureNotice`).
   */
  failure: ReactNode;
  /** Whether a Couldn't finish is drawn, here or in `head`: then it is the failure's only notice. */
  failed: boolean;
  /** The lines that asked the Bot to work on the finding (`shared/turn-origin.ts`, kind `item`). */
  asks: ReadonlySet<string>;
  /** Whether the latest turn is the finding's: nothing the person sent since its last ask. */
  lastAsked: boolean;
  /**
   * Work on it once more, where the item's own turn failed and the item is back on the lists:
   * what the failed turn's row offers as Try again (`onSendUnsent`), in place of a new conversation.
   */
  tryAgain: (() => void) | null;
} {
  const named = holdsFindingLine(messages);
  const ready = subthread && !historyLoading;
  const task = useFindingTask(channelId, ready);
  // Where it became no task: the item the line names, whose own failed work it may carry.
  const itemId = findingItemId(messages);
  const item = useQuery({
    ...checkInItemQueryOptions(itemId ?? ""),
    enabled: ready && itemId !== null && !task,
  }).data;
  const work = useMutation(resolveSuggestionMutationOptions(queryClient));
  const said = findingAsks(messages);
  const none = {
    head: null,
    failure: null,
    failed: false,
    ...said,
    tryAgain: null,
  };
  if (!ready) return none;
  if (task)
    return named
      ? {
          head: null,
          failure: <FindingFailure className="mb-2" task={task} />,
          failed: findingFailed(task),
          ...said,
          tryAgain: null,
        }
      : {
          // Its Couldn't finish is drawn in the head (`FindingHead`).
          head: <FindingHead task={task} />,
          failure: null,
          failed: findingFailed(task),
          ...said,
          tryAgain: null,
        };
  const failed =
    item?.status === "open" && item.workFailure?.conversationId === channelId
      ? item.workFailure
      : null;
  if (!item || !failed) return none;
  const run = () => work.mutate({ id: item.id, action: "start" });
  return {
    head: null,
    failed: true,
    ...said,
    failure: (
      <ItemWorkFailure
        className="mb-2"
        failure={failed}
        tryAgain={{ pending: work.isPending, error: work.error, run }}
      />
    ),
    tryAgain: run,
  };
}

/**
 * ONE FAILURE, ONE NOTICE. People met this: a finding's work refused by its provider
 * showed its Couldn't finish with Try again over the box, and the transcript's own notice under the
 * ask as well, with New conversation: two notices for one failure, offering two ways on. Where the
 * finding says Couldn't finish (`failed`), that is the failure's only notice: the transcript draws
 * none under the finding's asks, nor for the turn's end while that turn is the finding's
 * (`lastAsked`). Anything the person sent after it that fails keeps its own notice, as Claude and
 * ChatGPT keep one error per failed reply.
 */
export function withOneFailureNotice<E>(
  finding: { failed: boolean; asks: ReadonlySet<string>; lastAsked: boolean },
  ending: E | null,
  refusals: ReadonlyMap<string, string>,
): { ending: E | null; refusals: ReadonlyMap<string, string> } {
  if (!finding.failed) return { ending, refusals };
  const endingDrawn = finding.lastAsked ? null : ending;
  if (![...refusals.keys()].some((id) => finding.asks.has(id)))
    return { ending: endingDrawn, refusals };
  return {
    ending: endingDrawn,
    refusals: new Map([...refusals].filter(([id]) => !finding.asks.has(id))),
  };
}

/** Whether a finding's task shows Couldn't finish: as `FindingFailure` decides it. */
function findingFailed(task: BotTask): boolean {
  return task.status === "failed" && !stoppedByYou(task);
}

/**
 * The ids of the lines that asked the Bot to work on a finding (kind `item`), and whether the latest
 * turn is one of them: nothing the person sent since, so the transcript's ending is the finding's.
 */
function findingAsks(messages: readonly TranscriptLine[]): {
  asks: ReadonlySet<string>;
  lastAsked: boolean;
} {
  const asks = new Set<string>();
  let lastAsked = false;
  for (const message of messages) {
    if (
      message.id !== undefined &&
      message.activityType === TURN_ORIGIN_ACTIVITY &&
      readTurnOrigin(message.content)?.kind === "item"
    ) {
      asks.add(message.id);
      lastAsked = true;
    } else if (message.role === "user") lastAsked = false;
  }
  return { asks, lastAsked };
}

/** A transcript's line, as much of it as the finding reads. */
type TranscriptLine = {
  id?: string;
  role?: string;
  activityType?: string;
  content?: unknown;
};

/** The item a transcript's line names (`shared/turn-origin.ts`, kind `item`), or null. */
function findingItemId(
  messages: readonly { activityType?: string; content?: unknown }[],
): string | null {
  for (const message of messages) {
    if (message.activityType !== TURN_ORIGIN_ACTIVITY) continue;
    const origin = readTurnOrigin(message.content);
    if (origin?.kind === "item") return origin.itemId;
  }
  return null;
}

/**
 * A FINDING'S SUBTHREAD WHOSE TURN NEVER SAID WHAT IT IS ABOUT. The line naming the finding is written
 * when its turn starts; a turn that never started (the worker never ran it, it failed before it began,
 * or a staging seed from before 1 Jan 2027 marked it finished unrun) leaves none, and the subthread
 * opened as an empty new subthread with the Bot's starter (seen in real use). Drawn from the task's own
 * link to its finding instead, as the design opens the subthread: Found by, the finding's words, what
 * the Bot was asked. A turn that couldn't finish says so, with Try again (retryTask) where asking again
 * can change how it ends.
 */
export function FindingHead({ task }: { task: BotTask }) {
  if (!task.suggestionId) return null;
  return (
    <div className="flex w-full min-w-0 flex-col" data-slot="finding-head">
      <FindingOrigin
        origin={{ kind: "item", itemId: task.suggestionId, title: task.title }}
      />
      <FindingFailure className="mt-6" task={task} />
    </div>
  );
}

/**
 * A FINDING'S TASK THAT COULDN'T FINISH, read from the task itself: "Couldn't finish", why, and Try
 * again (retryTask) where asking again can change how it ends. The same alert on the finding's page
 * and in its subthread, so the two never say different things. Nothing for a task still going, done,
 * or stopped by the person (their own choice, never a failure).
 */
export function FindingFailure({
  task,
  className,
}: {
  task: BotTask;
  className?: string;
}) {
  const retry = useMutation(tryTaskAgainMutationOptions(queryClient));
  if (!findingFailed(task)) return null;
  return (
    <WorkFailure
      className={className}
      reason={task.failure}
      {...(canTryAgain(task)
        ? {
            tryAgain: {
              pending: retry.isPending,
              error: retry.error,
              run: () => retry.mutate(task.id),
            },
          }
        : {})}
    />
  );
}

/**
 * A FINDING'S WORK THAT COULDN'T FINISH, where it became no task: the turn Work on it started in the
 * item's own conversation failed, and the server put the item back on the person's lists with why
 * (`workFailure`). The same alert as a task's (`FindingFailure`), on the finding's page and in its
 * subthread. Try again is Work on it once more, which starts the turn again in that conversation.
 */
export function ItemWorkFailure({
  failure,
  className,
  tryAgain,
}: {
  failure: NonNullable<CheckInItem["workFailure"]>;
  className?: string;
  tryAgain: { pending: boolean; error: Error | null; run: () => void };
}) {
  return (
    <WorkFailure
      className={className}
      reason={failure.reason}
      tryAgain={tryAgain}
    />
  );
}

/** "Couldn't finish", why, and Try again: what every finding's failed work says, in one look. */
function WorkFailure({
  reason,
  className,
  tryAgain,
}: {
  reason: string | null | undefined;
  className?: string | undefined;
  tryAgain?: { pending: boolean; error: Error | null; run: () => void };
}) {
  return (
    <Alert
      className={cn("w-full", className)}
      data-slot="finding-turn-failed"
      variant="warning"
    >
      <IconAlertTriangle />
      <AlertTitle>{TASK_FAILED_LABEL}</AlertTitle>
      {reason ? (
        <AlertDescription className="[overflow-wrap:anywhere]">
          {failureSentence(reason)}
        </AlertDescription>
      ) : null}
      {tryAgain?.error ? (
        <p className="col-start-2 text-sm" role="alert">
          {failureSaid(tryAgain.error)}
        </p>
      ) : null}
      {tryAgain ? (
        <div className="col-start-2 mt-2">
          <Button
            disabled={tryAgain.pending}
            onClick={() => {
              // A run the person pays for: while Bots can't run, the dialog says why instead.
              if (stopIfNeedsCard()) return;
              tryAgain.run();
            }}
            size="sm"
          >
            {tryAgain.pending ? "Starting…" : "Try again"}
          </Button>
        </div>
      ) : null}
    </Alert>
  );
}

/**
 * A finding's source line, the design's context line (its `enrich`), the same for every finding: a
 * Bot's, and one the checks across Bots found. Who it is from is said apart ("sent by {Bot}", or
 * Checks across Bots, `CHECKS_SAID.from`); "Run by your checks across Bots" is only ever the line in
 * place of the message box while they drive a subthread (`CHECKS_SAID.driving`), never a source.
 */
export const FOUND_BY = "Found by a proactive check";

/** The context line's one control: to the Bot's proactive checks, or the checks across Bots. */
function FoundBy({ botId, shows }: { botId: string; shows: boolean }) {
  const words = (
    <>
      <IconActivity aria-hidden />
      {FOUND_BY}
    </>
  );
  return shows ? (
    <Link
      className={CONTEXT_BUTTON}
      params={{ agentId: botId }}
      to="/bots/$agentId/proactivity"
    >
      {words}
    </Link>
  ) : (
    <Link className={CONTEXT_BUTTON} to="/settings/notifications/checks">
      {words}
    </Link>
  );
}
