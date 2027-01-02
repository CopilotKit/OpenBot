import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { subagentThreadId } from "@openbot/shared/subagent";
import { NOT_STARTED_REASONS } from "@openbot/shared/subtask-ending";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { deploymentKeys } from "@/lib/deployment/queries";
import { SUBAGENT_POLL_MS } from "@/lib/subagents/queries";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";
import { storedPage } from "./stored-thread";
import { answered, handedBack, type RecordedSubtask } from "./subagent.fixture";

/**
 * A Bot's subtask, drawn by the real transcript as one step of the line its turn's work folds into,
 * from a call, a result and a subagent thread recorded off a real run (see the fixture). The
 * subagent's steps are read through the same route a conversation's history is, answered here the
 * way the server answered it, and only once its row is opened.
 */

const originalFetch = globalThis.fetch;
/** The subagent threads the history route serves, by id. */
const served = new Map<string, unknown[]>();
/** How long the store takes to build a thread's history, when it is slow. */
let buildMs = 0;
/** Every read of a subagent thread the store was asked for. */
let threadReads = 0;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost/");
      const id = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(
        url.pathname,
      )?.[1];
      const messages = id ? served.get(decodeURIComponent(id)) : undefined;
      if (messages) threadReads++;
      if (messages && buildMs > 0)
        await new Promise((resolve) => setTimeout(resolve, buildMs));
      // A page where one is asked for, as the server answers (`storedPage`); otherwise all of it.
      return messages
        ? Response.json(
            storedPage(messages as Record<string, unknown>[], url.searchParams),
          )
        : Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded, as on a reload.
  forgetOpenedLines();
  queryClient.clear();
  served.clear();
  buildMs = 0;
  threadReads = 0;
  // A test that pinned the clock hands the real one back, even when it failed part way.
  setSystemTime();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The person's ask, the Bot's call, and its result when there is one. */
function turn(subtask: RecordedSubtask, settled: boolean): Message[] {
  return [
    {
      id: "ask",
      role: "user",
      content: "Which account needs attention first?",
    },
    {
      id: "call-message",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: subtask.call.id,
          type: "function",
          function: { name: subtask.call.name, arguments: subtask.call.args },
        },
      ],
    },
    ...(settled
      ? [
          {
            id: "result",
            role: "tool" as const,
            toolCallId: subtask.call.id,
            content: subtask.result,
          },
        ]
      : []),
  ];
}

function wrap(parentThreadId: string, transcript: ReactElement) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <CopilotChatConfigurationProvider
          agentId="general-assistant"
          threadId={parentThreadId}
        >
          {transcript}
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

async function draw(
  subtask: RecordedSubtask,
  { settled, busy }: { settled: boolean; busy: boolean },
  /** The subagent's thread; null when the store holds none, as for one that never started. */
  steps: unknown[] | null = subtask.subagent,
) {
  if (steps)
    served.set(
      await subagentThreadId(subtask.parentThreadId, subtask.call.id),
      steps,
    );
  return render(
    wrap(
      subtask.parentThreadId,
      <ChatTranscript
        busy={busy}
        messages={turn(subtask, settled)}
        restoring={false}
      />,
    ),
  );
}

/** Opens a disclosure by its line, as a person clicking it would. */
function open(line: HTMLElement) {
  const details = line.closest("details") as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

/**
 * The turn's folded lines opened, as a person does to see its steps, which are drawn once a line is
 * opened. Each step's own row (in the line's list) stays as it is.
 */
async function openWork(view: Awaited<ReturnType<typeof draw>>) {
  await waitFor(() => {
    for (const fold of view.container.querySelectorAll("details:not([open])"))
      if (fold.parentElement?.localName !== "li")
        open(fold.querySelector("summary") as HTMLElement);
    // A turn's steps are a list in its line; its subtasks are a list of their own (`SubtaskRows`).
    expect(
      view.container.querySelector(
        '[aria-label="Tool steps"], [aria-label="Subtasks"]',
      ),
    ).not.toBeNull();
  });
}

/** The subtask's own row, opened: a row of its own in the conversation, or in a folded line's list. */
async function subtaskRow(view: Awaited<ReturnType<typeof draw>>) {
  await openWork(view);
  const row = (await view.findByText("Subtask")).closest("li") as HTMLElement;
  open(row.querySelector("summary") as HTMLElement);
  return within(row);
}

test("a subtask is a row of its own that opens to its steps, not a card", async () => {
  const view = await draw(answered, { settled: true, busy: false });
  // A row of its own in the conversation, with its own chevron: no card, and no line around it.
  const subtasks = await view.findByRole("list", { name: "Subtasks" });
  expect(within(subtasks).getByText("Subtask")).toBeTruthy();
  expect(view.container.querySelector("figure")).toBeNull();
  // Opened, its own line says what it was asked, that it is done and how many model steps it took:
  // one, which called two tools at once.
  await openWork(view);
  expect(view.container.querySelector("figure")).toBeNull();
  const line = within(
    view.getByText("Subtask").closest("summary") as HTMLElement,
  );
  expect(line.getByText(/For customer account Birch Labs/)).toBeTruthy();
  expect(await line.findByText("Done · 1 step")).toBeTruthy();
});

/*
 * FOUND ON DESKTOP: a task's subagent answered "PONG" without calling a tool, and the work was
 * reported as "0 steps". It ran and it answered, so its line says that, whether the result is a
 * server's from before (`steps: 0`) or one that gives no count at all.
 */
test("a subtask that answered without calling a tool says it answered directly, never 0 steps", async () => {
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  for (const result of [
    { answer: "PONG", threadId, steps: 0 },
    { answer: "PONG", threadId, worked: "Answered directly" },
  ]) {
    const view = await draw(
      { ...answered, result: JSON.stringify(JSON.stringify(result)) },
      { settled: true, busy: false },
      answered.subagent.slice(0, 1),
    );
    await openWork(view);
    const line = within(
      (await view.findByText("Subtask")).closest("summary") as HTMLElement,
    );
    expect(await line.findByText("Answered directly")).toBeTruthy();
    expect(view.queryByText(/\b0 steps\b/)).toBeNull();
    cleanup();
  }
});

/*
 * A subtask the Bot gave a model of its own names that model on its line, as the model picker names
 * it, so the person sees the part they asked for on another model ran on it. One on the conversation's
 * model says nothing more than before.
 */
test("a subtask given a model of its own names that model on its line", async () => {
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const view = await draw(
    {
      ...answered,
      result: JSON.stringify(
        JSON.stringify({
          answer: "Redesigned.",
          threadId,
          steps: 3,
          modelSteps: 2,
          model: "Claude Opus 5.5",
        }),
      ),
    },
    { settled: true, busy: false },
  );
  await openWork(view);
  const line = within(
    (await view.findByText("Subtask")).closest("summary") as HTMLElement,
  );
  expect(line.getByText("Claude Opus 5.5 · Done · 2 steps")).toBeTruthy();
});

/*
 * A SUBTASK OPENBOT STOPPED AT ITS LIMIT SAYS SO. Subagents work within a budget now, and one that
 * reaches it hands back what it found and what it didn't get to, marked partial, as Claude Code marks
 * a subagent that reached its `maxTurns`. Its line says it was stopped, beside its steps, so the
 * person never reads it as a part that was done in full. One that finished says nothing more.
 */
test("a subtask stopped at its limit names the limit and counts its model steps; one that finished does not", async () => {
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const stopped = (limit: string, modelSteps: number) => ({
    answer: "Found two of five.",
    threadId,
    // Its tool calls: never the count a stopped line shows.
    steps: 53,
    partial: true,
    limit,
    modelSteps,
  });
  for (const [result, words] of [
    [stopped("steps", 30), "Stopped at its limit: steps · 30 steps"],
    [stopped("tool_calls", 12), "Stopped at its limit: tool calls · 12 steps"],
    [stopped("input", 9), "Stopped at its limit: reading · 9 steps"],
    [stopped("time", 7), "Stopped at its limit: time · 7 steps"],
    [stopped("failures", 1), "Stopped at its limit: repeated errors · 1 step"],
    // From before the limit was named: still stopped, its model steps counted in its thread (one
    // step, which made two calls), never its 15 calls.
    [
      { answer: "Found two of five.", threadId, steps: 15, partial: true },
      "Stopped at its limit · 1 step",
    ],
    [
      { answer: "Found all five.", threadId, steps: 9, modelSteps: 4 },
      "Done · 4 steps",
    ],
  ] as const) {
    const view = await draw(
      { ...answered, result: JSON.stringify(JSON.stringify(result)) },
      { settled: true, busy: false },
    );
    await openWork(view);
    const line = within(
      (await view.findByText("Subtask")).closest("summary") as HTMLElement,
    );
    expect(await line.findByText(words)).toBeTruthy();
    cleanup();
  }
});

/*
 * A part given to another of the person's Bots names that Bot on its line, while it works (from the
 * call) and once it answered (from the result), so the person sees which Bot did it.
 */
test("a subtask given to another Bot names that Bot on its line, while it works and once done", async () => {
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const call = {
    ...answered.call,
    args: JSON.stringify({
      ...JSON.parse(answered.call.args),
      bot: "Designer",
    }),
  };
  const working = await draw(
    { ...answered, call },
    { settled: false, busy: true },
    answered.subagent.slice(0, 2),
  );
  const row = await subtaskRow(working);
  expect(
    await row.findByText("Designer · List open tickets · 1 step"),
  ).toBeTruthy();
  cleanup();

  const done = await draw(
    {
      ...answered,
      call,
      result: JSON.stringify(
        JSON.stringify({
          answer: "Redesigned.",
          threadId,
          steps: 2,
          bot: "Designer",
        }),
      ),
    },
    { settled: true, busy: false },
  );
  await openWork(done);
  const line = within(
    (await done.findByText("Subtask")).closest("summary") as HTMLElement,
  );
  // A connected Bot's result from before every ending named its model steps: counted in its thread.
  expect(await line.findByText("Designer · Done · 1 step")).toBeTruthy();
});

test("while it works, the line says so, and the row opens to each step as the subagent takes it", async () => {
  // Its first step only: the subagent has asked for the account and the tickets, and nothing is back.
  const view = await draw(answered, { settled: false, busy: true }, [
    ...answered.subagent.slice(0, 2),
  ]);
  // Its row says it is working, the step it is on and how many it has taken, closed.
  const row = await subtaskRow(view);
  expect(await row.findByText("List open tickets · 1 step")).toBeTruthy();
  expect(await row.findByText("Get account")).toBeTruthy();
  expect(row.getByText("List open tickets")).toBeTruthy();
  expect(row.getAllByText("In progress")).toHaveLength(2);
});

test("when it is done, its row opens to the answer and the steps it took", async () => {
  const view = await draw(answered, { settled: true, busy: false });
  const row = await subtaskRow(view);
  // The answer, drawn as the Bot wrote it. The step that read the account says the same name inside it.
  expect(row.getAllByText(/Marco Diaz/).length).toBeGreaterThan(0);
  expect(await row.findByText("Get account")).toBeTruthy();
  expect(row.getByText("List open tickets")).toBeTruthy();
  // Finished steps do not say they are in progress.
  expect(row.queryByText("In progress")).toBeNull();
});

/*
 * A LONG SUBTASK IS READ FROM ITS NEWEST STEPS. Its row read the subagent's whole thread, every five
 * seconds while it worked, and a long thread read whole is what ran OpenBot Cloud's servers out of
 * memory. Where the server pages, the row reads the newest page, and earlier steps a page at a time
 * when the person asks for them.
 */
test("a long subtask's row reads its newest steps, and its earlier ones only when asked", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    runPartsByReference: true,
    runHistoryByReference: true,
  });
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const ROWS = 130;
  const thread: unknown[] = [
    { id: "task", role: "user", content: "Check every row." },
  ];
  for (let row = 0; row < ROWS; row += 1)
    thread.push(
      {
        id: `call-${row}`,
        role: "assistant",
        content: null,
        toolCalls: [{ id: `tc-${row}`, name: `check_row_${row}`, args: "{}" }],
      },
      {
        id: `result-${row}`,
        role: "tool",
        toolCallId: `tc-${row}`,
        content: "fine",
      },
    );
  thread.push({ id: "answer", role: "assistant", content: "All fine." });
  const long: RecordedSubtask = {
    ...answered,
    result: JSON.stringify(
      JSON.stringify({ answer: "All fine.", threadId, steps: ROWS }),
    ),
  };
  const asked: URLSearchParams[] = [];
  const serve = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      if (url.pathname.endsWith("/messages")) asked.push(url.searchParams);
      return serve(input, init);
    },
    { preconnect: serve.preconnect },
  );
  try {
    const view = await draw(long, { settled: true, busy: false }, thread);
    const row = await subtaskRow(view);

    // The newest page: its last steps, not its first, and every step counted from the answer.
    expect(await row.findByText(/Check row 129/)).toBeTruthy();
    expect(row.queryByText(/Check row 79$/)).toBeNull();
    // Its line says how it ended and the whole count ("Done · 130 steps"), never "50+".
    expect(
      row.getAllByText(new RegExp(`(^| · )${ROWS} steps$`)).length,
    ).toBeGreaterThan(0);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((query) => query.get("limit") === "100")).toBe(true);

    // Earlier steps, a page at a time, as the person asks.
    fireEvent.click(row.getByRole("button", { name: /earlier steps/i }));
    expect(await row.findByText(/Check row 79$/)).toBeTruthy();
    expect(asked.at(-1)?.get("before")).toBe("result-80");
    expect(asked.every((query) => query.has("limit"))).toBe(true);
  } finally {
    globalThis.fetch = serve;
  }
});

test("an action it handed back is said plainly, and nothing asks for an approval it cannot give", async () => {
  const view = await draw(handedBack, { settled: true, busy: false });
  await openWork(view);
  expect(await view.findByText(/^Handed back · \d+ steps?$/)).toBeTruthy();
  expect(view.queryByText("Needs your approval")).toBeNull();
  const row = await subtaskRow(view);
  const notice = within(row.getByRole("region", { name: "Handed back" }));
  expect(
    notice.getByText(/the Bot asks you in this conversation/),
  ).toBeTruthy();
  expect(notice.getByText("List open tickets on accounts")).toBeTruthy();
  expect(notice.getByText("Acme Robotics")).toBeTruthy();
});

test("a subtask its turn left behind says it never finished, and one the server blocked says so", async () => {
  const stopped = await draw(answered, { settled: false, busy: false });
  await openWork(stopped);
  expect(await stopped.findByText("Not completed")).toBeTruthy();
  expect(stopped.queryByText("Working")).toBeNull();
  cleanup();

  const refused = await draw(
    {
      ...answered,
      result: JSON.stringify(
        "Refused. No subagent was started (blocked): the work was not given to Field Desk",
      ),
    },
    { settled: true, busy: false },
  );
  await openWork(refused);
  expect(await refused.findByText("Blocked")).toBeTruthy();
});

/*
 * NOT STARTED IS NEVER BLOCKED. FOUND IN CANDIDATE 3 (EBNX14, 12 Dec 2026): helpers OpenBot's own
 * one-round rule declined read "Blocked" in red. Every reason the server codes, and an answer from a
 * server before the codes, reads "Not started" in the line's muted colour, opens to a sentence in the
 * person's words instead of the words written for the Bot, has no step count (it never ran), and
 * is not one of the folded line's issues.
 */
test("every way OpenBot doesn't start a subtask reads as not started, muted, never Blocked", async () => {
  const forTheBot = "Do the rest of the work yourself in this conversation.";
  const cases = [
    ...NOT_STARTED_REASONS.filter((code) => code !== "blocked").map((code) => ({
      name: code,
      answer: `Refused. No subagent was started (${code}): ${forTheBot}`,
      coded: true,
    })),
    {
      name: "a server before the codes",
      answer: `Refused. No subagent was started: this task has already had a round of subagents. ${forTheBot}`,
      coded: false,
    },
  ];
  for (const { name, answer, coded } of cases) {
    const view = await draw(
      { ...answered, result: JSON.stringify(answer) },
      { settled: true, busy: false },
      null,
    );
    const subtasks = await view.findByRole("list", { name: "Subtasks" });
    const summary = subtasks.querySelector(
      ":scope > li summary",
    ) as HTMLElement;
    const status = summary.lastElementChild?.lastElementChild as HTMLElement;
    expect({
      name,
      label: status.textContent?.startsWith("Not started"),
    }).toEqual({ name, label: true });
    expect({ name, tone: status.className }).toEqual({
      name,
      tone: expect.stringContaining("text-muted-foreground"),
    });
    // Never red, never Blocked, never counted as steps or as an issue.
    expect({
      name,
      red: view.container.querySelectorAll(".text-destructive").length,
      blocked: view.queryAllByText(/Blocked/).length,
      steps: /\d\+? steps?\b/.test(status.textContent ?? ""),
      issues: view.queryAllByText(/\bissues?\b/).length,
    }).toEqual({ name, red: 0, blocked: 0, steps: false, issues: 0 });
    // Opened, it says why in a sentence: the person's words where the server coded it.
    open(summary);
    const body = summary.nextElementSibling as HTMLElement;
    expect({
      name,
      sentence: /didn't start/.test(body.textContent ?? ""),
      forTheBot: (body.textContent ?? "").includes(forTheBot),
    }).toEqual({ name, sentence: true, forTheBot: !coded });
    cleanup();
    forgetOpenedLines();
    queryClient.clear();
    served.clear();
  }
}, 60_000);

/*
 * FOUND ON OPENBOT CLOUD, 2026-12-10. A Bot started eight subtasks in one step and the person pressed
 * Send now, which stops the turn. The runtime answered every call still open
 * `{"status":"stopped",...}`, and each row said "Didn't finish" in warning colour: one stopped while
 * it worked, six that had never started. Each way a subtask can end now has its own word, and
 * "Didn't finish" is said only of a subagent that ran and failed.
 */
test("each way a subtask can end has its own word, and only a real failure says it didn't finish", async () => {
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const stoppedByPerson = JSON.stringify({
    status: "stopped",
    reason: "stop_requested",
    message: "Run stopped by user",
  });
  /** A result as the server writes it now: its model steps on every ending. */
  const result = (fields: Record<string, unknown>) =>
    JSON.stringify(JSON.stringify({ threadId, ...fields }));
  const cases: {
    name: string;
    result?: string;
    busy?: boolean;
    /** The subagent's thread, as the store holds it; undefined when it has none (404). */
    thread?: unknown[];
    /** Its whole status, how it ended and its model steps. */
    status: string;
    /** The word whose colour says what kind of ending it was, when not the whole status. */
    word?: string;
    tone?: "muted" | "warning" | "destructive";
  }[] = [
    {
      name: "running",
      busy: true,
      thread: answered.subagent.slice(0, 2),
      status: "List open tickets · 1 step",
    },
    {
      name: "finished",
      result: result({ answer: "Done.", steps: 9, modelSteps: 5 }),
      status: "Done · 5 steps",
      tone: "muted",
    },
    {
      name: "finished, stored before every ending named its steps",
      result: answered.result,
      status: "Done · 1 step",
    },
    {
      name: "answered directly",
      result: result({ answer: "PONG", worked: "Answered directly" }),
      status: "Answered directly",
    },
    {
      name: "stopped at its limit",
      result: result({
        answer: "Found two of five.",
        steps: 31,
        modelSteps: 15,
        partial: true,
        limit: "steps",
        next: "This answer is partial.",
      }),
      status: "Stopped at its limit: steps · 15 steps",
      tone: "muted",
    },
    /*
     * FOUND IN THE FUSED CANDIDATE (12 Dec 2026): the server gives an object answer whose card isn't
     * drawn where the Bot runs the note as its own last field, and the row read it as an answer
     * nothing here knows: "Ended", with no count.
     */
    {
      name: "stopped at its limit, with the card's note as a field",
      result: JSON.stringify({
        answer: "Found two of five.",
        threadId,
        steps: 31,
        modelSteps: 6,
        partial: true,
        next: "This answer is partial.",
        openbot_note:
          "No card is shown to the person for this. Where it says a card offers a step or a button, don't point the person to a card or a button: tell them the step in words, with this link to where they take it in OpenBot: https://openbot.example.com.",
      }),
      status: "Stopped at its limit · 6 steps",
    },
    {
      name: "handed back",
      result: result({
        handedBack: {
          tool: "mcp__accounts__list_open_tickets",
          args: { name: "Acme Robotics" },
          reason: "This action is waiting for your approval.",
        },
        next: "Call it yourself.",
        steps: 3,
        modelSteps: 2,
      }),
      status: "Handed back · 2 steps",
      tone: "muted",
    },
    {
      name: "a real failure",
      result: result({
        error: "The subagent did not finish: The model could not be reached.",
        steps: 9,
        modelSteps: 7,
      }),
      status: "Didn't finish · 7 steps",
      word: "Didn't finish",
      tone: "warning",
    },
    {
      name: "a real failure, stored before every ending named its steps",
      result: result({
        error: "The subagent did not finish: The model could not be reached.",
        steps: 2,
      }),
      status: "Didn't finish · 1 step",
      word: "Didn't finish",
      tone: "warning",
    },
    {
      name: "stopped while it worked",
      result: stoppedByPerson,
      thread: answered.subagent.slice(0, 2),
      status: "Stopped · 1 step",
      tone: "muted",
    },
    {
      name: "never started: no thread",
      result: stoppedByPerson,
      status: "Not started",
      tone: "muted",
    },
    {
      name: "never started: a thread with nothing in it",
      result: stoppedByPerson,
      thread: [],
      status: "Not started",
      tone: "muted",
    },
    {
      name: "cut off with its server",
      result: JSON.stringify({
        status: "error",
        reason: "missing_terminal_event",
        message:
          "The Bot stopped part way because OpenBot restarted. Ask the Bot to carry on.",
      }),
      status: "Interrupted · 1 step",
      tone: "muted",
    },
    {
      name: "blocked: the person's leave said no",
      result: JSON.stringify(
        "Refused. No subagent was started (blocked): the work was not given to Field Desk",
      ),
      status: "Blocked",
      tone: "destructive",
    },
    {
      name: "not started, from a server before the codes",
      result: JSON.stringify(
        "Refused. No subagent was started: this answer has started 100 subagents, the most one answer may. Do the rest of the work yourself.",
      ),
      status: "Not started",
      tone: "muted",
    },
    {
      name: "an answer nothing here knows",
      result: JSON.stringify({ report: "Plant garlic in season." }),
      status: "Ended · 1 step",
      tone: "muted",
    },
    {
      // A connected Bot's part, its result from before every ending named its model steps.
      name: "given to another Bot, connected over AG-UI",
      result: result({ answer: "Done.", steps: 2, bot: "Field Desk" }),
      status: "Field Desk · Done · 1 step",
      tone: "muted",
    },
  ];
  for (const { name, result, busy, thread, status, word, tone } of cases) {
    const subtask = { ...answered, result: result ?? answered.result };
    const view = await draw(
      subtask,
      { settled: result !== undefined, busy: busy ?? false },
      thread ?? (result === stoppedByPerson ? null : answered.subagent),
    );
    const subtasks = await view.findByRole("list", { name: "Subtasks" });
    const summary = () =>
      subtasks.querySelector(":scope > li summary") as HTMLElement;
    // A stopped one says Stopped until its thread is read: read, it must still say so.
    if (result === stoppedByPerson && thread)
      await waitFor(() => expect(threadReads).toBeGreaterThan(0));
    // Its status is the line's last part: how it ended, then its model steps.
    await waitFor(
      () =>
        expect({
          name,
          status: summary().lastElementChild?.lastElementChild?.textContent,
        }).toEqual({
          name,
          status,
        }),
      { timeout: 3_000 },
    );
    const label = within(summary()).getByText(word ?? status);
    if (tone)
      expect({ name, tone: label.className }).toEqual({
        name,
        tone: expect.stringContaining(
          tone === "muted" ? "text-muted-foreground" : `text-${tone}`,
        ),
      });
    // "Didn't finish" is a real failure's word, and nobody else's.
    expect({
      name,
      didntFinish: view.queryAllByText("Didn't finish").length,
    }).toEqual({
      name,
      didntFinish: name.startsWith("a real failure") ? 1 : 0,
    });
    cleanup();
    forgetOpenedLines();
    queryClient.clear();
    served.clear();
  }
}, 60_000);

test("subtasks started together are one list of rows while their turn runs, each with its own chevron", async () => {
  // Two calls in one step, neither answered yet: the second row is drawn under the first.
  const first = answered;
  const second = { ...handedBack, parentThreadId: answered.parentThreadId };
  const view = await draw(first, { settled: false, busy: true }, [
    ...first.subagent.slice(0, 2),
  ]);
  view.rerender(
    wrap(
      first.parentThreadId,
      <ChatTranscript
        busy
        messages={[
          ...turn(first, false),
          {
            id: "second-call",
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: second.call.id,
                type: "function",
                function: {
                  name: second.call.name,
                  arguments: second.call.args,
                },
              },
            ],
          },
        ]}
        restoring={false}
      />,
    ),
  );
  // One list, a row each, each opening on its own: no line over them that counts them.
  const subtasks = await view.findByRole("list", { name: "Subtasks" });
  await waitFor(() =>
    expect(within(subtasks).getAllByText("Subtask")).toHaveLength(2),
  );
  expect(
    subtasks.querySelectorAll(":scope > li > details > summary"),
  ).toHaveLength(2);
  expect(view.queryByText(/Working on \d+ subtasks/)).toBeNull();
  expect(view.queryByText("Not completed")).toBeNull();
});

/*
 * FOUND ON OPENBOT CLOUD, in a phone's browser: a Bot gave each row of a table to a subtask, and for
 * minutes each line said only "Working", which reads the same as a Bot that has stopped. Its row,
 * closed, says what it was asked, the step it is on and how many it has taken, and keeps up.
 */
test("while it works, its row shows what it was asked, the step it is on and how many it has taken", async () => {
  /*
   * The clock pinned before the row's first read, so the read below comes exactly a poll's interval
   * after it, on one clock (tests/real-clock-bounds.test.ts): pinned from a real reading taken here,
   * the read it is compared with could have been taken a moment later.
   */
  const started = Date.parse("2026-12-10T09:00:00.000Z");
  setSystemTime(new Date(started));
  const threadId = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  const view = await draw(answered, { settled: false, busy: true }, [
    ...answered.subagent.slice(0, 2),
  ]);
  // Nothing opened: the row is closed, and says all of it.
  const subtasks = await view.findByRole("list", { name: "Subtasks" });
  const row = () =>
    within(subtasks.querySelector(":scope > li summary") as HTMLElement);
  expect(row().getByText(/For customer account Birch Labs/)).toBeTruthy();
  expect(await row().findByText("List open tickets · 1 step")).toBeTruthy();
  expect(
    (subtasks.querySelector(":scope > li > details") as HTMLDetailsElement)
      .open,
  ).toBe(false);

  // The subagent takes another step: the row catches up without being opened.
  served.set(threadId, [
    ...answered.subagent.slice(0, 2),
    {
      id: "more",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "third-call",
          type: "function",
          function: { name: "get_account_notes", arguments: "{}" },
        },
      ],
    },
  ]);
  /*
   * The row's next read. In the browser it comes every few seconds on its own; under this test's
   * DOM the query library loaded before the window existed and keeps no timers, so the read is asked
   * for here, as its timer would, once a poll's interval has gone by.
   */
  setSystemTime(new Date(started + SUBAGENT_POLL_MS));
  await queryClient.refetchQueries({ queryKey: ["subagents"] });
  setSystemTime();
  expect(
    await row().findByText(
      /^(Get account notes|Getting account notes) · 2 steps$/,
    ),
  ).toBeTruthy();

  // Done: it says how many steps it took, and nothing says it is working.
  view.rerender(
    wrap(
      answered.parentThreadId,
      <ChatTranscript
        busy={false}
        messages={turn(answered, true)}
        restoring={false}
      />,
    ),
  );
  expect(await view.findByText(/\d+ steps?$/)).toBeTruthy();
  expect(view.queryByText(/^Working/)).toBeNull();
}, 30_000);

/** A subagent deep into its work: hundreds of steps, each a call and its answer. */
function longThread(steps: number): unknown[] {
  return [
    ...answered.subagent.slice(0, 1),
    ...Array.from({ length: steps }, (_, step) => [
      {
        id: `step-${step}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: `call-${step}`,
            type: "function",
            function: {
              name: "get_account_notes",
              arguments: JSON.stringify({ page: step }),
            },
          },
        ],
      },
      {
        id: `answer-${step}`,
        role: "tool",
        toolCallId: `call-${step}`,
        content: JSON.stringify({
          notes: "A note on the account. ".repeat(40),
        }),
      },
    ]).flat(),
  ];
}

/*
 * A LONG SUBAGENT'S STEPS SHOW, HOWEVER LONG ITS THREAD TAKES TO READ. Its row read the thread with
 * the 1.5 s deadline a message waiting to be sent can afford, and asked again 1.5 s later. A thread
 * the store takes three seconds to build was given up every time, so the row said nothing, and the
 * store went on building every read nobody waited for.
 */
test("a working subagent with hundreds of steps, whose thread takes seconds to read, shows its steps", async () => {
  buildMs = 3_000;
  const view = await draw(
    answered,
    { settled: false, busy: true },
    longThread(300),
  );
  const subtasks = await view.findByRole("list", { name: "Subtasks" });
  expect(
    await within(subtasks).findByText(/ · 300 steps$/, {}, { timeout: 6_000 }),
  ).toBeTruthy();
}, 15_000);

/*
 * ONE READ EVERY FIVE SECONDS, WHEREVER IT SHOWS. The row opened read the thread every 1.5 s, and its
 * line in the folded turn every 5 s on a timer of its own: about fifty builds of the whole thread a
 * minute while a person watched one subagent work.
 */
test("a working subagent shown opened and closed is read once every five seconds, not fifty times a minute", async () => {
  const clock = queryClock({ moveDate: true });
  try {
    const view = await draw(
      answered,
      { settled: false, busy: true },
      longThread(40),
    );
    await clock.pass(10);
    await subtaskRow(view);
    await clock.pass(10);
    const from = threadReads;
    await clock.pass(60_000);
    expect(threadReads - from).toBeLessThanOrEqual(
      60_000 / SUBAGENT_POLL_MS + 1,
    );
    expect(threadReads - from).toBeGreaterThan(0);
  } finally {
    clock.stop();
  }
}, 15_000);

test("a subtask started beside a search is a row of its own while the turn runs, the search in the turn's line", async () => {
  served.set(
    await subagentThreadId(answered.parentThreadId, answered.call.id),
    answered.subagent.slice(0, 2),
  );
  const view = render(
    wrap(
      answered.parentThreadId,
      <ChatTranscript
        busy
        messages={[
          {
            id: "ask",
            role: "user",
            content: "Which account needs attention?",
          },
          {
            id: "calls",
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "search",
                type: "function",
                function: {
                  name: "search_tools",
                  arguments: JSON.stringify({ query: "accounts" }),
                },
              },
              {
                id: answered.call.id,
                type: "function",
                function: {
                  name: answered.call.name,
                  arguments: answered.call.args,
                },
              },
            ],
          },
        ]}
        restoring={false}
      />,
    ),
  );
  // The subtask: a row of its own, out of the turn's line, with nothing of the search in it.
  const subtasks = await view.findByRole("list", { name: "Subtasks" });
  expect(within(subtasks).getAllByText("Subtask")).toHaveLength(1);
  expect(subtasks.textContent).not.toMatch(/for a tool/);
  // The search: in the turn's one line, which says it and has no subtask in it.
  const line = view.container.querySelector(
    '[data-slot="worked-for"][data-running] summary',
  );
  expect(line?.textContent).toContain("Looking for a tool");
  expect(
    view.container
      .querySelector('[data-slot="worked-for"]')
      ?.querySelector('[aria-label="Subtasks"]'),
  ).toBeNull();
});
