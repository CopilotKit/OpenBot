import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import { type ReactNode, useState } from "react";
import {
  cutOffStatus,
  useCutOffWord,
} from "@/components/channels/cut-off-word";
import { ToolLine } from "@/components/channels/tool-line";
import { Badge, type Tone } from "@/components/gallery/frame";
import {
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconTerminal2,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { outputOf, readOutcome } from "@/lib/computers/activity";
import type { ToolOutcome } from "@/lib/computers/call";
import { showComputerView } from "@/lib/computers/panel-view";
import { cn } from "@/lib/utils";
import { TERMINAL_BACKGROUND, TERMINAL_TEXT } from "./terminal-theme";

/**
 * A command the Bot ran, drawn as a terminal: the prompt and the command, what it printed, and how it
 * exited. In the chat, where each `computer_run_command` is one of these, and in the Activity pane
 * beside the screen, so the two say the same thing in the same shape.
 *
 * The frame is the one the chat's coding cards are drawn in (`coding-tool-cards.tsx`): a sidebar-
 * coloured card with a header row. The body is the live terminal's own dark ground and colours
 * (`terminal-theme.ts`), so a command in the chat reads as the terminal it ran in, and clicking it
 * opens that terminal in the Computer panel.
 */

/** Lines shown before the rest fold away. A line or two past it is shown rather than folded. */
const SHOWN_LINES = 4;

export type TerminalBlockStatus =
  | { state: "running" }
  | { state: "starting" }
  /** Under way when its turn was stopped: nobody knows how far it got. See `commandCall`. */
  | { state: "stopped" }
  | { state: "exited"; exitCode: number; timedOut?: boolean }
  | { state: "blocked" | "declined" | "by-you" | "failed"; reason?: string };

function linesOf(text: string): string[] {
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? trimmed.split("\n") : [];
}

/**
 * How it ended, in the header: clear at a glance, and in words a person reads. A command cut off under
 * way says the word its line says (`useCutOffWord`): "Stopped" where the person's Stop cut it, "Held"
 * where their take over did, and else "Not completed", as a Claude Code command left by a stopped
 * turn says (`OutcomeStatus`). FOUND ON STAGING (1.5, build 358): the header read "Ran a command ·
 * Not completed" over a line that said the step was stopped.
 */
function StatusBadge({ status }: { status: TerminalBlockStatus }) {
  const cutOffWord = useCutOffWord();
  const [tone, label, icon]: [Tone, string, ReactNode] =
    status.state === "running"
      ? ["neutral", "Running", null]
      : status.state === "starting"
        ? ["caution", "Computer starting", null]
        : status.state === "stopped"
          ? [
              "neutral",
              cutOffWord === "interrupted"
                ? "Not completed"
                : cutOffStatus(cutOffWord),
              null,
            ]
          : status.state === "exited"
            ? status.timedOut
              ? ["caution", "Stopped: too long", null]
              : status.exitCode === 0
                ? [
                    "positive",
                    "Exit 0",
                    <IconCheck aria-hidden className="size-3" key="ok" />,
                  ]
                : ["negative", `Exit ${status.exitCode}`, null]
            : status.state === "blocked"
              ? ["negative", "Blocked", null]
              : status.state === "declined"
                ? ["neutral", "Declined", null]
                : status.state === "by-you"
                  ? ["neutral", "Done by you", null]
                  : ["negative", "Didn't run", null];
  return (
    <span
      className={cn(
        "shrink-0",
        status.state === "running" ? "tool-line-running" : undefined,
      )}
      data-cut-off={status.state === "stopped" ? cutOffWord : undefined}
      data-slot="terminal-status"
      data-state={status.state}
    >
      <Badge tone={tone}>
        <span className="inline-flex items-center gap-1">
          {icon}
          {label}
        </span>
      </Badge>
    </span>
  );
}

export function TerminalBlock({
  computerId,
  command,
  output,
  status,
  truncated,
  label = terminalHeaderLabel(status),
  aside,
}: {
  /** Whose terminal clicking opens. Absent, the block is only a record. */
  computerId?: string;
  command: string;
  /** What it printed, or the reason it did not run. */
  output: string;
  status: TerminalBlockStatus;
  /** The far side cut the output short; this is the end of it. */
  truncated?: boolean;
  /** The header's words: what the command's line says of it (`terminalHeaderLabel`), or a time in the Activity pane. */
  label?: ReactNode;
  /** Beside the status: a time, in the Activity pane. */
  aside?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const lines = linesOf(output);
  const folds = lines.length > SHOWN_LINES + 2;
  const shown = folds && !open ? lines.slice(-SHOWN_LINES) : lines;
  const finished = status.state !== "running" && status.state !== "starting";
  const ran = status.state === "exited";
  const openTerminal = computerId
    ? () => showComputerView(computerId, "terminal")
    : undefined;

  const body = (
    <>
      <div className="flex min-w-0 gap-2">
        <span
          aria-hidden
          className="shrink-0 select-none"
          style={{ color: TERMINAL_TEXT.prompt }}
        >
          $
        </span>
        <span className="min-w-0 whitespace-pre-wrap break-all">{command}</span>
      </div>
      {folds && !open ? (
        <div className="select-none" style={{ color: TERMINAL_TEXT.muted }}>
          … {lines.length - SHOWN_LINES} earlier lines
        </div>
      ) : null}
      {shown.length ? (
        <pre
          className="m-0 whitespace-pre-wrap break-words font-mono"
          style={{
            color: ran ? TERMINAL_TEXT.foreground : TERMINAL_TEXT.muted,
          }}
        >
          {shown.join("\n")}
        </pre>
      ) : finished && ran ? (
        <div className="italic" style={{ color: TERMINAL_TEXT.muted }}>
          It printed nothing.
        </div>
      ) : null}
    </>
  );

  return (
    <section
      aria-label={typeof label === "string" ? label : "Command"}
      className="my-1.5 flex w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-sidebar p-1.5 dark:border-white/10"
    >
      <header className="flex h-7 min-w-0 items-center gap-2 px-1 text-xs">
        <IconTerminal2
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {label}
        </span>
        {aside}
        <StatusBadge status={status} />
        {openTerminal ? (
          <Button
            aria-label="Open in the terminal"
            className="text-muted-foreground"
            onClick={openTerminal}
            size="icon-xs"
            title="Open in the terminal"
            variant="ghost"
          >
            <IconArrowUpRight />
          </Button>
        ) : null}
      </header>
      <div
        className="min-w-0 overflow-hidden rounded-lg ring-1 ring-black/10 dark:ring-white/15"
        style={{ background: TERMINAL_BACKGROUND }}
      >
        {openTerminal ? (
          <button
            className="block w-full cursor-pointer px-3 py-2 text-left font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openTerminal}
            style={{ color: TERMINAL_TEXT.foreground }}
            type="button"
          >
            {body}
          </button>
        ) : (
          <div
            className="px-3 py-2 font-mono text-xs leading-5"
            style={{ color: TERMINAL_TEXT.foreground }}
          >
            {body}
          </div>
        )}
        {folds || truncated ? (
          <div className="flex items-center justify-between gap-2 border-white/10 border-t px-1.5 py-1">
            {folds ? (
              <Button
                aria-expanded={open}
                className="text-white/70 hover:bg-white/10 hover:text-white"
                onClick={() => setOpen((was) => !was)}
                size="xs"
                variant="ghost"
              >
                {open ? <IconChevronUp /> : <IconChevronDown />}
                {open ? "Show less" : `Show all ${lines.length} lines`}
              </Button>
            ) : (
              <span />
            )}
            {truncated ? (
              <span className="px-1.5 text-[11px] text-white/60">
                Long output. This is the end of it.
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * A command in the conversation: one line saying what ran and how it ended, which opens to its
 * terminal block.
 *
 * FOLDED, AS EVERY STEP OF A BOT'S WORK IS. The block drew in full in the reply, so a Bot asked for
 * the day's top five articles showed a terminal's worth of `curl` and Python output between the
 * question and the answer, and the answer was the part nobody could find. The line is the same line
 * a search or a page read draws (`ToolLine`), and opening it shows the block exactly as it was:
 * the command, the end of what it printed, how it exited, and the way into the live terminal.
 */
export function TerminalStep(props: Parameters<typeof TerminalBlock>[0]) {
  const { command, output, status } = props;
  const { saysWhy, ...words } = terminalStepWords(status);
  /*
   * A command that ran is named by the command, on one line. One that did not run is named by why,
   * in full, as every step that did not happen is: the block's output is that reason, in the
   * person's words.
   */
  const reason = output.trim().split("\n")[0];
  const detail = saysWhy ? reason || command : command;
  return (
    <ToolLine
      bare
      detailOnOneLine={!saysWhy}
      icon={<IconTerminal2 aria-hidden className="size-4" />}
      {...words}
      {...(detail ? { detail } : {})}
    >
      <TerminalBlock {...props} />
    </ToolLine>
  );
}

/** What a command's line says, in the words every other step's line uses. */
function terminalStepWords(status: TerminalBlockStatus): {
  label: string;
  attempted?: string;
  failedLabel?: string;
  running?: boolean;
  refused?: boolean;
  failed?: boolean;
  notYet?: boolean;
  interrupted?: boolean;
  byYou?: boolean;
  /** It did not run, so the line says why rather than what. */
  saysWhy?: boolean;
} {
  switch (status.state) {
    case "running":
      return { label: "Running a command", running: true };
    case "starting":
      return { label: "Run a command", notYet: true, saysWhy: true };
    // "Run a command, interrupted", as a Claude Code command left by a stopped turn reads.
    case "stopped":
      return {
        label: "Ran a command",
        attempted: "Run a command",
        interrupted: true,
      };
    case "exited":
      return status.timedOut
        ? {
            label: "Ran a command",
            failed: true,
            failedLabel: "Ran a command, stopped: too long",
          }
        : status.exitCode === 0
          ? { label: "Ran a command" }
          : {
              label: "Ran a command",
              failed: true,
              failedLabel: `Ran a command, exit ${status.exitCode}`,
            };
    // "Blocked: Run a command  You declined it.", as a declined file step reads.
    case "blocked":
    case "declined":
      return {
        label: "Ran a command",
        attempted: "Run a command",
        refused: true,
        saysWhy: true,
      };
    case "by-you":
      return { label: "Ran a command", byYou: true };
    case "failed":
      return {
        label: "Ran a command",
        failed: true,
        failedLabel: "Didn't run a command",
        saysWhy: true,
      };
  }
}

/**
 * The block's header, in the words the command's line uses (`terminalStepWords`): "Running a command"
 * while it runs, "Ran a command" once it ran, and "Run a command" for one that didn't run or was cut
 * off under way, never "Ran" over a command nobody knows the end of.
 */
export function terminalHeaderLabel(status: TerminalBlockStatus): string {
  const words = terminalStepWords(status);
  if (words.running) return words.label;
  return words.attempted ?? (words.saysWhy ? "Run a command" : words.label);
}

/** What a step says about a call that waited on a computer still starting. */
export const STILL_STARTING_DETAIL = "The computer is still starting.";

/**
 * A `computer_run_command` call as its terminal block draws it, read from what the Bot asked to run
 * and what came back. One reader for the command's own line and for its row in a folded run of the
 * Bot's work, so the two always say the same thing.
 *
 * `live`: the call's turn is still going, so a call with no answer yet is running. Once the turn is
 * over, one with no answer was stopped under way.
 *
 * STOPPED, NOT STILL RUNNING. Found on 2026-11-30: Stop pressed while a Bot ran a command, and 30
 * seconds later, the Stop button long gone, its line still said "Running a command". The server
 * runs the command in the Bot's run, and its answer reaches the page in that run's stream, which
 * the Stop closed; the line read "running" from the call having no answer, and only from that. The
 * runtime closes the stopped step in the thread with an answer of its own (`stopped` in
 * `readOutcome`), so the conversation opened again read it as a command that didn't run. Both now
 * read as a command whose turn was stopped under way.
 */
export function commandCall(
  command: unknown,
  result: string | undefined,
  live: boolean,
): {
  command: string;
  output: string;
  status: TerminalBlockStatus;
  truncated: boolean;
} {
  const answered = readOutcome(result);
  const outcome = (answered ?? {}) as Partial<ToolOutcome>;
  const refused = outcome.refused === true;
  const starting = outcome.ok === false && outcome.starting === true;
  const stopped =
    answered === null
      ? !live
      : outcome.ok === false &&
        (outcome.stopped === true || outcome.runStopped === true);
  return {
    command: typeof command === "string" ? command : "",
    output: stopped
      ? ""
      : refused
        ? outcomeForPerson(String(outcome.reason ?? ""))
        : starting
          ? STILL_STARTING_DETAIL
          : outputOf(outcome as ToolOutcome),
    status: commandStatus({
      running: answered === null && live,
      stopped,
      starting,
      refused,
      declined: outcome.declined === true,
      byYou: outcome.doneByPerson === true,
      ...(typeof outcome.exitCode === "number"
        ? { exitCode: outcome.exitCode }
        : {}),
      timedOut: outcome.timedOut === true,
      failed: outcome.ok === false && !refused && !starting,
    }),
    truncated: outcome.truncated === true,
  };
}

/**
 * What a command says as one row of a run of steps, which puts "Blocked" or "Didn't work" beside it
 * itself. A command that did not run is named by what was tried: "Run a command", never "Ran".
 */
export function commandStepWords(status: TerminalBlockStatus): {
  label: string;
  failed: boolean;
  refused: boolean;
} {
  switch (status.state) {
    case "running":
      return { label: "Running a command", failed: false, refused: false };
    case "starting":
      return {
        label: "Run a command, not done yet",
        failed: false,
        refused: false,
      };
    // The row puts "Not completed" beside it (`StepStatus`).
    case "stopped":
      return { label: "Run a command", failed: false, refused: false };
    case "exited":
      return {
        label: "Ran a command",
        failed: status.timedOut === true || status.exitCode !== 0,
        refused: false,
      };
    case "blocked":
    case "declined":
      return { label: "Run a command", failed: false, refused: true };
    case "by-you":
      return {
        label: "Ran a command, done by you",
        failed: false,
        refused: false,
      };
    case "failed":
      return { label: "Run a command", failed: true, refused: false };
  }
}

/** What a command's result says about how it ended, for the block's badge. */
export function commandStatus(input: {
  running: boolean;
  stopped?: boolean;
  starting?: boolean;
  refused?: boolean;
  declined?: boolean;
  byYou?: boolean;
  exitCode?: number;
  timedOut?: boolean;
  failed?: boolean;
}): TerminalBlockStatus {
  if (input.running) return { state: "running" };
  if (input.stopped) return { state: "stopped" };
  if (input.starting) return { state: "starting" };
  if (input.declined) return { state: "declined" };
  if (input.refused) return { state: "blocked" };
  if (input.byYou) return { state: "by-you" };
  if (typeof input.exitCode === "number")
    return {
      state: "exited",
      exitCode: input.exitCode,
      ...(input.timedOut ? { timedOut: true } : {}),
    };
  return input.failed ? { state: "failed" } : { state: "exited", exitCode: 0 };
}
