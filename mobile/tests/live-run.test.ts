/**
 * What a Bot is doing, from its run's AG-UI events: thinking first, each step as it takes it, its words as they come,
 * and nothing drawn twice once the messages read back hold it.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import {
  ahead,
  arriving,
  asMessages,
  caughtUp,
  failedBefore,
  idle,
  type LiveRuns,
  liveAnswers,
  liveStep,
  reduce,
  sentAgain,
  settle,
  stepWords,
  stopOffer,
} from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";

const started = (runId: string): LiveEvent => ({ type: "RUN_STARTED", runId });
const start = (runId: string, messageId: string): LiveEvent => ({
  type: "TEXT_MESSAGE_START",
  runId,
  messageId,
  role: "assistant",
});
const words = (messageId: string, delta: string): LiveEvent => ({
  type: "TEXT_MESSAGE_CONTENT",
  messageId,
  delta,
});
const finished = (runId: string): LiveEvent => ({
  type: "RUN_FINISHED",
  runId,
});
const play = (events: LiveEvent[], from: LiveRuns = []) =>
  events.reduce(reduce, from);
const bot = (id: string, text: string): ConversationMessage => ({
  id,
  role: "bot",
  personId: null,
  botId: "b1",
  text,
  status: "completed",
  createdAt: "2026-11-26T10:00:00.000Z",
});

test("a run that has started and said nothing yet is one reply at work", () => {
  const [working] = asMessages(play([started("r1")]), []);
  expect(working).toMatchObject({ role: "bot", status: "running", text: "" });
});

test("a reply's words add up as they come, even from events that name no run", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Hello"),
    words("m1", ", there"),
  ]);
  expect(asMessages(runs, [])).toEqual([
    expect.objectContaining({
      id: "m1",
      text: "Hello, there",
      status: "running",
    }),
  ]);
});

test("a reply is drawn as it comes even when the run's start never reached the phone", () => {
  // The phone joins a moment after it sends, and the gateway may not replay the start of the run under way.
  const runs = play([
    { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
    words("m1", "Here are "),
    words("m1", "today's headlines"),
  ]);
  expect(asMessages(runs, [])).toEqual([
    expect.objectContaining({
      id: "m1",
      text: "Here are today's headlines",
      status: "running",
    }),
  ]);
  const over = play([finished("r9")], runs);
  expect(over.map((run) => run.ended)).toEqual([true]);
});

test("a run an event names is taken up even if its start never came", () => {
  const runs = play([start("r2", "m2"), words("m2", "Hi")]);
  expect(runs.map((run) => run.id)).toEqual(["r2"]);
  expect(play([finished("r2")], runs)[0]?.ended).toBe(true);
});

test("a step from a run whose start never came is drawn as it goes", () => {
  const runs = play([
    {
      type: "TOOL_CALL_START",
      toolCallId: "t1",
      toolCallName: "web_search",
      parentMessageId: "m1",
    },
  ]);
  const [step] = asMessages(runs, []);
  expect(step).toMatchObject({ role: "tool", status: "running" });
});

test("words after a run ended start a new one instead of joining the old", () => {
  const before = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Done."),
    finished("r1"),
  ]);
  const after = play([words("m2", "Next reply")], before);
  expect(after).toHaveLength(2);
  expect(after[0]?.messages.map((item) => item.text)).toEqual(["Done."]);
  expect(after[1]).toMatchObject({ ended: false });
});

test("the run the join token named is drawn once the replay is over, and takes what it says next", () => {
  const joined = caughtUp([], "r5");
  expect(joined.map((run) => run.id)).toEqual(["r5"]);
  const saying = play([words("m5", "Working on it")], joined);
  expect(saying).toHaveLength(1);
  expect(saying[0]?.messages.map((item) => item.text)).toEqual([
    "Working on it",
  ]);
  expect(caughtUp(saying, "r5")).toHaveLength(1);
});

test("when the gateway says nothing is running, every run drawn as live is over", () => {
  const runs = play([started("r1"), start("r1", "m1"), words("m1", "Half")]);
  expect(idle(runs).map((run) => run.ended)).toEqual([true]);
  const ended = idle(runs);
  expect(idle(ended)).toBe(ended);
});

test("reasoning and events of a type it doesn't know change nothing", () => {
  const runs = play([started("r1")]);
  expect(
    play(
      [
        { type: "REASONING_START", runId: "r1" },
        { ...start("r1", "rs1"), role: "reasoning" },
        { type: "SOMETHING_NEW", runId: "r1" },
      ],
      runs,
    ),
  ).toEqual(runs);
});

test("what the thread replayed keeps only the run still in progress", () => {
  const replayed = play([
    started("old"),
    start("old", "m0"),
    words("m0", "Done long ago."),
    finished("old"),
    started("now"),
    start("now", "m1"),
    words("m1", "Half"),
  ]);
  expect(caughtUp(replayed).map((run) => run.id)).toEqual(["now"]);
});

test("an ended run stays drawn until the messages are read again, and then goes", () => {
  const ended = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Hi."),
    finished("r1"),
  ]);
  expect(asMessages(ended, []).map((message) => message.text)).toEqual(["Hi."]);
  expect(settle(ended)).toEqual([]);
});

test("a reply the messages already hold is not drawn again", () => {
  const runs = play([started("r1"), start("r1", "m1"), words("m1", "Hi.")]);
  expect(asMessages(runs, [bot("m1", "Hi.")])).toEqual([]);
  // Read back under another id, a finished reply is known by what it says.
  expect(
    asMessages(play([finished("r1")], runs), [bot("other", "Hi.")]),
  ).toEqual([]);
});

test("a reply still being written is never taken for an older one that says the same so far", () => {
  const runs = play([started("r2"), start("r2", "m2"), words("m2", "Hi.")]);
  expect(
    asMessages(runs, [bot("m1", "Hi.")]).map((message) => message.id),
  ).toEqual(["m2"]);
});

test("runs come out newest first, as the API lists messages", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "First."),
    started("r2"),
  ]);
  expect(asMessages(runs, []).map((message) => message.id)).toEqual([
    "run:r2",
    "m1",
  ]);
});

const tool = (
  toolCallId: string,
  toolCallName: string,
  parentMessageId?: string,
): LiveEvent => ({
  type: "TOOL_CALL_START",
  toolCallId,
  toolCallName,
  ...(parentMessageId ? { parentMessageId } : {}),
});
const args = (toolCallId: string, delta: string): LiveEvent => ({
  type: "TOOL_CALL_ARGS",
  toolCallId,
  delta,
});
const toolEnd = (toolCallId: string): LiveEvent => ({
  type: "TOOL_CALL_END",
  toolCallId,
});

test("a card is drawn once its arguments read, and grows as more arrive", () => {
  const begun = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Here it is."),
    tool("c1", "showBarChart", "m1"),
  ]);
  // Nothing of its arguments yet: the reply has no card.
  expect(asMessages(begun, [])[0]?.components).toBeUndefined();
  const partly = play(
    [args("c1", '{"title":"Revenue","points":[{"label":"Sa')],
    begun,
  );
  expect(asMessages(partly, [])[0]).toMatchObject({
    id: "m1",
    text: "Here it is.",
    components: [
      {
        toolCallId: "c1",
        name: "showBarChart",
        arguments: { title: "Revenue", points: [{ label: "Sa" }] },
      },
    ],
  });
  expect(arriving(partly)).toEqual(new Set(["c1"]));
  const whole = play(
    [args("c1", 'les","value":120}]}'), toolEnd("c1")],
    partly,
  );
  expect(asMessages(whole, [])[0]?.components?.[0]?.arguments).toEqual({
    title: "Revenue",
    points: [{ label: "Sales", value: 120 }],
  });
  expect(arriving(whole).size).toBe(0);
});

test("a step the Bot takes is said while it is going, and as what it did once it is over", () => {
  const going = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Let me look."),
    tool("s1", "computer_click", "m2"),
    args("s1", '{"x":1}'),
  ]);
  // Newest first: the step under way, after what the Bot said before it. No empty reply stands in for m2.
  expect(
    asMessages(going, []).map(({ id, role, text, status }) => ({
      id,
      role,
      text,
      status,
    })),
  ).toEqual([
    {
      id: "step:s1",
      role: "tool",
      text: "Clicking on page",
      status: "running",
    },
    { id: "m1", role: "bot", text: "Let me look.", status: "running" },
  ]);
  expect(liveStep(asMessages(going, [])[0] as ConversationMessage)).toBe(
    "running",
  );
  // A step is not a card: nothing of it is half drawn.
  expect(arriving(going).size).toBe(0);

  const over = play(
    [{ type: "TOOL_CALL_RESULT", toolCallId: "s1", content: "ok" }],
    going,
  );
  const then = asMessages(over, []);
  // The step in the past tense, and the Bot thinking about what it got until it writes again: said as one more
  // step under way, so it takes the steps' own row and adds none.
  expect(then.map((message) => message.id)).toEqual([
    "step:thinking:r1",
    "step:s1",
    "m1",
  ]);
  expect(then[1]?.text).toBe("Clicked on page");
  expect(liveStep(then[1] as ConversationMessage)).toBe("over");
  expect(then[0]).toMatchObject({ role: "tool", text: "Thinking" });
  expect(liveStep(then[0] as ConversationMessage)).toBe("running");

  const writing = play([start("r1", "m3"), words("m3", "Done.")], over);
  expect(asMessages(writing, []).map((message) => message.id)).toEqual([
    "m3",
    "step:s1",
    "m1",
  ]);
});

test("as many steps as the read messages hold since the person last spoke are not said twice", () => {
  const runs = play([
    started("r1"),
    tool("s1", "computer_click", "m1"),
    { type: "TOOL_CALL_RESULT", toolCallId: "s1", content: "ok" },
    tool("s2", "computer_click", "m1"),
  ]);
  const person: ConversationMessage = {
    ...bot("p1", "Click it"),
    role: "person",
    botId: null,
  };
  const step = (id: string): ConversationMessage => ({
    ...bot(id, "Clicked on page"),
    role: "tool",
  });
  // The read messages hold the first click, in the server's own words for it, and an older step from before the
  // person spoke, which is not this run's.
  const read = [
    { ...step("t2"), text: "Clicked the Sign in button" },
    person,
    step("t1"),
  ];
  expect(asMessages(runs, read).map((message) => message.id)).toEqual([
    "step:s2",
  ]);
  // Every step it took is read back and the run is still going: it is thinking, and says so.
  const waiting = play(
    [{ type: "TOOL_CALL_RESULT", toolCallId: "s2", content: "ok" }],
    runs,
  );
  expect(
    asMessages(waiting, [step("t3"), ...read]).map((message) => message.id),
  ).toEqual(["step:thinking:r1"]);
  // With nothing read, both are said.
  expect(asMessages(runs, []).map((message) => message.id)).toEqual([
    "step:s2",
    "step:s1",
  ]);
});

test("a step in a run that ended is over, whether or not its result came", () => {
  const runs = play([
    started("r1"),
    tool("s1", "computer_click", "m1"),
    finished("r1"),
  ]);
  const [only] = asMessages(runs, []);
  expect(only).toMatchObject({
    id: "step:s1",
    text: "Clicked on page",
    status: "completed",
  });
});

test("a card in a message of its own is placed after what came before it, in order", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "First."),
    tool("c1", "showNotice", "m2"),
    args("c1", '{"title":"A"}'),
    tool("c2", "showQuote"),
    args("c2", '{"quote":"B"}'),
  ]);
  const [newest, oldest] = asMessages(runs, []);
  expect(oldest?.id).toBe("m1");
  // A call that names no message is part of the run's last one.
  expect(newest).toMatchObject({
    id: "m2",
    text: "",
    status: "running",
    components: [
      { toolCallId: "c1", name: "showNotice" },
      { toolCallId: "c2", name: "showQuote" },
    ],
  });
});

test("a card the read messages already hold is not drawn again, and one they lack stays", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Chart:"),
    tool("c1", "showBarChart", "m1"),
    args("c1", "{}"),
    tool("c2", "showPieChart", "m1"),
    args("c2", "{}"),
  ]);
  const readBack: ConversationMessage = {
    ...bot("m1", "Chart:"),
    components: [{ toolCallId: "c1", name: "showBarChart", arguments: {} }],
  };
  // The words are read back under the same id: only the card the read message lacks is left, on a line of its own.
  expect(asMessages(runs, [readBack])).toEqual([
    expect.objectContaining({
      id: "m1:components",
      text: "",
      components: [{ toolCallId: "c2", name: "showPieChart", arguments: {} }],
    }),
  ]);
  expect(
    asMessages(runs, [
      {
        ...readBack,
        components: [
          ...(readBack.components ?? []),
          { toolCallId: "c2", name: "showPieChart", arguments: {} },
        ],
      },
    ]),
  ).toEqual([]);
});

test("an ended run keeps a card with no words until the messages are read again", () => {
  const runs = play([
    started("r1"),
    tool("c1", "showTable"),
    args("c1", '{"title":"T"}'),
    toolEnd("c1"),
    finished("r1"),
  ]);
  expect(asMessages(runs, [])).toEqual([
    expect.objectContaining({
      id: "tools:c1",
      status: "completed",
      components: [
        { toolCallId: "c1", name: "showTable", arguments: { title: "T" } },
      ],
    }),
  ]);
  expect(arriving(runs).size).toBe(0);
});

test("what a live run's question was answered with is read from its result", () => {
  const runs = play([
    started("r1"),
    tool("q1", "askChoice"),
    args("q1", '{"title":"Where?"}'),
    toolEnd("q1"),
    { type: "TOOL_CALL_RESULT", toolCallId: "q1", content: '{"choice":"a"}' },
  ]);
  expect(liveAnswers(runs).get("q1")).toEqual({ kind: "choice", choice: "a" });
});

test("Stop is offered only where the server says so, in a one-Bot conversation, while a run is live, for every live run", () => {
  const one = { runStop: true, group: false };
  const runs = play([
    started("r1"),
    started("r2"),
    started("r3"),
    finished("r3"),
  ]);
  expect(
    stopOffer(runs, { runStop: false, group: false }, new Set()),
  ).toBeNull();
  // A group: the server keeps no run record there, so Stop could stop nothing.
  expect(stopOffer(runs, { runStop: true, group: true }, new Set())).toBeNull();
  expect(stopOffer(runs, one, new Set())).toEqual({
    runs: ["r1", "r2"],
    stopping: false,
  });
  // Asked already: those are ending, and only the rest would be stopped.
  expect(stopOffer(runs, one, new Set(["r1"]))).toEqual({
    runs: ["r2"],
    stopping: false,
  });
  expect(stopOffer(runs, one, new Set(["r1", "r2"]))).toEqual({
    runs: [],
    stopping: true,
  });
  expect(
    stopOffer(play([finished("r1"), finished("r2")], runs), one, new Set()),
  ).toBeNull();
  expect(stopOffer([], one, new Set())).toBeNull();
});

const runError = (runId: string, message?: string): LiveEvent => ({
  type: "RUN_ERROR",
  runId,
  ...(message ? { message } : {}),
});

test("a run that fails says why, as a failed reply after what it wrote", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Half"),
    runError("r1", "Connect your AI to use Bots."),
  ]);
  expect(asMessages(runs, [])).toEqual([
    expect.objectContaining({
      id: "error:r1",
      status: "failed",
      text: "Connect your AI to use Bots.",
    }),
    expect.objectContaining({ id: "m1", text: "Half" }),
  ]);
  // One that names no reason still says it failed.
  expect(asMessages(play([started("r2"), runError("r2")]), [])).toEqual([
    expect.objectContaining({ id: "error:r2", status: "failed" }),
  ]);
});

test("a failure stays once the messages are read again, unless they hold it, and goes once the person sends again", () => {
  const runs = settle(play([started("r1"), runError("r1", "No AI.")]));
  expect(asMessages(runs, []).map((message) => message.id)).toEqual([
    "error:r1",
  ]);
  expect(
    asMessages(runs, [{ ...bot("x", "No AI."), status: "failed" }]),
  ).toEqual([]);
  expect(sentAgain(runs)).toEqual([]);
});

test("a finished search reads as done, as the web app's line does", () => {
  expect(stepWords("mcp__exa__web_search_exa", true)).toBe("Search the web");
  expect(stepWords("mcp__exa__web_search_exa", false)).toBe("Searched the web");
  expect(stepWords("ask_person", true)).toBe("Asking you");
  expect(stepWords("ask_person", false)).toBe("Asked you");
});

test("a reply the run is ahead of is drawn from the run, and the read copy is left out", () => {
  const runs = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Paris today: foggy, with a high of 8"),
  ]);
  // The server has only the start of the reply the run is still writing.
  const partial: ConversationMessage = {
    ...bot("m1", "Paris today: fog"),
    status: "running",
  };
  expect(
    asMessages(runs, [partial]).map(({ id, text }) => ({ id, text })),
  ).toEqual([{ id: "m1", text: "Paris today: foggy, with a high of 8" }]);
  expect([...ahead(runs, [partial])]).toEqual(["m1"]);
  // Once what was read has caught up, the read copy is the one drawn.
  const whole = { ...partial, text: "Paris today: foggy, with a high of 8" };
  expect(asMessages(runs, [whole])).toEqual([]);
  expect(ahead(runs, [whole]).size).toBe(0);
});

test("a run that ended stays drawn until the read messages hold its reply in full", () => {
  // FOUND LIVE: for a few seconds after a run ended the server answered with the start of its reply, and the
  // reply on screen stepped back to it.
  const ended = play([
    started("r1"),
    start("r1", "m1"),
    words("m1", "Tokyo today: mostly sunny, with a high of 16"),
    finished("r1"),
  ]);
  const start_ = { ...bot("m1", "Tokyo today: mostly sun"), status: "running" };
  expect(settle(ended, [start_])).toHaveLength(1);
  expect([...ahead(ended, [start_])]).toEqual(["m1"]);
  expect(asMessages(ended, [start_]).map((message) => message.text)).toEqual([
    "Tokyo today: mostly sunny, with a high of 16",
  ]);
  // In full, by its id or said the same under another: the run goes.
  const full = bot("m1", "Tokyo today: mostly sunny, with a high of 16");
  expect(settle(ended, [full])).toEqual([]);
  expect(settle(ended, [{ ...full, id: "other" }])).toEqual([]);
  // A run still going is never let go, and without the messages every ended run is.
  expect(settle(play([started("r2")], ended), [full])).toHaveLength(1);
  expect(settle(ended)).toEqual([]);
});

test("a run that failed before the conversation was opened says why, and never over a run going or twice", () => {
  const WHY = "Claude couldn't read this conversation.";
  const said = failedBefore([], "r1", WHY);
  expect(asMessages(said, [])).toEqual([
    expect.objectContaining({ id: "error:r1", status: "failed", text: WHY }),
  ]);
  // Drawn already, in its own words: once.
  expect(failedBefore(said, "r1", "Something else.")).toBe(said);
  // It stays through a read of the messages, and goes once the person sends again.
  expect(settle(said, [])).toEqual(said);
  expect(sentAgain(said)).toEqual([]);
  // Another run going is what the conversation is about now.
  const going = play([started("r2")]);
  expect(failedBefore(going, "r1", WHY)).toBe(going);
});
