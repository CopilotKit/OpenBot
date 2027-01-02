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
import { appPromptOf } from "./app-access";
import {
  type Answer,
  answerOf,
  drawable,
  drawnCall,
  isDrawn,
  type ToolCall,
} from "./gallery/drawn";
import type { LiveEvent } from "./live-thread";
import { SUGGEST_NEXT_STEP_TOOL, suggestedItemOf } from "./proactivity";
import {
  readToolName,
  researchRoleOfToolName,
  withoutOpenBotNotes,
} from "./shared-copy/tool-name";
import { runCancelled, TURN_STOPPED } from "./shared-copy/turn-stopped";

export { TURN_STOPPED };

type LiveMessage = { id: string; text: string };

/**
 * Said under a reply that failed without words of its own: what happened, and the one thing the person can do, typed
 * in the message box as on the web app's Continue (app/src/lib/copilot/failure-words.ts).
 */
export const REPLY_STOPPED =
  "This reply stopped before it finished. Ask the Bot to carry on.";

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
  /**
   * The run was stopped before it finished (RUN_FINISHED with AG-UI's `cancelled` outcome, or the server's last run
   * kept as `cancelled`): the quiet line {@link TURN_STOPPED} is drawn under it until the person sends again or
   * another run starts ({@link stoppedNote}).
   */
  stopped?: boolean;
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

/** A run whose stop is no longer said: a newer run is the last one. */
const unstopped = (run: LiveRun): LiveRun =>
  run.stopped ? { ...run, stopped: false } : run;

/**
 * A stopped run as it is kept once the messages hold what it wrote: its quiet line alone ({@link TURN_STOPPED}), under
 * the turn the messages draw. The same object when it is already so.
 */
const lineOnly = (run: LiveRun): LiveRun =>
  run.stopped &&
  run.ended &&
  run.messages.length === 0 &&
  run.tools.length === 0 &&
  !run.error
    ? run
    : { ...fresh(run.id), ended: true, stopped: true };

/** The id of the line said under a stopped run, as a message's: `stopped:<run>`. */
const STOPPED = "stopped:";

/** Whether a message a live run made up is the quiet line under a run that was stopped ({@link TURN_STOPPED}). */
export function stoppedNote(message: Pick<ConversationMessage, "id">): boolean {
  return message.id.startsWith(STOPPED);
}

/**
 * The quiet lines under stopped runs that are not said (../shared-copy/job-end.ts `runStopSaid`): in a job's
 * conversation, a run a take over ended was kept as stopped, as a Stop is. A run the person stopped here
 * (`stopsAsked`) is said whatever the job's record says.
 */
export function withoutStopsNotSaid<Message extends Pick<ConversationMessage, "id">>(
  messages: Message[],
  said: boolean,
  stopsAsked: ReadonlySet<string>,
): Message[] {
  if (said) return messages;
  const kept = messages.filter(
    (message) =>
      !stoppedNote(message) ||
      stopsAsked.has(message.id.slice(STOPPED.length)),
  );
  return kept.length === messages.length ? messages : kept;
}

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
      : [...runs.map(unstopped), fresh(named)];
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
  return [
    ...runs.map(unstopped),
    fresh(`${UNSTARTED}${messages[0] ?? tool ?? runs.length}`),
  ];
}

/** The runs after one more event. Events of a type it doesn't know change nothing. */
export function reduce(runs: LiveRuns, event: LiveEvent): LiveRuns {
  switch (event.type) {
    case "RUN_STARTED": {
      const id = runOf(event);
      if (!id || runs.some((run) => run.id === id)) return runs;
      // Only the last run's stop is said: a run that starts after one puts its line away, as the web app does.
      return [...runs.map(unstopped), fresh(id)];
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
          ? (text(event.message)?.trim() ?? REPLY_STOPPED)
          : undefined;
      // Stopped, by the person's Stop or on the server: no failure, said quietly (shared/turn-stopped.ts).
      const stopped = event.type === "RUN_FINISHED" && runCancelled(event);
      return at < 0
        ? runs
        : withRun(runs, at, (run) => ({
            ...run,
            ended: true,
            ...(error ? { error } : {}),
            ...(stopped ? { stopped } : {}),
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
        // Without OpenBot's notes to the model, as a stored step is read (`shownMessages`).
        ...(typeof content === "string"
          ? { result: withoutOpenBotNotes(content) }
          : {}),
        ...(resultId ? { resultId } : {}),
      }));
    }
    default:
      return runs;
  }
}

/** Keeps `value` as the newest under `key`, letting the oldest go past `most`. */
function keep<T>(kept: Map<string, T>, key: string, value: T, most: number) {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > most) kept.delete(kept.keys().next().value as string);
}

/**
 * The answer a step that is not a gallery component draws as a card of its own, or undefined for a step drawn as its
 * line: an app the step couldn't use carries the answer that names the app, as a step read back does
 * (./app-access.ts), and an item a Bot raised (`suggest_next_step`) carries the answer that names the item
 * (./proactivity.ts). A live run's step and a step a shared line saved are read alike.
 */
export function stepCard(call: ToolCall): string | undefined {
  return call.answered &&
    (appPromptOf(call.result, call.name) ||
      (call.name === SUGGEST_NEXT_STEP_TOOL && suggestedItemOf(call.result)))
    ? call.result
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
 * A run the screen was drawing before the socket went (`watched`) and that ended while it was away stays, and goes as
 * any ended run does ({@link settle}): the person was reading it. `runId` is the run the join token said was under
 * way: it is drawn even when the replay left out its start, so what it says next has a run to go to. Either may be
 * given alone in the second place.
 */
export function caughtUp(
  runs: LiveRuns,
  under?: string | null | ReadonlySet<string>,
  watched: ReadonlySet<string> = new Set(),
): LiveRuns {
  const runId = typeof under === "string" ? under : null;
  const kept = typeof under === "object" && under !== null ? under : watched;
  const going = runs.filter((run) => !run.ended || kept.has(run.id));
  if (!runId || runs.some((run) => run.id === runId)) return going;
  return [...going, fresh(runId)];
}

/** The gateway said no run is in progress in the thread (`stream_idle`): every run drawn as live is over. */
export function idle(runs: LiveRuns): LiveRuns {
  return runs.some((run) => !run.ended)
    ? runs.map((run) => (run.ended ? run : { ...run, ended: true }))
    : runs;
}

/** What the messages read hold of the runs, and whether they were read after the runs ended. */
export type Held = {
  read: readonly ConversationMessage[];
  /** The read began after the last run's end was heard. */
  afterEnd: boolean;
};

/**
 * Whether the messages hold what an ended run wrote: every reply in full, by its id (as long as the run wrote it, so a
 * reply never steps back to a shorter reading of itself) or, read after the end, by its words. A read made after the
 * end that holds any of its replies in full holds the run: what else it wrote is the read's to show, as a group keeps
 * only a Bot's last reply.
 */
function holds({ read, afterEnd }: Held, run: LiveRun): boolean {
  const { length, said } = indexOf(read);
  const written = run.messages.filter((item) => item.text);
  const kept = written.filter(
    (item) =>
      (length.get(item.id) ?? -1) >= item.text.length ||
      (afterEnd && said.has(item.text.trim())),
  ).length;
  return kept === written.length || (afterEnd && kept > 0);
}

/**
 * The runs after the messages were read again: an ended run is in them now, and goes. Handed what was read (`held`, or
 * the messages alone, taken as read after the end), it goes only once the messages hold what it wrote. The server keeps
 * a reply a moment after its run ends, and its copy can be behind the run (it answers with the reply's start), so a
 * read made at once may not hold it yet: the run stays drawn until one does, and its words never blink out or step
 * back. Without what was read, every ended run goes, which is for a run whose reply the messages never came to hold as
 * the run wrote it.
 */
export function settle(
  runs: LiveRuns,
  held?: Held | readonly ConversationMessage[],
): LiveRuns {
  const read: Held | undefined =
    held === undefined
      ? undefined
      : "afterEnd" in held
        ? held
        : { read: held, afterEnd: true };
  // A run that failed stays, as its failure: the messages may not hold one (asMessages leaves it out if they do).
  // A run that was stopped stays as its quiet line alone, until the person sends again or another run starts.
  let changed = false;
  const out = runs.flatMap((run) => {
    if (!run.ended || run.error || (read ? !holds(read, run) : false))
      return [run];
    const kept = run.stopped ? lineOnly(run) : undefined;
    if (kept !== run) changed = true;
    return kept ? [kept] : [];
  });
  return changed ? out : runs;
}

/** The runs once the person sends again: a failure they have seen goes, so it isn't drawn after what they sent. */
export function sentAgain(runs: LiveRuns): LiveRuns {
  return runs.filter((run) => !run.ended);
}

/**
 * The runs with one that failed before the socket joined, saying why as it did when it failed. One already drawn keeps
 * what it said; while another run is going, nothing older is said.
 */
export function failedBefore(
  runs: LiveRuns,
  runId: string,
  error: string,
): LiveRuns {
  if (runs.some((run) => !run.ended || (run.id === runId && run.error)))
    return runs;
  return [
    ...runs.filter((run) => run.id !== runId),
    { ...fresh(runId), ended: true, error },
  ];
}

/**
 * The runs with the thread's last run stopped before the socket joined, as the server keeps it (the join token's
 * `lastRun.outcome`, `cancelled`): its quiet line under the turn, as a stop heard live says it. One drawn already is
 * marked stopped, keeping what it wrote; while another run is going, nothing older is said.
 */
export function stoppedBefore(runs: LiveRuns, runId: string): LiveRuns {
  if (runs.some((run) => !run.ended)) return runs;
  const drawn = runs.find((run) => run.id === runId);
  if (drawn?.stopped) return runs;
  return [
    ...runs.filter((run) => run.id !== runId).map(unstopped),
    drawn
      ? { ...drawn, stopped: true }
      : { ...fresh(runId), ended: true, stopped: true },
  ];
}

/** What asMessages needs of the messages read, made once for each list it is handed. */
type ReadIndex = {
  ids: Set<string>;
  /** How long each message read is, by its id. */
  length: Map<string, number>;
  /** What the Bots' finished replies say. */
  said: Set<string>;
  /** The tool calls the messages already draw. */
  drawn: Set<string>;
  /** The Bot replies that failed. */
  failed: Set<string>;
  /**
   * How many steps the messages hold since the person last spoke (they are newest first). They are the first steps of
   * what the runs here did, in the server's words for them, so that many of the runs' steps that are over are theirs
   * to say.
   */
  stepsRead: number;
};
const indexes = new WeakMap<readonly ConversationMessage[], ReadIndex>();

function indexOf(read: readonly ConversationMessage[]): ReadIndex {
  const kept = indexes.get(read);
  if (kept) return kept;
  const index: ReadIndex = {
    ids: new Set(),
    length: new Map(),
    said: new Set(),
    drawn: new Set(),
    failed: new Set(),
    stepsRead: 0,
  };
  let sincePerson = true;
  for (const message of read) {
    index.ids.add(message.id);
    index.length.set(message.id, message.text.length);
    if (message.role === "person") sincePerson = false;
    if (sincePerson && message.role === "tool") index.stepsRead += 1;
    if (message.role === "bot" && message.text)
      index.said.add(message.text.trim());
    if (message.role === "bot" && message.status === "failed")
      index.failed.add(message.id);
    for (const component of drawable(message))
      index.drawn.add(component.toolCallId);
  }
  indexes.set(read, index);
  return index;
}

/** Most live messages kept to be handed out again: more than a conversation draws at once. */
const MESSAGES_KEPT = 200;
/** The last message made for each live id. */
const made = new Map<string, ConversationMessage>();

/**
 * A Bot's reply as the screen draws it. One that says what the last one made for its id said is that same object, so
 * its row isn't drawn again while the run writes elsewhere.
 */
function reply(
  id: string,
  text: string,
  status: "running" | "completed" | "failed",
  components: DrawnComponent[],
  role: "bot" | "tool" = "bot",
): ConversationMessage {
  const last = made.get(id);
  if (
    last &&
    last.text === text &&
    last.status === status &&
    last.role === role &&
    (last.components?.length ?? 0) === components.length &&
    components.every((component, at) => last.components?.[at] === component)
  )
    return last;
  const message: ConversationMessage = {
    id,
    role,
    personId: null,
    botId: null,
    text,
    status,
    createdAt: null,
    ...(components.length ? { components } : {}),
  };
  keep(made, id, message, MESSAGES_KEPT);
  return message;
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
 *
 * It is made again for each frame a run is drawn in, so it costs what the runs hold: what it needs of the messages read
 * is made once for each list, and a message that hasn't changed is the object it was.
 */
export function asMessages(
  runs: LiveRuns,
  read: readonly ConversationMessage[],
): ConversationMessage[] {
  const {
    ids,
    length,
    said,
    drawn,
    failed,
    stepsRead: stepsHeld,
  } = indexOf(read);
  // How many of the runs' steps that are over the read messages already say (see ReadIndex.stepsRead).
  let stepsRead = stepsHeld;
  const out: ConversationMessage[] = [];
  for (const run of runs) {
    const status = run.ended ? "completed" : "running";
    const shown: ConversationMessage[] = [];
    let waits = false;
    for (const item of run.messages) {
      const calls = run.tools.filter((tool) => tool.messageId === item.id);
      const components = calls
        .filter((tool) => isDrawn(tool.name) && !drawn.has(tool.id))
        .flatMap((tool) => drawnCall(tool) ?? []);
      const steps = calls.filter((tool) => !isDrawn(tool.name));
      // A reply still being written is never taken for an older one that says the same so far. One the read
      // messages hold by its id is theirs, unless the run is ahead of what was read of it: the screen then draws
      // this one in its place ({@link ahead}).
      const behind = (length.get(item.id) ?? 0) < item.text.length;
      const held =
        (ids.has(item.id) && !behind) ||
        (run.ended && Boolean(item.text) && said.has(item.text.trim()));
      // A message with no words yet is the Bot at work, unless its steps say what the work is.
      if (
        !held &&
        (item.text || components.length || (!run.ended && steps.length === 0))
      )
        shown.push(reply(item.id, item.text, status, components));
      else if (held && components.length)
        shown.push(reply(`${item.id}:components`, "", status, components));
      if (item.text || components.length) waits = false;
      for (const tool of steps) {
        const over = tool.answered || run.ended;
        // After a step that is over, with nothing after it, the Bot is thinking about what it got.
        waits = over;
        if (over && stepsRead > 0) {
          stepsRead -= 1;
          continue;
        }
        // An app the step couldn't use, or an item a Bot raised, is a card, not a line ({@link stepCard}).
        const card = stepCard(tool);
        shown.push(
          reply(
            `${STEP}${tool.id}`,
            card ?? stepWords(tool.name, !over),
            over ? "completed" : "running",
            [],
            "tool",
          ),
        );
      }
    }
    // Between a step that is over and the words that follow it, the Bot is thinking: said on the steps' own row,
    // as one more step under way, so nothing is added to the page and taken away again.
    if (!run.ended && waits)
      shown.push(
        reply(`${STEP}thinking:${run.id}`, THINKING, "running", [], "tool"),
      );
    // A run that failed says why, as a failed reply, unless the messages read back already do.
    if (
      run.error &&
      !said.has(run.error) &&
      !run.messages.some((item) => failed.has(item.id))
    )
      shown.push(reply(`error:${run.id}`, run.error, "failed", []));
    // A run that was stopped says so quietly, under what it wrote (shared/turn-stopped.ts).
    if (run.ended && run.stopped && !run.error)
      shown.push(reply(`${STOPPED}${run.id}`, TURN_STOPPED, "completed", []));
    if (shown.length === 0) {
      if (!run.ended && run.messages.length === 0)
        out.push(reply(`run:${run.id}`, "", "running", []));
      continue;
    }
    out.push(...shown);
  }
  return out.reverse();
}
