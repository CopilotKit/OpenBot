/**
 * A Bot's steps say what the web app's transcript says of them: one line a step, in its words for the tool, with what
 * the step was done to beside it, and never what the tool answered.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { asMessages, type LiveRuns, reduce } from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";
import {
  kindOf,
  knownCalls,
  NO_CALLS,
  stepLine,
  stepIssues,
  stepLines,
  summarise,
} from "../src/run-steps";

const play = (events: LiveEvent[], from: LiveRuns = []) =>
  events.reduce(reduce, from);
/** One call of run r1, from its start to its answer. */
const call = (
  id: string,
  name: string,
  args: unknown,
  answer?: { messageId: string; content: string },
): LiveEvent[] => [
  { type: "TOOL_CALL_START", toolCallId: id, toolCallName: name },
  { type: "TOOL_CALL_ARGS", toolCallId: id, delta: JSON.stringify(args) },
  { type: "TOOL_CALL_END", toolCallId: id },
  ...(answer
    ? [{ type: "TOOL_CALL_RESULT", toolCallId: id, ...answer, role: "tool" }]
    : []),
];
const read = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
  more: Partial<ConversationMessage> = {},
): ConversationMessage => ({
  id,
  role,
  personId: null,
  botId: "b1",
  text,
  status: "completed",
  createdAt: "2026-11-30T10:00:00.000Z",
  ...more,
});

/** What a fetch tool answers: a whole page, as it was written for the Bot. */
const ARTICLE =
  '{"content":"# The best pizza in Naples\\n\\nNaples is the home of pizza.\\n\\n## Where to go\\n\\n…"}';
const SEARCHED =
  '{"results":[{"title":"Pizza","url":"https://example.com/pizza"}]}';

const run = play([
  { type: "RUN_STARTED", runId: "r1" },
  ...call(
    "c1",
    "mcp__exa__web_search_exa",
    { query: "best pizza\nin Naples" },
    { messageId: "t1", content: SEARCHED },
  ),
  ...call(
    "c2",
    "mcp__parallel__web_fetch",
    {
      urls: ["https://www.example.com/pizza", "https://other.org/a"],
    },
    { messageId: "t2", content: ARTICLE },
  ),
  { type: "RUN_FINISHED", runId: "r1" },
]);
const known = knownCalls(NO_CALLS, run);

test("a step read back never says what the tool answered", () => {
  const lines = stepLines(
    [read("t9", "tool", ARTICLE), read("t8", "tool", "x".repeat(5000))],
    NO_CALLS,
  );
  expect(lines).toMatchObject([
    { label: "Used a tool" },
    { label: "Used a tool" },
  ]);
  expect(JSON.stringify(lines)).not.toContain("pizza");
});

test("a step read back is named by the call its answer came from, with what it was done to", () => {
  expect(
    stepLines(
      [read("t1", "tool", SEARCHED), read("t2", "tool", ARTICLE)],
      known,
    ),
  ).toMatchObject([
    { label: "Search the web", detail: "best pizza in Naples" },
    { label: "Read web pages", detail: "example.com and 1 more" },
  ]);
});

test("on a line of its own, a search that is over reads as done and names nothing beside it", () => {
  expect(stepLines([read("t1", "tool", SEARCHED)], known)).toMatchObject([
    { label: "Searched the web" },
  ]);
});

test("a step read back under an id of its own is found by its answer, unless calls that differ answered the same", () => {
  expect(
    stepLines([read("other", "tool", ` ${ARTICLE}\n`)], known),
  ).toMatchObject([{ label: "Read web pages" }]);
  const twice = knownCalls(
    known,
    play([
      { type: "RUN_STARTED", runId: "r2" },
      ...call(
        "c3",
        "computer_click",
        {},
        { messageId: "t3", content: ARTICLE },
      ),
    ]),
  );
  expect(stepLines([read("other", "tool", ARTICLE)], twice)).toMatchObject([
    { label: "Used a tool" },
  ]);
  // Its own id still names it.
  expect(stepLines([read("t2", "tool", ARTICLE)], twice)).toMatchObject([
    { label: "Read web pages" },
  ]);
});

test("a reply that only called tools is said once: by its steps when they follow it, else by itself", () => {
  const reply = read("m1", "bot", "", { toolCalls: 2 });
  expect(
    stepLines(
      [reply, read("t1", "tool", SEARCHED), read("t2", "tool", ARTICLE)],
      known,
    ),
  ).toHaveLength(2);
  expect(stepLines([reply], known)).toMatchObject([{ label: "Used 2 tools" }]);
  expect(
    stepLines([read("m2", "bot", "", { toolCalls: 1 })], known),
  ).toMatchObject([{ label: "Used a tool" }]);
});

test("a live run's steps keep their words, and say what they were done to once their call is known", () => {
  const going = play([
    { type: "RUN_STARTED", runId: "r3" },
    ...call(
      "c4",
      "computer_run_command",
      { command: "ls -la\n  /tmp" },
      { messageId: "t4", content: "total 0" },
    ),
    ...call(
      "c5",
      "mcp__composio-gmail__GMAIL_SEND_EMAIL",
      { to: "a@b.c" },
      {
        messageId: "t5",
        content: '{"ok":true}',
      },
    ),
  ]);
  const steps = asMessages(going, []).filter((m) => m.role === "tool");
  // Newest first, as the API lists them: the steps of one row are oldest first.
  const row = steps.filter((m) => m.status !== "running").reverse();
  expect(stepLines(row, NO_CALLS).map((line) => line.label)).toEqual([
    "Ran a command",
    "Send email",
  ]);
  expect(stepLines(row, knownCalls(NO_CALLS, going))).toMatchObject([
    { label: "Ran a command", detail: "ls -la /tmp" },
    { label: "Send email", detail: "Gmail" },
  ]);
});

/*
 * A LIVE STEP SAYS HOW IT ENDED, NOT ONLY WHAT IT WAS (review of OpenBot PR 3985): while a run was still going, a step
 * that was over took its words from the tool's name alone, so a Windows step with no computer read "Opened program"
 * and a refused send read "Send email" until the run ended and the steps were read back. Read now as a step read back
 * is: by its answer.
 */
test("a live step that didn't happen says so before its run ends, as one read back does", () => {
  const going = play([
    { type: "RUN_STARTED", runId: "r6" },
    ...call(
      "c7",
      "desktop_launch_app",
      { path: "notepad.exe" },
      {
        messageId: "t7",
        content:
          '{"ok":false,"notPerformed":true,"reason":"The person has no Windows computer yet, so nothing was done."}',
      },
    ),
    ...call(
      "c8",
      "mcp__composio-gmail__GMAIL_SEND_EMAIL",
      { to: "a@b.c" },
      {
        messageId: "t8",
        content: "Refused. Sending email is off for this Bot.",
      },
    ),
    ...call(
      "c9",
      "desktop_launch_app",
      { path: "notepad.exe" },
      { messageId: "t9", content: '{"ok":true,"outcome":"confirmed"}' },
    ),
  ]);
  const row = asMessages(going, [])
    .filter((m) => m.role === "tool" && m.status !== "running")
    .reverse();
  expect(
    stepLines(row, knownCalls(NO_CALLS, going)).map(({ label, outcome }) => ({
      label,
      outcome,
    })),
  ).toEqual([
    { label: "Didn't open program", outcome: "failed" },
    { label: "Blocked: Send email", outcome: "refused" },
    { label: "Opened program", outcome: undefined },
  ]);
});

test("a question's answer is no step: its card is drawn", () => {
  const asked = knownCalls(
    NO_CALLS,
    play([
      { type: "RUN_STARTED", runId: "r4" },
      ...call(
        "q1",
        "askChoice",
        { question: "Which?" },
        { messageId: "t6", content: '{"choice":"production"}' },
      ),
    ]),
  );
  expect(
    stepLines([read("t6", "tool", '{"choice":"production"}')], asked),
  ).toEqual([]);
});

test("calls already kept are kept as they are, so nothing is drawn again for a reply's words", () => {
  expect(knownCalls(known, run)).toBe(known);
  const writing = play(
    [
      { type: "TEXT_MESSAGE_START", runId: "r1", messageId: "m9" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m9", delta: "Here." },
    ],
    run,
  );
  expect(knownCalls(known, writing)).toBe(known);
  // A call whose arguments are still arriving is not kept yet.
  const half = play([
    { type: "RUN_STARTED", runId: "r5" },
    { type: "TOOL_CALL_START", toolCallId: "c6", toolCallName: "x" },
  ]);
  expect(knownCalls(NO_CALLS, half)).toBe(NO_CALLS);
});

test("a step's line names what it was done to as the web app's list does", () => {
  expect(
    stepLine({
      name: "computer_write_file",
      args: '{"path":"notes.txt"}',
    }),
  ).toMatchObject({ label: "Saved a file", detail: "notes.txt" });
  expect(
    stepLine({ name: "mcp__parallel__web_fetch", args: '{"url":"nope"}' }),
  ).toMatchObject({ label: "Read web pages", detail: "nope" });
  // OpenBot's own page read names the site it read, as the web app's list does.
  expect(
    stepLine({
      name: "openbot_web_fetch",
      args: '{"url":"https://patch-diff.githubusercontent.com/raw/a/b/pull/1.diff"}',
    }),
  ).toMatchObject({
    kind: "fetch",
    detail: "patch-diff.githubusercontent.com",
  });
  expect(
    stepLine({ name: "mcp__exa__web_search_exa", args: "{not json" }),
  ).toMatchObject({ label: "Search the web" });
  expect(
    stepLine({
      name: "mcp__exa__web_search_exa",
      args: '{"search_queries":["", "pizza"]}',
    }),
  ).toMatchObject({ label: "Search the web", detail: "pizza" });
});

test("each step has its kind, which picks its icon as the web app's list does", () => {
  expect(kindOf("mcp__exa__web_search_exa")).toBe("search");
  expect(kindOf("computer_run_command")).toBe("command");
  expect(kindOf("computer_write_file")).toBe("saved");
  expect(kindOf("computer_read_file")).toBe("file");
  expect(kindOf("computer_list_files")).toBe("directory");
  expect(kindOf("computer_navigate")).toBe("browser");
  expect(kindOf("run_subagent")).toBe("subtask");
  expect(kindOf("save_memory")).toBe("tool");
});

/*
 * FOUND ON STAGING (16 Dec): a folded line counted steps that never happened as if they had. The line counts a step
 * that didn't happen only while it names it beside the count ("1 issue"), as Claude Code says "Read 3 files · 1
 * failed". A subtask OpenBot didn't start is not an issue, so it is not counted either.
 */
test("a folded line counts a step that didn't happen only with the issue named beside it", () => {
  const answers = {
    u1: "Refused. No subagent was started (one-round): one round of subtasks per task.",
    u2: '{"answer":"April is summarised.","threadId":"t2","steps":3}',
    u3: "Refused. Reading notes is turned off.",
    u4: '{"ok":true,"content":"buy milk"}',
  };
  const steps = play([
    { type: "RUN_STARTED", runId: "r1" },
    ...call(
      "s1",
      "run_subagent",
      { task: "Summarise the March invoices." },
      { messageId: "u1", content: answers.u1 },
    ),
    ...call(
      "s2",
      "run_subagent",
      { task: "Summarise the April invoices." },
      { messageId: "u2", content: answers.u2 },
    ),
    ...call(
      "f1",
      "computer_read_file",
      { path: "notes/missing.txt" },
      { messageId: "u3", content: answers.u3 },
    ),
    ...call(
      "f2",
      "computer_read_file",
      { path: "notes/todo.txt" },
      { messageId: "u4", content: answers.u4 },
    ),
    { type: "RUN_FINISHED", runId: "r1" },
  ]);
  // Read back, as a reopened conversation reads them: each step's own answer.
  const lines = stepLines(
    Object.entries(answers).map(([id, text]) => read(id, "tool", text)),
    knownCalls(NO_CALLS, steps),
  );
  expect(lines.map((line) => line.outcome)).toEqual([
    "not-started",
    undefined,
    "refused",
    undefined,
  ]);
  // Two reads, one of them the issue beside the count; one subtask, the one that ran.
  expect(summarise(lines)).toMatch(/\b2 files\b/);
  expect(summarise(lines)).toMatch(/\ba subtask\b/);
  expect(stepIssues(lines)).toBe("1 issue");
});

test("a run of steps is said in one phrase, counted by kind, as the web app's folded line says it", () => {
  expect(
    summarise([
      { label: "Search the web", kind: "search" },
      { label: "Read web pages", kind: "fetch", pages: 2 },
      { label: "Opened page", kind: "fetch" },
    ]),
  ).toBe("Searched the web and read 3 pages");
  expect(
    summarise([
      { label: "Ran a command", kind: "command" },
      { label: "Ran a command", kind: "command" },
      { label: "Read a file", kind: "file" },
    ]),
  ).toBe("Read 1 file and ran 2 commands");
  expect(
    summarise([
      { label: "Send email", kind: "connector", app: "Gmail" },
      { label: "Used a tool", kind: "tool" },
    ]),
  ).toBe("Used Gmail and used 1 tool");
  expect(
    summarise([
      { label: "Send email", kind: "connector", app: "Gmail" },
      { label: "Read email", kind: "connector", app: "Gmail" },
      { label: "Post a message", kind: "connector", app: "Slack" },
    ]),
  ).toBe("Used 2 connectors");
});
