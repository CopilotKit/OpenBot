import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { ANSWERED_DIRECTLY } from "@openbot/shared/subagent";
import { humanise, readToolName } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { IconChevronRight } from "@/components/icons";
import { subagentStepsQueryOptions } from "@/lib/subagents/queries";
import { toVisibleChatItems, type VisibleChatItem } from "./chat-messages";
import { useOpenSubtask } from "./open-subtask";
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
  const opens = useOpenSubtask();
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
  const thread = useQuery({
    ...options,
    enabled: (open || running) && options.enabled !== false,
  });
  const steps = (thread.data ? toVisibleChatItems(thread.data.messages) : [])
    .filter((item): item is ToolItem => item.kind === "tool")
    .map(stepDetails);
  const count = Math.max(steps.length, result?.steps ?? 0);
  const handedBack =
    result && "handedBack" in result ? result.handedBack : null;

  const line = (
    <>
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
        <span className={running ? "shrink-0 tool-line-running" : "shrink-0"}>
          {step.label}
        </span>
        {step.detail ? (
          <span className="truncate text-muted-foreground">{step.detail}</span>
        ) : null}
        <SubtaskStatus
          answered={result !== null && "answer" in result}
          count={count}
          handedBack={handedBack !== null}
          model={result && "model" in result ? result.model : undefined}
          bot={
            (result && "bot" in result ? result.bot : undefined) ??
            step.subtask?.bot
          }
          running={running}
          step={step}
          doing={running ? steps.at(-1)?.label : undefined}
        />
      </span>
    </>
  );
  /*
   * A ROW THAT OPENS THE SUBTASK'S OWN VIEW, WHERE THERE IS ONE. Opened in place, a subtask's
   * steps were a list under its row, drawn smaller and without the Bot's words between them: a
   * subagent that worked for ten minutes read as a column of lines under one row. Its view reads it
   * as the conversation reads the Bot (`SubtaskView`). A link, so it opens in a new tab too.
   */
  if (opens)
    return (
      <li className="min-w-0">
        <a
          aria-current={opens.openId === toolCallId ? "true" : undefined}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          href={opens.hrefOf(toolCallId)}
          onClick={(event) => {
            // A new tab or window is the browser's, as for any link.
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            opens.open(toolCallId);
          }}
        >
          {line}
        </a>
      </li>
    );
  return (
    <li className="min-w-0">
      <details
        className="tool-line min-w-0"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5">
          {line}
        </summary>
        <div className="mt-1.5 space-y-2 pl-5">
          {step.subtask?.task ? (
            <p className="whitespace-pre-wrap break-words text-muted-foreground">
              {step.subtask.task}
            </p>
          ) : null}
          {handedBack ? <HandedBack {...handedBack} /> : null}
          {step.output ? <StepOutput output={step.output} /> : null}
          {steps.length ? (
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
  const doing = steps.at(-1);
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
      {steps.length ? (
        <span className="shrink-0">
          {steps.length === 1 ? "1 step" : `${steps.length} steps`}
        </span>
      ) : null}
    </li>
  );
}

/**
 * How the subtask ended, beside its line. A finished one says only how many steps it took, and one
 * that answered without calling a tool says so: it did the work, so it never reads as no steps. One
 * the Bot gave a model of its own names that model first, as the model picker names it. One given to
 * another of the person's Bots names that Bot before anything else, while it works and after.
 */
function SubtaskStatus({
  step,
  running,
  handedBack,
  answered,
  count,
  model,
  bot,
  doing,
}: {
  step: StepDetails;
  running: boolean;
  /**
   * The step it is on while it works ("Running a command"), from its own thread: said on its row,
   * closed, as the line under the turn's folded line said it before subtasks were rows of their own.
   */
  doing?: string | undefined;
  handedBack: boolean;
  /** It finished with an answer. */
  answered: boolean;
  count: number;
  /** The model the Bot gave it, when not the conversation's. */
  model?: string | undefined;
  /** The other Bot it was given to, when not the asking Bot again. */
  bot?: string | undefined;
}) {
  const steps = count > 0 ? `${count} ${count === 1 ? "step" : "steps"}` : "";
  const by = (said: string) => (bot ? `${bot} · ${said}` : said);
  if (running)
    return (
      <span className="shrink-0 text-muted-foreground">
        {by([doing ?? "Working", steps].filter(Boolean).join(" · "))}
      </span>
    );
  if (step.pending)
    return (
      <span className="shrink-0 text-muted-foreground">Not completed</span>
    );
  if (step.refused)
    return <span className="shrink-0 text-destructive">Blocked</span>;
  if (handedBack)
    return (
      <span className="shrink-0 text-muted-foreground">
        {by("Handed back")}
      </span>
    );
  if (step.failed)
    return <span className="shrink-0 text-warning">Didn't finish</span>;
  const said = [bot, model, steps || (answered ? ANSWERED_DIRECTLY : "")]
    .filter(Boolean)
    .join(" · ");
  return said ? (
    <span className="shrink-0 text-muted-foreground">{said}</span>
  ) : null;
}

/**
 * The action the subagent stopped before, said plainly. Nothing was done and nobody was asked. The
 * Bot does it itself if it still needs doing, and the person is asked then, on the Bot's own card.
 */
export function HandedBack({ tool, args }: { tool: string; args: unknown }) {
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
