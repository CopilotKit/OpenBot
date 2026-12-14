import type { Message } from "@ag-ui/core";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import {
  ANSWERED_DIRECTLY,
  type SubagentLimit,
} from "@openbot/shared/subagent";
import type {
  SubtaskEnding,
  SubtaskEndingKind,
} from "@openbot/shared/subtask-ending";
import { humanise, readToolName } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { IconChevronRight } from "@/components/icons";
import { withOlderPage } from "@/lib/copilot/thread-messages";
import {
  readEarlierSubagentSteps,
  subagentStepsQueryOptions,
} from "@/lib/subagents/queries";
import { toVisibleChatItems, type VisibleChatItem } from "./chat-messages";
import {
  foldRereads,
  type StepDetails,
  StepIcon,
  StepOutput,
  StepRow,
  stepDetails,
  stepOpens,
} from "./tool-activity";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** How often a closed subtask's line reads its thread while it works. */
export const SUBTASK_LINE_EVERY_MS = 5_000;

/**
 * A piece of work a Bot gave to a subagent, as one step of the line its turn's work folds into.
 *
 * A subagent is the same Bot run again on one part of the work, in a thread of its own, so its steps
 * are not in this conversation at all. This row is where the person finds them: one line saying it
 * was a subtask, what it was asked and how it ended, which opens to the task, its answer and each
 * step it took, read from its own thread.
 *
 * IT USED TO BE A CARD. Task, status badge, a clamped answer and a disclosure for its steps, drawn
 * on its own between the question and the answer. A Bot that started three subtasks beside a search
 * drew five boxes for one question, and one that stopped before an approval wore a "Needs your
 * approval" badge with nothing to press while the Bot went on working. Now it is one more thing the
 * Bot did, next to the searches and pages, and the approval card, when there is one, is the Bot's.
 *
 * Its steps are read only once the row is opened. A closed row needs nothing from its thread: how
 * it ended is in the call's own result, and while it works the folded line says so.
 *
 * Called a subtask on screen, because that is what the person is looking at: part of what they
 * asked for, being done on its own. "Agent" is a word OpenBot keeps for software somebody brings.
 */
export function SubtaskStep({
  step,
  active,
}: {
  step: StepDetails;
  /** The turn this step belongs to is still in flight. */
  active: boolean;
}) {
  const chat = useCopilotChatConfiguration();
  const [open, setOpen] = useState(false);
  const toolCallId = step.subtask?.toolCallId ?? step.id;
  const result = step.subtask?.result ?? null;
  /*
   * Running while its turn is, whichever row it is in: a component the Bot drew in the same step can
   * land below it, and the group is then not the newest row, though the subagent is still working.
   */
  const inFlight = useContext(TurnInFlightContext);
  const running = (active || inFlight) && step.pending;
  const options = subagentStepsQueryOptions({
    toolCallId,
    parentThreadId: chat?.threadId,
    threadId: result?.threadId,
    agentId: chat?.agentId ?? "default",
    live: running,
    // Opened or closed, as often as its line in the folded turn: one read serves both.
    every: SUBTASK_LINE_EVERY_MS,
  });
  /*
   * READ WHILE IT WORKS, OPEN OR NOT. FOUND ON OPENBOT CLOUD: a Bot gave each row of a table to a
   * subtask, and for minutes the conversation showed nothing but "Working" beside each one, which
   * looked the same as a Bot that had stopped. Its line now counts its steps as it takes them.
   */
  const ending = step.subtask?.ending;
  /*
   * ITS STEPS, HOWEVER IT ENDED. The server gives its model steps on every result (`modelSteps`).
   * One whose answer names none is counted from its own thread, read once, closed: a result stored
   * before every ending carried its count, a turn stopped or cut off around it (answered by the
   * runtime, not the subtask), and one the server's result never reached. A refusal never ran, so
   * it has no thread to read.
   *
   * FOUND IN THE FUSED CANDIDATE (12 Dec 2026): rows that ended any way but at a limit read "Ended"
   * or "Didn't finish" with no count, so a person could not tell one that worked for ten minutes
   * from one that never began.
   *
   * STOPPED, OR NEVER STARTED. FOUND ON OPENBOT CLOUD: eight subtasks were out when the person pressed
   * Send now, and six of them had not begun. A subtask's thread is made only once it starts, so the
   * same read tells them apart: none, or none with anything in it, and it never started. Until that
   * read answers, or if it fails, it says Stopped, which is true either way.
   */
  // One that answered without calling a tool says so on its result: none to count.
  const resultSteps =
    result?.modelSteps ??
    (result && "worked" in result && result.worked ? 0 : undefined);
  // One that was blocked or not started never ran: it has no thread, to count from or to open to.
  const neverRan = step.refused || ending === "not-started";
  const countsFromThread =
    !running && !step.pending && !neverRan && resultSteps === undefined;
  const thread = useQuery({
    ...options,
    enabled:
      (open || running || countsFromThread) &&
      !neverRan &&
      options.enabled !== false,
  });
  const neverStarted =
    ending === "stopped" &&
    (thread.data?.missing === true ||
      (thread.data?.availability === "ready" &&
        thread.data.messages.length === 0));
  /*
   * A LONG SUBTASK IS READ FROM ITS NEWEST STEPS (`subagentStepsQueryOptions`), and its earlier
   * steps a page at a time when the person asks for them, once it has finished: while it works its
   * newest page moves on, and pages read before it would no longer meet it. The pages read are kept
   * only while they still lead on from the newest page this row holds.
   */
  const newestOlderThan = thread.data?.olderThan;
  const [earlier, setEarlier] = useState<EarlierSteps | null>(null);
  const held =
    earlier && earlier.from === newestOlderThan ? earlier : undefined;
  const olderThan = held ? held.olderThan : newestOlderThan;
  const messages = thread.data
    ? held
      ? withOlderPage(thread.data.messages, held.messages)
      : thread.data.messages
    : [];
  const steps = toVisibleChatItems(messages)
    .filter((item): item is ToolItem => item.kind === "tool")
    .map(stepDetails);
  const threadSteps =
    thread.data?.availability === "ready" ? modelStepsIn(messages) : undefined;
  const { count, more } = stepsCounted({
    running,
    resultSteps,
    resultCalls: result?.steps,
    threadSteps,
    threadWhole: olderThan === undefined,
    reading: countsFromThread && thread.isFetching,
  });
  const readEarlier = async () => {
    if (olderThan === undefined || newestOlderThan === undefined) return;
    setEarlier({ ...(held ?? emptyEarlier(newestOlderThan)), reading: true });
    const page = await readEarlierSubagentSteps({
      toolCallId,
      parentThreadId: chat?.threadId,
      threadId: result?.threadId,
      agentId: chat?.agentId ?? "default",
      before: olderThan,
    });
    setEarlier((current) => {
      const base =
        current && current.from === newestOlderThan
          ? current
          : emptyEarlier(newestOlderThan);
      if (page.outcome !== "read")
        return { ...base, reading: false, failed: true };
      return {
        from: newestOlderThan,
        messages: withOlderPage(base.messages, page.messages),
        olderThan: page.olderThan,
        reading: false,
        failed: false,
      };
    });
  };
  const handedBack =
    result && "handedBack" in result ? result.handedBack : null;
  const said = running
    ? undefined
    : endingSentence(ending, neverStarted, step.subtask?.notStarted);

  return (
    <li className="min-w-0">
      <details
        className="tool-line min-w-0"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5">
          {/* The chevron every line that opens wears (`ToolLine`). */}
          <span
            aria-hidden
            className="tool-line-chevron shrink-0 text-muted-foreground motion-safe:transition-transform"
          >
            <IconChevronRight className="size-3.5" />
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <StepIcon kind="subtask" />
            {/* Shimmers while it works, as every running step does. See `StepRow`. */}
            <span
              className={running ? "shrink-0 tool-line-running" : "shrink-0"}
            >
              {step.label}
            </span>
            {step.detail ? (
              <span className="truncate text-muted-foreground">
                {step.detail}
              </span>
            ) : null}
            <SubtaskStatus
              answered={result !== null && "answer" in result}
              stopped={
                result !== null && "answer" in result && result.partial === true
                  ? { limit: result.limit }
                  : undefined
              }
              count={count}
              handedBack={handedBack !== null}
              model={result && "model" in result ? result.model : undefined}
              bot={
                (result && "bot" in result ? result.bot : undefined) ??
                step.subtask?.bot
              }
              running={running}
              step={step}
              neverStarted={neverStarted}
              more={more}
              doing={running ? steps.at(-1)?.label : undefined}
            />
          </span>
        </summary>
        <div className="mt-1.5 space-y-2 pl-5">
          {step.subtask?.task ? (
            <p className="whitespace-pre-wrap break-words text-muted-foreground">
              {step.subtask.task}
            </p>
          ) : null}
          {said ? <p>{said}</p> : null}
          {handedBack ? <HandedBack {...handedBack} /> : null}
          {step.output ? (
            <StepOutput output={step.output} stepId={step.id} />
          ) : null}
          {open && !running && olderThan !== undefined ? (
            <button
              className="text-sm text-muted-foreground hover:text-foreground disabled:opacity-60"
              disabled={held?.reading === true}
              onClick={() => void readEarlier()}
              type="button"
            >
              {held?.reading
                ? "Loading earlier steps…"
                : held?.failed
                  ? "Couldn't load earlier steps. Try again"
                  : "Show earlier steps"}
            </button>
          ) : null}
          {/*
           * Its steps only once it is opened. Read closed to count them, its thread's steps are not
           * drawn: a step that is itself a subtask would read its own thread, and so on down, for rows
           * nobody opened. FOUND IN CI (12 Dec 2026): with every closed row counting from its thread,
           * a conversation whose store answered every thread with its own messages drew rows inside
           * rows until the test's worker ran out of memory.
           */}
          {open && steps.length ? (
            <ol className="space-y-2 text-sm">
              {foldRereads(steps).map((inner, _, rows) => (
                <StepRow
                  active={running}
                  chevronRoom={rows.some(stepOpens)}
                  key={inner.id}
                  step={inner}
                />
              ))}
            </ol>
          ) : null}
        </div>
      </details>
    </li>
  );
}

/**
 * A subtask at work, as the folded line of its turn shows it while folded: what it was asked, the
 * step it is on, and how many it has taken, read from its own thread as it works. The same read its
 * row makes, so the two never disagree and never read twice.
 */
export function SubtaskLiveLine({ step }: { step: StepDetails }) {
  const chat = useCopilotChatConfiguration();
  const toolCallId = step.subtask?.toolCallId ?? step.id;
  const thread = useQuery(
    subagentStepsQueryOptions({
      toolCallId,
      parentThreadId: chat?.threadId,
      threadId: step.subtask?.result?.threadId,
      agentId: chat?.agentId ?? "default",
      live: true,
      every: SUBTASK_LINE_EVERY_MS,
    }),
  );
  const steps = (thread.data ? toVisibleChatItems(thread.data.messages) : [])
    .filter((item): item is ToolItem => item.kind === "tool")
    .map(stepDetails);
  // Its newest page only: steps before it are there, just not counted here.
  const more = thread.data?.olderThan !== undefined;
  const doing = steps.at(-1);
  // Its model steps, as its row counts them while it works and after.
  const count = thread.data ? modelStepsIn(thread.data.messages) : 0;
  return (
    <li className="flex min-w-0 items-center gap-2">
      <StepIcon kind="subtask" />
      {/* What it was asked gives way first: the step it is on is what says it is moving. */}
      <span className="min-w-0 truncate">
        {step.subtask?.task ?? step.label}
      </span>
      <span className="max-w-[45%] shrink-0 truncate text-foreground/80 tool-line-running">
        {doing ? doing.label : "Starting"}
      </span>
      {count ? (
        <span className="shrink-0">{stepCount(count, more)}</span>
      ) : null}
    </li>
  );
}

/**
 * A subtask's model steps, and whether there were more than that. Never the larger of two counts of
 * different things. In order:
 * - while it works, its thread's, with a plus while earlier pages of it are not held;
 * - the result's own `modelSteps`;
 * - its whole thread's, when every page of it is held;
 * - nothing while that read is still out;
 * - the calls an older result counted (whole, so no plus);
 * - its newest page's, with a plus ("50+ steps").
 */
function stepsCounted(of: {
  running: boolean;
  resultSteps: number | undefined;
  resultCalls: number | undefined;
  threadSteps: number | undefined;
  threadWhole: boolean;
  reading: boolean;
}): { count: number | undefined; more: boolean } {
  if (of.running) return { count: of.threadSteps ?? 0, more: !of.threadWhole };
  if (of.resultSteps !== undefined)
    return { count: of.resultSteps, more: false };
  if (of.threadSteps !== undefined && of.threadWhole)
    return { count: of.threadSteps, more: false };
  if (of.reading) return { count: undefined, more: false };
  if (of.resultCalls !== undefined)
    return { count: of.resultCalls, more: false };
  return { count: of.threadSteps, more: of.threadSteps !== undefined };
}

/** How many steps, with a plus where only the newest of them were read ("50+ steps"). */
function stepCount(count: number, more: boolean): string {
  if (more) return `${count}+ steps`;
  return count === 1 ? "1 step" : `${count} steps`;
}

/** The earlier steps a row has read, a page at a time, before the newest page it holds. */
type EarlierSteps = {
  /** The `olderThan` of the newest page these lead on from. */
  from: string;
  messages: Message[];
  /** Where the next earlier page begins; undefined once the first step is held. */
  olderThan: string | undefined;
  reading: boolean;
  failed: boolean;
};

function emptyEarlier(from: string): EarlierSteps {
  return {
    from,
    messages: [],
    olderThan: from,
    reading: false,
    failed: false,
  };
}

/** The word beside a subtask that ended any way but finishing, handing back, failing or a refusal. */
function endingWord(
  ending: SubtaskEndingKind | undefined,
  neverStarted: boolean,
): string | undefined {
  if (ending === "stopped") return neverStarted ? "Not started" : "Stopped";
  if (ending === "cut-off") return "Interrupted";
  if (ending === "unrecognised") return "Ended";
  return undefined;
}

/**
 * WHY OPENBOT DIDN'T START A SUBTASK, IN THE PERSON'S WORDS, beside its row ("Not started: one round
 * per task") and as a sentence once it is opened. The server's own words are written for the Bot
 * ("Start another only for a part that needs their answers, and say in needs ..."), so a row with a
 * code says why in these instead. None is a block: those read "Blocked".
 */
const NOT_STARTED_WORDS: Record<
  NonNullable<SubtaskEnding["notStarted"]>,
  { short: string; sentence: string }
> = {
  "one-round": {
    short: "one round per task",
    sentence:
      "OpenBot runs one round of subtasks per task, so this one didn't start. The Bot does the rest itself.",
  },
  "task-cap": {
    short: "limit per task",
    sentence:
      "This task had already started as many subtasks as one task can, so this one didn't start. The Bot does the rest itself.",
  },
  "answer-cap": {
    short: "limit per reply",
    sentence:
      "This reply had already started as many subtasks as one reply can, so this one didn't start. The Bot does the rest itself.",
  },
  "check-cap": {
    short: "limit per check",
    sentence:
      "This check had already asked as many Bots as one check can, so this one didn't start.",
  },
  "asks-each-step": {
    short: "you approve each step",
    sentence:
      "Each step of this task is checked with you in this conversation, so this subtask didn't start. The Bot does this part itself.",
  },
  "no-task": {
    short: "no task given",
    sentence: "The Bot didn't say what this subtask was, so it didn't start.",
  },
  "check-needs-bot": {
    short: "checks only ask Bots",
    sentence:
      "A proactive check can only ask another Bot to look, so this subtask didn't start.",
  },
  "check-own-model": {
    short: "Bots use their own model",
    sentence:
      "A Bot asked during a proactive check runs on its own model, so this subtask didn't start.",
  },
  "unknown-bot": {
    short: "Bot not available",
    sentence:
      "The Bot named for this subtask isn't one this Bot can give work to, so it didn't start.",
  },
  "bots-unread": {
    short: "couldn't read Bots",
    sentence:
      "OpenBot couldn't read which Bots can be asked just then, so this subtask didn't start.",
  },
  "unknown-model": {
    short: "model not connected",
    sentence:
      "The model named for this subtask isn't connected, so it didn't start. You can connect it in Settings under AI providers.",
  },
};

/** What an opened subtask says of how it ended, when its answer says nothing a person can read. */
function endingSentence(
  ending: SubtaskEndingKind | undefined,
  neverStarted: boolean,
  notStarted?: SubtaskEnding["notStarted"],
): string | undefined {
  if (ending === "not-started")
    return notStarted
      ? NOT_STARTED_WORDS[notStarted].sentence
      : "OpenBot didn't start this subtask.";
  if (ending === "stopped")
    return neverStarted
      ? "The turn was stopped before this subtask started."
      : "The turn was stopped while this subtask was working.";
  if (ending === "cut-off")
    return "This subtask was interrupted before its answer came back.";
  return undefined;
}

/** Each limit a subtask can stop at, in the words its line names it by. */
const LIMIT_WORDS: Record<SubagentLimit, string> = {
  steps: "steps",
  tool_calls: "tool calls",
  input: "reading",
  time: "time",
  failures: "repeated errors",
};

/**
 * How the subtask ended, beside its line, and its model steps: "Done · 5 steps", "Didn't finish ·
 * 7 steps", "Stopped at its limit: tool calls · 12 steps". One that answered without calling a tool
 * says so: it did the work, so it never reads as no steps. One the Bot gave a model of its own names
 * that model first, as the model picker names it. One given to another of the person's Bots names
 * that Bot before anything else, while it works and after.
 *
 * HOW IT ENDED AND HOW MUCH IT DID, ON EVERY ROW, so one that worked for ten minutes never reads like
 * one that never began. Only a subtask that never ran (Not started, Blocked) has no count.
 *
 * ONE WORD FOR EACH WAY IT CAN END, and the warning colour only for a real failure. Claude Code tells
 * a person's interrupt apart from an error, and so does this: Stopped and Not started are the
 * person's Stop (or OpenBot's), Interrupted is a server that went away, Blocked a refusal, and
 * "Didn't finish" only a subagent that ran and failed. An answer nothing here knows says Ended.
 */
function SubtaskStatus({
  step,
  running,
  neverStarted,
  handedBack,
  answered,
  stopped,
  count,
  more,
  model,
  bot,
  doing,
}: {
  step: StepDetails;
  running: boolean;
  /** It took more steps than `count`: only its newest page has been read. */
  more: boolean;
  /** Stopped before it began: it has no thread, or nothing in it. */
  neverStarted: boolean;
  /**
   * The step it is on while it works ("Running a command"), from its own thread: said on its row,
   * closed, as the line under the turn's folded line said it before subtasks were rows of their own.
   */
  doing?: string | undefined;
  handedBack: boolean;
  /** It finished with an answer. */
  answered: boolean;
  /**
   * OpenBot stopped it at its limit before it finished: its answer is what it found and what it did
   * not get to (`SubagentResult.partial`). Said with the limit it reached, so its line never reads
   * as done.
   */
  stopped?: { limit?: SubagentLimit } | undefined;
  /** Its model steps, while it works and however it ended; undefined while they are being read. */
  count: number | undefined;
  /** The model the Bot gave it, when not the conversation's. */
  model?: string | undefined;
  /** The other Bot it was given to, when not the asking Bot again. */
  bot?: string | undefined;
}) {
  const steps = count !== undefined && count > 0 ? stepCount(count, more) : "";
  const line = (...said: (string | undefined)[]) =>
    said.filter(Boolean).join(" · ");
  if (running)
    return (
      <span className="shrink-0 text-muted-foreground">
        {line(bot, doing ?? "Working", steps)}
      </span>
    );
  if (step.pending)
    return (
      <span className="shrink-0 text-muted-foreground">Not completed</span>
    );
  // Never ran: no steps to count.
  if (step.refused)
    return bot ? (
      <span className="shrink-0 text-muted-foreground">
        {`${bot} · `}
        <span className="text-destructive">Blocked</span>
      </span>
    ) : (
      <span className="shrink-0 text-destructive">Blocked</span>
    );
  /*
   * NOT STARTED, IN THE LINE'S OWN MUTED COLOUR, NEVER RED. FOUND IN CANDIDATE 3 (EBNX14): helpers
   * OpenBot's one-round rule declined read "Blocked" in red, though nothing was blocked. Claude Code
   * names the same thing as the limit it is ("Concurrent subagent limit reached").
   */
  if (step.subtask?.ending === "not-started") {
    const why = step.subtask.notStarted;
    return (
      <span className="shrink-0 text-muted-foreground">
        {line(
          bot,
          why ? `Not started: ${NOT_STARTED_WORDS[why].short}` : "Not started",
        )}
      </span>
    );
  }
  if (handedBack)
    return (
      <span className="shrink-0 text-muted-foreground">
        {line(bot, "Handed back", steps)}
      </span>
    );
  // The word in the warning colour, and what it did in the line's own.
  if (step.failed)
    return (
      <span className="shrink-0 text-muted-foreground">
        {bot ? `${bot} · ` : ""}
        <span className="text-warning">Didn't finish</span>
        {steps ? ` · ${steps}` : ""}
      </span>
    );
  const ended = endingWord(step.subtask?.ending, neverStarted);
  if (ended)
    return (
      <span className="shrink-0 text-muted-foreground">
        {line(bot, ended, neverStarted ? "" : steps)}
      </span>
    );
  /*
   * STOPPED, WITH WHICH LIMIT AND THE STEPS IT COUNTS. Found in the fused candidate (12 Dec 2026): a
   * large part's line read "Stopped at its limit · 50 steps" against a limit of 30, because the count
   * was its tool calls, and it never said which limit it reached.
   */
  const how = stopped
    ? stopped.limit
      ? `Stopped at its limit: ${LIMIT_WORDS[stopped.limit]}`
      : "Stopped at its limit"
    : answered && steps
      ? "Done"
      : "";
  const said = line(
    bot,
    model,
    how,
    steps || (answered && count === 0 ? ANSWERED_DIRECTLY : ""),
  );
  return said ? (
    <span className="shrink-0 text-muted-foreground">{said}</span>
  ) : null;
}

/**
 * A subtask's model steps in its own thread: its assistant messages that called tools, which is
 * what the server's `modelSteps` counts. For a result that names none.
 */
function modelStepsIn(messages: readonly Message[]): number {
  return messages.filter(
    (message) =>
      message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0,
  ).length;
}

/**
 * The action the subagent stopped before, said plainly. Nothing was done and nobody was asked. The
 * Bot does it itself if it still needs doing, and the person is asked then, on the Bot's own card.
 */
function HandedBack({ tool, args }: { tool: string; args: unknown }) {
  const { label, detail } = tool.startsWith("mcp__")
    ? readToolName(tool)
    : { label: humanise(tool.replace(/^computer_/, "")), detail: undefined };
  const inputs =
    args && typeof args === "object" && !Array.isArray(args)
      ? Object.entries(args as Record<string, unknown>)
      : [];
  return (
    <section aria-label="Handed back" className="space-y-1">
      <p>
        It stopped before a step that needs your approval. If the step still
        needs doing, the Bot asks you in this conversation.
      </p>
      <p className="font-medium">
        {label}
        {detail ? ` on ${detail}` : ""}
      </p>
      {inputs.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
          {inputs.map(([key, value]) => (
            <div className="contents" key={key}>
              <dt>{key}</dt>
              <dd className="min-w-0 break-words text-foreground/80">
                {typeof value === "string" ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
