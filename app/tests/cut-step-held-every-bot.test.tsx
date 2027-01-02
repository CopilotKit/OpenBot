import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type JobHeld,
  JobHeldSteps,
  NOT_HELD,
} from "@/components/channels/cut-off-word";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { openEveryFold } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/*
 * A STEP A TAKE OVER CUT READS HELD FROM THE JOB'S RECORD, FOR EVERY BOT, AND NEVER AS WHAT CAME BACK.
 *
 * FOUND ON STAGING (1.5): a stock AG-UI Bot (one that knows nothing about OpenBot) was taken over
 * mid-way through a slow step of its own. The step opened to its answer, drawn as raw JSON
 * (`{"status":"stopped","reason":"stop_requested","message":"Run stopped by user"}`), with no Held
 * mark, live and after a reload; the built-in Bot's command read "held" with its Held badge. That
 * answer is no Bot's: it is the platform's stop closer, which CopilotKit's runners give every call
 * still open when a run is stopped (`createRunEventFinalizer`, `stopRequested`). A step answered only
 * by it, or by the closer for a stream that ended with no terminal event, was never answered
 * (shared/no-answer.ts). And a step the job's record names as cut by the take over (`heldSteps`) is
 * drawn cut, whatever came back.
 *
 * Drawn as the job's conversation draws it (`ChatTranscript`), under the job's take over as its
 * screen provides it (`JobHeldSteps`): live (held, the record not read yet), after a reload (held,
 * the step named), and after Hand back (the step named, the job at work again, the hand back said).
 */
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

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The line asks whether OpenBot is waiting on the person about this call; nothing is.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function lookUp(id: string) {
  return {
    id,
    type: "function" as const,
    function: { name: "look_up_order", arguments: '{"order":"E2E-1"}' },
  };
}

/** The built-in Bot's slow step: a command on its computer. */
function runCommand(id: string) {
  return {
    id,
    type: "function" as const,
    function: {
      name: "computer_run_command",
      arguments: JSON.stringify({ command: "sleep 120" }),
    },
  };
}

type Bot = "stock" | "built-in";

/** A Bot's job: its brief, its slow step, and what came back for it. */
function job(answer: string, bot: Bot = "stock"): Message[] {
  return [
    { id: "brief", role: "user", content: "E2E slow look-up" },
    {
      id: "a1",
      role: "assistant",
      content: "Looking up order E2E-1 now. This step is slow.",
      toolCalls: [bot === "stock" ? lookUp(STEP) : runCommand(STEP)],
    },
    { id: "t1", role: "tool", toolCallId: STEP, content: answer },
  ];
}

/** Handed back: the person's line, then the Bot's next step, a new call, and its real answer. */
function handedBackThenNextStep(bot: Bot): Message[] {
  return [
    ...job(STOP_CLOSER, bot),
    { id: "back", role: "user", content: "I handed this back to you." },
    {
      id: "a2",
      role: "assistant",
      content: "",
      toolCalls: [lookUp("look-up-order-2")],
    },
    {
      id: "t2",
      role: "tool",
      toolCallId: "look-up-order-2",
      content: "Order E2E-1 shipped on 2 January.",
    },
    { id: "a3", role: "assistant", content: "Order E2E-1 has shipped." },
  ];
}

const live: JobHeld = { now: true, steps: new Set() };
const reloaded: JobHeld = { now: true, steps: new Set([STEP]) };
const handedBack: JobHeld = { now: false, steps: new Set([STEP]) };

function draw(messages: Message[], held: JobHeld) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <JobHeldSteps.Provider value={held}>
          <ChatTranscript busy={false} messages={messages} restoring={false} />
        </JobHeldSteps.Provider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Every fold open, as a person opens them; then the marks of every cut step drawn. */
async function cutMarks(container: HTMLElement): Promise<string[]> {
  let marks: string[] = [];
  await waitFor(() => {
    openEveryFold(container);
    marks = [...container.querySelectorAll("[data-cut-off]")].map(
      (mark) => mark.getAttribute("data-cut-off") ?? "",
    );
    expect(marks.length).toBeGreaterThan(0);
  });
  return marks;
}

/** Nothing of the closer reaches the screen: none of its words, no code block holding it. */
function expectNoRawAnswer(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toContain("stop_requested");
  expect(text).not.toContain("missing_terminal_event");
  expect(text).not.toContain("Run stopped by user");
  expect(container.querySelector("pre, code")).toBeNull();
}

for (const [when, held] of [
  ["live, while held", live],
  ["after a reload, while held", reloaded],
] as const)
  test(`a stock Bot's step a take over cut reads held, never its stop closer (${when})`, async () => {
    const view = draw(job(STOP_CLOSER), held);
    const marks = await cutMarks(view.container);
    expect(marks).toContain("held");
    expect(marks).not.toContain("interrupted");
    expectNoRawAnswer(view.container);
  });

/*
 * Whatever came back: a step the job's record names as cut reads held, though its Bot (or any
 * runtime) answered it in words of its own that OpenBot can't know are a stop.
 */
test("a step the job's record names as cut reads held whatever its Bot sent back", async () => {
  const view = draw(
    job(JSON.stringify({ cancelled: true, detail: "aborted" })),
    reloaded,
  );
  expect(await cutMarks(view.container)).toContain("held");
  expect(view.container.textContent ?? "").not.toContain("aborted");
  expect(view.container.querySelector("pre, code")).toBeNull();
});

/*
 * The closer for a stream that ended with no terminal event is no answer either: nobody chose it,
 * so the step reads interrupted, never the closer's JSON. Outside any job.
 */
test("a step answered only by the closer of a stream that never ended reads interrupted", async () => {
  const view = draw(job(NO_ENDING_CLOSER), NOT_HELD);
  expect(await cutMarks(view.container)).toContain("interrupted");
  expectNoRawAnswer(view.container);
});

/*
 * ONCE HANDED BACK, THE CUT STEP SAYS "YOU TOOK OVER HERE", WITH NO HELD MARK. Hand back queues a turn
 * of its own: the Bot takes its next step as a new call, which reads its own ending. The cut step
 * never got an answer, and stays marked as cut, as Claude Code keeps a tool call the person
 * interrupted marked so after the work goes on; but the hold is over, so it no longer says held.
 * SEEN ON STAGING (1.5): after Hand back and a reload, the built-in Bot's command still read "Run a
 * command, held" with its Held badge, under "You handed this back".
 */
for (const bot of ["built-in", "stock"] as const)
  test(`after Hand back, a ${bot} Bot's cut step says you took over there, with no Held mark`, async () => {
    const view = draw(handedBackThenNextStep(bot), handedBack);
    expect(new Set(await cutMarks(view.container))).toEqual(
      new Set(["took-over"]),
    );
    const text = view.container.textContent ?? "";
    expect(text.toLowerCase()).toContain("you took over here");
    expect(text).not.toMatch(/\bHeld\b/);
    expect(text).not.toContain(", held");
    expect(text).not.toContain("stop_requested");
    // The Bot's next step, a new call, reads its own real ending beside it.
    expect(text).toContain("Order E2E-1 has shipped.");
  });
