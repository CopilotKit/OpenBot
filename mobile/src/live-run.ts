/**
 * What a Bot is doing right now, from the AG-UI events of a conversation's live socket (./live-thread.ts), as the
 * conversation screen draws it and as the web app does: thinking from the moment a run starts, each step it takes as
 * it takes it ("Searching the web…", then "Searched the web"), its words as they come, and the cards it draws
 * (gallery components, ./gallery) as their arguments stream in over TOOL_CALL_START, _ARGS and _END.
 *
 * Only a run in progress is held here. A run that has ended is in the conversation's messages, read over REST as
 * before; the screen reads them again when a run ends and then lets the run go ({@link settle}). Until then a run that
 * ended is still drawn, so its words never blink out between the two.
 */
import type {
  ConversationMessage,
  DrawnComponent,
} from "./api/generated/model";
import { type Answer, answerOf, drawable, isDrawn } from "./gallery/drawn";
import { partialArguments } from "./gallery/partial-json";
import type { LiveEvent } from "./live-thread";
import { readToolName, researchRoleOfToolName } from "./shared-copy/tool-name";

type LiveMessage = { id: string; text: string };
/**
 * One of the Bot's tool calls, and the message it belongs to. A gallery component the phone draws is a card, drawn
 * from its arguments as they have arrived so far (streamed JSON). Any other call is a step the Bot takes: a line
 * that says what it is doing, and then what it did.
 */
type LiveTool = {
  id: string;
  name: string;
  args: string;
  messageId: string;
  /** TOOL_CALL_END came: its arguments are whole. */
  done: boolean;
  /** TOOL_CALL_RESULT came: the step is over. */
  answered: boolean;
  /** What the call answered, for a question the person was asked. */
  result?: string;
  /** The message the answer came in: the id the conversation's messages read the answer back by. */
  resultId?: string;
};

/** A step's id as a message's, so a row keeps its place from the step's start to its end. */
const STEP = "step:";

/** What a Bot at work with nothing to show for it yet is doing, as the web app says it. */
export const THINKING = "Thinking";

/**
 * A step in the web app's words: what the Bot is doing while it runs, and what it did once it is over. A search
 * is named for what it does, "Search the web", which finished would read as one still going: it reads
 * "Searched the web", as the web app's line does.
 */
export function stepWords(name: string, running: boolean): string {
  if (!running && researchRoleOfToolName(name) === "search")
    return "Searched the web";
  return readToolName(name, running).label;
}
export type LiveRun = {
  id: string;
  ended: boolean;
  messages: LiveMessage[];
  tools: LiveTool[];
  /** RUN_ERROR's message: why the run failed, drawn as a failed reply until the messages hold it. */
  error?: string;
};
/** The runs being drawn, oldest first. */
export type LiveRuns = LiveRun[];

const runOf = (event: LiveEvent): string | undefined => {
  const id = event.runId ?? event.run_id;
  return typeof id === "string" && id ? id : undefined;
};
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;
const messageOf = (event: LiveEvent) => text(event.messageId);
const toolOf = (event: LiveEvent) => text(event.toolCallId);

/**
 * The run an event belongs to: the one it names, else the one holding its tool call or its message (or the message a
 * tool call is part of), else the newest.
 */
function find(runs: LiveRuns, event: LiveEvent): number {
  const named = runOf(event);
  if (named) return runs.findIndex((run) => run.id === named);
  const tool = toolOf(event);
  if (tool) {
    const holder = runs.findIndex((run) =>
      run.tools.some((item) => item.id === tool),
    );
    if (holder >= 0) return holder;
  }
  for (const message of [messageOf(event), text(event.parentMessageId)]) {
    if (!message) continue;
    const holder = runs.findIndex((run) =>
      run.messages.some((item) => item.id === message),
    );
    if (holder >= 0) return holder;
  }
  return runs.length - 1;
}

/** The run with one of its tool calls changed. A call it doesn't hold changes nothing. */
function withTool(
  runs: LiveRuns,
  event: LiveEvent,
  change: (tool: LiveTool) => LiveTool,
): LiveRuns {
  const id = toolOf(event);
  const at = find(runs, event);
  if (!id || at < 0) return runs;
  const run = runs[at] as LiveRun;
  if (!run.tools.some((tool) => tool.id === id)) return runs;
  return withRun(runs, at, (held) => ({
    ...held,
    tools: held.tools.map((tool) => (tool.id === id ? change(tool) : tool)),
  }));
}

/** A tool call the Bot started, with the message it is part of: the one the event names, else its last. */
function started(runs: LiveRuns, event: LiveEvent): LiveRuns {
  const id = toolOf(event);
  const name = text(event.toolCallName);
  if (!id || !name) return runs;
  const at = find(runs, event);
  if (at < 0) return runs;
  return withRun(runs, at, (run) => {
    if (run.tools.some((tool) => tool.id === id)) return run;
    const parent =
      text(event.parentMessageId) ?? run.messages.at(-1)?.id ?? `tools:${id}`;
    const messages = run.messages.some((item) => item.id === parent)
      ? run.messages
      : [...run.messages, { id: parent, text: "" }];
    return {
      ...run,
      messages,
      tools: [
        ...run.tools,
        { id, name, args: "", messageId: parent, done: false, answered: false },
      ],
    };
  });
}

function withRun(
  runs: LiveRuns,
  index: number,
  change: (run: LiveRun) => LiveRun,
): LiveRuns {
  return runs.map((run, at) => (at === index ? change(run) : run));
}

/** How a run is named when its RUN_STARTED never reached the phone and its events name no run. */
const UNSTARTED = "unstarted:";

const fresh = (id: string): LiveRun => ({
  id,
  ended: false,
  messages: [],
  tools: [],
});

/**
 * The runs, with one to take this event where none would. The phone joins the thread a moment after it sends, when
 * the Bot's run is often under way already, and the gateway does not always replay that run's start: its words and
 * steps then arrive for a run the phone never saw begin. They were dropped, so nothing was drawn live and the reply
 * only appeared each time the messages were read again. Such a run is taken up from its first event instead: under
 * the id the event names, else as the newest run when that one is over.
 */
function adopted(runs: LiveRuns, event: LiveEvent): LiveRuns {
  const named = runOf(event);
  if (named)
    return runs.some((run) => run.id === named)
      ? runs
      : [...runs, fresh(named)];
  const tool = toolOf(event);
  const messages = [messageOf(event), text(event.parentMessageId)];
  const holds = runs.some(
    (run) =>
      (tool !== undefined && run.tools.some((item) => item.id === tool)) ||
      messages.some(
        (id) => id !== undefined && run.messages.some((item) => item.id === id),
      ),
  );
  if (holds || (runs.length > 0 && !runs[runs.length - 1]?.ended)) return runs;
  return [...runs, fresh(`${UNSTARTED}${messages[0] ?? tool ?? runs.length}`)];
}

/** The runs after one more event. Events of a type it doesn't know change nothing. */
export function reduce(runs: LiveRuns, event: LiveEvent): LiveRuns {
  switch (event.type) {
    case "RUN_STARTED": {
      const id = runOf(event);
      if (!id || runs.some((run) => run.id === id)) return runs;
      return [...runs, fresh(id)];
    }
    case "RUN_FINISHED":
    case "RUN_ERROR": {
      let at = find(runs, event);
      // A run taken up without its start was named for its first message: its end names the real id.
      if (at < 0)
        at = runs.findLastIndex(
          (run) => !run.ended && run.id.startsWith(UNSTARTED),
        );
      const error =
        event.type === "RUN_ERROR"
          ? (text(event.message)?.trim() ??
            "This reply stopped before it finished.")
          : undefined;
      return at < 0
        ? runs
        : withRun(runs, at, (run) => ({
            ...run,
            ended: true,
            ...(error ? { error } : {}),
          }));
    }
    case "TEXT_MESSAGE_START":
    case "TEXT_MESSAGE_CONTENT":
    case "TEXT_MESSAGE_CHUNK": {
      // A reply's words only: reasoning comes as events of its own, and a person's message is already drawn.
      if (typeof event.role === "string" && event.role !== "assistant")
        return runs;
      const id = messageOf(event);
      if (!id) return runs;
      const taken = adopted(runs, event);
      const at = find(taken, event);
      if (at < 0) return runs;
      const delta = typeof event.delta === "string" ? event.delta : "";
      return withRun(taken, at, (run) => {
        const held = run.messages.some((item) => item.id === id);
        if (!held)
          return { ...run, messages: [...run.messages, { id, text: delta }] };
        if (!delta) return run;
        return {
          ...run,
          messages: run.messages.map((item) =>
            item.id === id ? { ...item, text: item.text + delta } : item,
          ),
        };
      });
    }
    case "TOOL_CALL_START":
      return toolOf(event) && text(event.toolCallName)
        ? started(adopted(runs, event), event)
        : runs;
    case "TOOL_CALL_CHUNK": {
      // A chunk stands for START, ARGS and END in one: the first one of a call names it.
      const begun =
        toolOf(event) && text(event.toolCallName)
          ? started(adopted(runs, event), event)
          : runs;
      const delta = typeof event.delta === "string" ? event.delta : "";
      return delta
        ? withTool(begun, event, (tool) => ({
            ...tool,
            args: tool.args + delta,
          }))
        : begun;
    }
    case "TOOL_CALL_ARGS": {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (!delta) return runs;
      return withTool(runs, event, (tool) => ({
        ...tool,
        args: tool.args + delta,
      }));
    }
    case "TOOL_CALL_END":
      return withTool(runs, event, (tool) => ({ ...tool, done: true }));
    case "TOOL_CALL_RESULT": {
      const content = event.content;
      const resultId = messageOf(event);
      return withTool(runs, event, (tool) => ({
        ...tool,
        done: true,
        answered: true,
        ...(typeof content === "string" ? { result: content } : {}),
        ...(resultId ? { resultId } : {}),
      }));
    }
    default:
      return runs;
  }
}

/** A live component as a message carries it, once what has arrived of its arguments reads as an object. */
function drawnNow(tool: LiveTool): DrawnComponent | undefined {
  const args =
    tool.done && !tool.args.trim() ? {} : partialArguments(tool.args);
  return args
    ? { toolCallId: tool.id, name: tool.name, arguments: args }
    : undefined;
}

/** The cards whose arguments may still be arriving: one drawn from them holds what is half written. */
export function arriving(runs: LiveRuns): Set<string> {
  const out = new Set<string>();
  for (const run of runs) {
    if (run.ended) continue;
    for (const tool of run.tools)
      if (!tool.done && isDrawn(tool.name)) out.add(tool.id);
  }
  return out;
}

/**
 * The read messages a run is ahead of: a reply the server has only the start of, which the run is still writing
 * or has just finished. The screen draws the run's copy of each ({@link asMessages} hands it over under the same
 * id) and leaves these out, so a reply never steps back to an older, shorter reading of itself.
 */
export function ahead(
  runs: LiveRuns,
  read: readonly ConversationMessage[],
): Set<string> {
  const out = new Set<string>();
  const readText = new Map(read.map((message) => [message.id, message.text]));
  for (const run of runs) {
    for (const item of run.messages) {
      const text = readText.get(item.id);
      if (text !== undefined && text.length < item.text.length)
        out.add(item.id);
    }
  }
  return out;
}

/** Whether a message a live run made up is one of its steps, and whether that step is still going. */
export function liveStep(
  message: Pick<ConversationMessage, "id" | "role" | "status">,
): "running" | "over" | null {
  if (message.role !== "tool" || !message.id.startsWith(STEP)) return null;
  return message.status === "running" ? "running" : "over";
}

/** The tool call one of a live run's steps stands for, by its id; null for any other message. */
export function liveStepCall(
  message: Pick<ConversationMessage, "id" | "role">,
): string | null {
  return message.role === "tool" && message.id.startsWith(STEP)
    ? message.id.slice(STEP.length)
    : null;
}

/** What the person answered the questions a live run asked, by tool call. */
export function liveAnswers(runs: LiveRuns): Map<string, Answer> {
  const out = new Map<string, Answer>();
  for (const run of runs)
    for (const tool of run.tools) {
      const answer = answerOf(tool.result);
      if (answer) out.set(tool.id, answer);
    }
  return out;
}

/**
 * What Stop does now. Offered only where the server says runStop, in a conversation with one Bot (the server keeps no
 * run record for a group, and answers 404 for any of its runs), while a run is live here: the runs it stops, every live
 * one, less those already asked to stop. `stopping` is every live run asked already, ending on the server: the button
 * waits.
 */
export function stopOffer(
  runs: LiveRuns,
  where: { runStop: boolean; group: boolean },
  asked: ReadonlySet<string>,
): { runs: string[]; stopping: boolean } | null {
  if (!where.runStop || where.group) return null;
  const live = runs.filter((run) => !run.ended).map((run) => run.id);
  if (live.length === 0) return null;
  const left = live.filter((id) => !asked.has(id));
  return { runs: left, stopping: left.length === 0 };
}

/**
 * What the thread replayed when the socket joined, down to the runs still in progress: an ended one is in the messages.
 * `runId` is the run the join token said was under way: it is drawn even when the replay left out its start, so what
 * it says next has a run to go to.
 */
export function caughtUp(runs: LiveRuns, runId?: string | null): LiveRuns {
  const going = runs.filter((run) => !run.ended);
  if (!runId || runs.some((run) => run.id === runId)) return going;
  return [...going, fresh(runId)];
}

/** The gateway said no run is in progress in the thread (`stream_idle`): every run drawn as live is over. */
export function idle(runs: LiveRuns): LiveRuns {
  return runs.some((run) => !run.ended)
    ? runs.map((run) => (run.ended ? run : { ...run, ended: true }))
    : runs;
}

/**
 * The runs after the messages were read again: an ended run they hold goes. The server's copy of a reply can be
 * behind the run for a moment after it ends (it answers with the reply's start), so with `read` an ended run
 * stays until every reply it wrote is there in full, and is drawn from the run meanwhile: a reply never steps
 * back to a shorter reading of itself. Without `read`, every ended run goes, which is for a run whose reply the
 * messages never came to hold as the run wrote it.
 */
export function settle(
  runs: LiveRuns,
  read?: readonly ConversationMessage[],
): LiveRuns {
  // A run that failed stays, as its failure: the messages may not hold one (asMessages leaves it out if they do).
  if (!read) return runs.filter((run) => !run.ended || run.error);
  const length = new Map(
    read.map((message) => [message.id, message.text.length]),
  );
  const said = new Set(read.map((message) => message.text.trim()));
  const whole = (run: LiveRun) =>
    run.messages.every(
      (item) =>
        !item.text ||
        (length.get(item.id) ?? -1) >= item.text.length ||
        said.has(item.text.trim()),
    );
  return runs.filter((run) => !run.ended || run.error || !whole(run));
}

/** The runs once the person sends again: a failure they have seen goes, so it isn't drawn after what they sent. */
export function sentAgain(runs: LiveRuns): LiveRuns {
  return runs.filter((run) => !run.ended);
}

/**
 * The runs as messages, newest first as the API lists them, for the screen to put in front of the ones it read. A run
 * with no words yet is one Bot reply at work, which the screen draws as "Thinking…". Words the read messages already
 * hold (the same id, or a finished reply saying the same) are left out, so a reply is never drawn twice. A message
 * carries the components the Bot is drawing in it (`components`), less any a read message already has by its tool
 * call: those are drawn there. Still held there are the ones the read message lacks, on a message of their own.
 *
 * Each step the Bot takes follows the message it is part of, as a `tool` message in the web app's words for it
 * (./shared-copy/tool-name.js): `running` while it is going and said as what it is doing, then over and said as what
 * it did ({@link liveStep}). The read messages hold a step as the tool's answer and nothing else, which
 * ./run-steps.ts says in the same words as here, so as many of the steps that are over are left out as the read
 * messages hold since the person last spoke. After a step that is over, with nothing written yet, the Bot
 * is thinking again, which is said as one more step under way ({@link THINKING}), on the same row.
 */
export function asMessages(
  runs: LiveRuns,
  read: readonly ConversationMessage[],
): ConversationMessage[] {
  const ids = new Set(read.map((message) => message.id));
  const readText = new Map(read.map((message) => [message.id, message.text]));
  const said = new Set(
    read
      .filter((message) => message.role === "bot" && message.text)
      .map((message) => message.text.trim()),
  );
  const drawn = new Set(
    read.flatMap((message) =>
      drawable(message).map((component) => component.toolCallId),
    ),
  );
  const failedHere = new Set(
    read
      .filter(
        (message) => message.role === "bot" && message.status === "failed",
      )
      .map((message) => message.id),
  );
  // How many steps the read messages hold since the person last spoke (they are newest first). They are the
  // first steps of what the runs here did, in the server's words for them, so that many of the runs' steps that
  // are over are theirs to say, and are left out here.
  let stepsRead = 0;
  for (const message of read) {
    if (message.role === "person") break;
    if (message.role === "tool") stepsRead += 1;
  }
  const out: ConversationMessage[] = [];
  for (const run of runs) {
    const reply = (
      id: string,
      text: string,
      components: DrawnComponent[],
    ): ConversationMessage => ({
      id,
      role: "bot",
      personId: null,
      botId: null,
      text,
      status: run.ended ? "completed" : "running",
      createdAt: null,
      ...(components.length ? { components } : {}),
    });
    const shown: ConversationMessage[] = [];
    let waits = false;
    for (const item of run.messages) {
      const calls = run.tools.filter((tool) => tool.messageId === item.id);
      const components = calls
        .filter((tool) => isDrawn(tool.name) && !drawn.has(tool.id))
        .flatMap((tool) => drawnNow(tool) ?? []);
      const steps = calls.filter((tool) => !isDrawn(tool.name));
      // A reply still being written is never taken for an older one that says the same so far. One the read
      // messages hold by its id is theirs, unless the run is ahead of what was read of it: the screen then draws
      // this one in its place ({@link ahead}).
      const behind = (readText.get(item.id)?.length ?? 0) < item.text.length;
      const held =
        (ids.has(item.id) && !behind) ||
        (run.ended && Boolean(item.text) && said.has(item.text.trim()));
      // A message with no words yet is the Bot at work, unless its steps say what the work is.
      if (
        !held &&
        (item.text || components.length || (!run.ended && steps.length === 0))
      )
        shown.push(reply(item.id, item.text, components));
      else if (held && components.length)
        shown.push(reply(`${item.id}:components`, "", components));
      if (item.text || components.length) waits = false;
      for (const tool of steps) {
        const over = tool.answered || run.ended;
        // After a step that is over, with nothing after it, the Bot is thinking about what it got.
        waits = over;
        if (over && stepsRead > 0) {
          stepsRead -= 1;
          continue;
        }
        shown.push({
          ...reply(`${STEP}${tool.id}`, stepWords(tool.name, !over), []),
          role: "tool",
          status: over ? "completed" : "running",
        });
      }
    }
    // Between a step that is over and the words that follow it, the Bot is thinking: said on the steps' own row,
    // as one more step under way, so nothing is added to the page and taken away again.
    if (!run.ended && waits)
      shown.push({
        ...reply(`${STEP}thinking:${run.id}`, THINKING, []),
        role: "tool",
        status: "running",
      });
    // A run that failed says why, as a failed reply, unless the messages read back already do.
    if (
      run.error &&
      !said.has(run.error) &&
      !run.messages.some((item) => failedHere.has(item.id))
    )
      shown.push({
        ...reply(`error:${run.id}`, run.error, []),
        status: "failed",
      });
    if (shown.length === 0) {
      if (!run.ended && run.messages.length === 0)
        out.push(reply(`run:${run.id}`, "", []));
      continue;
    }
    out.push(...shown);
  }
  return out.reverse();
}
