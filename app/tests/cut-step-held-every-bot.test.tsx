import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ToolRow } from "../src/components/channels/chat-transcript";
import {
  type JobHeld,
  JobHeldSteps,
  NOT_HELD,
} from "../src/components/channels/cut-off-word";
import { forgetOpenedLines } from "../src/components/channels/tool-line";

/*
 * A STEP A TAKE OVER CUT READS HELD FROM THE JOB'S RECORD, FOR EVERY BOT, AND NEVER AS WHAT CAME BACK.
 *
 * FOUND ON STAGING (1.5): a stock AG-UI Bot (one that knows nothing about OpenBot) was taken over
 * mid-way through a slow step of its own. The step read as its answer, drawn as raw JSON
 * (`{"status":"stopped","reason":"stop_requested","message":"Run stopped by user"}`), with no Held
 * mark, live and after a reload; the built-in Bot's command read "held" with its Held badge. That
 * answer is no Bot's: it is the platform's stop closer, which CopilotKit's runners give every call
 * still open when a run is stopped (`createRunEventFinalizer`, `stopRequested`). A step answered only
 * by it, or by the closer for a stream that ended with no terminal event, was never answered. And a
 * step the job's record names as cut by the take over (`heldSteps`) is drawn cut, whatever came back.
 *
 * Drawn through `ToolRow`, the one row every conversation draws a Bot's calls through, as a folded
 * "Worked for" run opens and as a lone call, under the job's take over as its conversation's screen
 * provides it (`JobHeldSteps`): live (held, the record not read yet), after a reload (held, the step
 * named), and after Hand back (the step named, the job at work again).
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  forgetOpenedLines();
});
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

const STEP = "look-up-order-1";
/** The platform's answer for a call still open when its run was stopped, as the thread keeps it. */
const STOP_CLOSER = JSON.stringify({
  status: "stopped",
  reason: "stop_requested",
  message: "Run stopped by user",
});
/** The same closer for a stream that ended with no terminal event: nobody stopped it. */
const NO_ENDING_CLOSER = JSON.stringify({
  status: "error",
  reason: "missing_terminal_event",
  message: "Run ended without emitting a terminal event",
});

function lookUp(id: string, result?: string): ToolItem {
  return {
    kind: "tool",
    id,
    toolCall: {
      id,
      type: "function",
      function: {
        name: "look_up_order",
        arguments: JSON.stringify({ order: "E2E-1" }),
      },
    },
    ...(result === undefined ? {} : { result }),
  };
}

const live: JobHeld = { now: true, steps: new Set() };
const reloaded: JobHeld = { now: true, steps: new Set([STEP]) };
const handedBack: JobHeld = { now: false, steps: new Set([STEP]) };

/** The row, as a folded run opened (`folds`) or as a lone call, every fold opened as a person opens it. */
function row(
  steps: ToolItem[],
  held: JobHeld,
  shape: "run" | "lone",
  sinceLastMessage = true,
) {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <JobHeldSteps.Provider value={held}>
        <ToolRow
          id="row"
          steps={steps}
          active={false}
          inFlight={false}
          latest={sinceLastMessage}
          sinceLastMessage={sinceLastMessage}
          spokeAfter={false}
          recovered={new Set()}
          {...(shape === "run" ? { folds: true, expanded: true } : {})}
        />
      </JobHeldSteps.Provider>
    </QueryClientProvider>,
  );
  for (
    let summary = view.container.querySelector(
      "details:not([open]) > summary",
    );
    summary;
    summary = view.container.querySelector("details:not([open]) > summary")
  )
    fireEvent.click(summary);
  return view.container;
}

/** Nothing of the closer reaches the screen: no code block, none of its words. */
function expectNoRawAnswer(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toContain("stop_requested");
  expect(text).not.toContain("missing_terminal_event");
  expect(text).not.toContain("Run stopped by user");
  expect(container.querySelector("pre, code")).toBeNull();
}

function cutMarks(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-cut-off]")].map(
    (mark) => mark.getAttribute("data-cut-off") ?? "",
  );
}

for (const shape of ["run", "lone"] as const)
  for (const [when, held] of [
    ["live, while held", live],
    ["after a reload, while held", reloaded],
    ["after Hand back", handedBack],
  ] as const)
    test(`a stock Bot's step a take over cut reads held, never its stop closer (${shape}, ${when})`, () => {
      const container = row([lookUp(STEP, STOP_CLOSER)], held, shape);
      expectNoRawAnswer(container);
      expect(cutMarks(container)).toContain("held");
      expect(cutMarks(container)).not.toContain("interrupted");
    });

/*
 * Whatever came back: a step the job's record names as cut reads held, though the Bot (or any
 * runtime) answered it in words of its own, which OpenBot can't know are a stop.
 */
for (const shape of ["run", "lone"] as const)
  test(`a step the job's record names as cut reads held whatever its Bot sent back (${shape})`, () => {
    const container = row(
      [lookUp(STEP, JSON.stringify({ cancelled: true, detail: "aborted" }))],
      handedBack,
      shape,
    );
    expect(cutMarks(container)).toContain("held");
    expect(container.textContent ?? "").not.toContain("aborted");
    expect(container.querySelector("pre, code")).toBeNull();
  });

/*
 * The closer for a stream that ended with no terminal event is no answer either: nobody chose it,
 * so the step reads interrupted, never the closer's JSON. Outside any job.
 */
for (const shape of ["run", "lone"] as const)
  test(`a step answered only by the closer of a stream that never ended reads interrupted (${shape})`, () => {
    const container = row(
      [lookUp(STEP, NO_ENDING_CLOSER)],
      NOT_HELD,
      shape,
      false,
    );
    expectNoRawAnswer(container);
    expect(cutMarks(container)).toContain("interrupted");
  });

/*
 * HELD IS WHAT HAPPENED TO THE CUT STEP, AND ONLY TO IT. Hand back queues a turn of its own: the Bot
 * takes its next step as a new call, which reads its own ending, and the cut step stays held, as
 * Claude Code keeps a tool call the person interrupted marked so after the work goes on.
 */
for (const shape of ["run", "lone"] as const)
  test(`after Hand back, the Bot's next step reads its real ending beside the held one (${shape})`, () => {
    const container = row(
      [
        lookUp(STEP, STOP_CLOSER),
        lookUp("look-up-order-2", JSON.stringify({ order: "E2E-1", ok: true })),
      ],
      handedBack,
      shape,
    );
    expect(container.textContent ?? "").not.toContain("stop_requested");
    expect(cutMarks(container)).toEqual(["held"]);
  });
