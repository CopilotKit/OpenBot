/**
 * Room in the conversation: what keeps a long run inside the model's window.
 *
 * A Bot on a long task piles up tool results. Its instructions and tools stay at about ten thousand
 * tokens; nearly everything else a late step sends is old tool output, so past a point old results
 * must go from what is sent. The rule is the one every engine keeps, written once in
 * shared/context-room.ts, with the numbers of the provider table (`context_room` in
 * shared/model-call-policy.json): the newest results whole, older ones as a short preview and the
 * handle that reads them back (`previewNote`), cleared in batches that pay for the cache miss and
 * held from then on, and old steps left out whole (`leftOutNote`) once notes alone fill the room.
 *
 *  1. WHERE THE SERVER MADE ROOM. OpenBot's server makes room in what it sends every Bot, counted in
 *     the provider's own tokens, and keeps the thread's room in its database. It forwards each run
 *     what it applied (`forwardedProps.openbotContextRoom`). Then a step's first try is sent as it
 *     came (`serverMadeRoom`): clearing it again here would count differently from the server and
 *     move what the provider cached a step apart from it.
 *  2. A RUN NOTHING WAS FORWARDED FOR (the engine on its own). The rule runs here, before each model
 *     call: the thread is replayed request by request as it grew (`replayedRoom`), so every step lands
 *     on the same cleared results, in the same words, and the boundary moves only when the trigger is
 *     passed again. The trigger is 150,000 input tokens, earlier on a small window
 *     (shared/context-window.ts).
 *  3. ON CLAUDE, Anthropic clears old tool results on its side (`clear_tool_uses_20250919`), with the
 *     same numbers (`anthropicClearing`): the table's keep, or the latest step's results where it made
 *     more, and the least a clearing must free. The request goes whole. A proxy in front of Claude that
 *     refuses the field is remembered for the life of the process and gets rule 2 instead. Where the
 *     server made room and did not step aside for Anthropic's clearing, it is not sent.
 *  4. If the provider still refuses as too big, its words are read for what is over and by how much
 *     (shared/context-overflow.ts), and the limit it named is remembered for the model
 *     (shared/learned-window.ts), so later runs start inside it:
 *      - the answer's budget over: the same call is asked again with a smaller one;
 *      - what every request carries already past the limit: no room made can fit it, and the run ends
 *        at once with OPENBOT_MODEL_WINDOW_TOO_SMALL and the provider's words;
 *      - else the same call is retried, cleared harder (shared `harderRule`: fewer results kept, any
 *        size of clearing, the boundary let go of), up to three times, under the room the provider's
 *        numbers leave. The hard stages give up what was said before the person's latest message for a
 *        summary made by the run's own model (shared/context-summary.ts), as Claude Code compacts. The
 *        stage that worked is the turn's level: the server keeps it with the thread and forwards it to
 *        the run that carries the turn on, so that run starts there.
 *
 * Only what is SENT is cut. The thread the run holds, and hands back, stays whole, and
 * `recall_earlier_results` reads a cleared result back from it.
 */
import type { Tool } from "@ag-ui/core";
import { ChatAnthropic } from "@langchain/anthropic";
import { ContextOverflowError } from "@langchain/core/errors";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { type Overflow, readOverflow } from "../../shared/context-overflow.ts";
import {
  anthropicClearing,
  CONTEXT_ROOM_EVENT,
  EMPTY_ROOM,
  type HeldRoom,
  harderRule,
  heldAfter,
  IMAGE_TOKENS,
  LEFT_OUT_ID,
  leftOutNote,
  levelOf,
  type NativeRoom,
  planRoom,
  type RoomEntry,
  type RoomPlan,
  type RoomReport,
  type RoomRule,
  readForwardedRoom,
  roomRule,
  ruleAtLevel,
  withLevel,
} from "../../shared/context-room.ts";
import { type Said, summaryNote } from "../../shared/context-summary.ts";
import {
  CONTEXT_WINDOW_PROP,
  contextWindowOf,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../../shared/context-window.ts";
import {
  CONTEXT_ROOM,
  charsPerTokenOf,
  type RoutePolicy,
  routeFor,
  routePolicy,
} from "../../shared/model-call-policy.ts";
import { RECALL_EARLIER_RESULTS } from "../../shared/recall-earlier-results.ts";
import {
  CLEAR_THINKING,
  keptThinking,
  withKeptThinkingEdits,
} from "../../shared/thinking-edit.ts";
import { links, providerWords, statusOf } from "./errors.ts";

/**
 * Past this many input tokens, old tool results are cleared, on a model whose window nobody said.
 * Where the server says the window of the model it chose (`openbotContextWindow`), the run clears
 * at 150,000, or earlier on a small window (`clearTriggerFor`, shared/context-window.ts).
 */
export const CLEAR_TRIGGER_TOKENS = UNKNOWN_WINDOW_TRIGGER_TOKENS;

/** The window the server says the run's model has, or undefined: `openbotContextWindow`. */
export function runContextWindow(
  props: Record<string, unknown>,
): number | undefined {
  return contextWindowOf(props[CONTEXT_WINDOW_PROP]);
}

export const RECALL = RECALL_EARLIER_RESULTS;

export const CUT_NOTE =
  "[The rest of this message was cut to make room in the conversation.]";
/** How much of an earlier message a hard retry keeps. */
export const CUT_AT = 2_000;

/**
 * Stage 0 is every call's rule (the table's, `roomRule`). Stages 1 to 3 are the retries after a
 * provider still refused the request as too long, each harder than the last (`harderRule`), as Claude
 * Code retries; from stage 2 on, what was said before the person's latest message is given up too.
 */
export const LAST_STAGE = 3;
function cuts(stage: number): boolean {
  return Math.min(stage, LAST_STAGE) >= 2;
}

/**
 * After a provider refuses a request as too long and the turn has had no smaller request taken,
 * the rest of the turn clears past a quarter of what it refused (or of the trigger before, if less):
 * decisively smaller, as Claude Code compacts a prompt the API refused, so the call asked again
 * fits the first time.
 */
export const HARDER_SHARE = 0.25;

/**
 * Where the provider has taken a request this turn, a refused one tells how far below it its window
 * is: a harder stage then clears just under what was refused, and never past what was taken.
 */
export const UNDER_REFUSED_SHARE = 0.9;

/**
 * The trigger a harder stage clears past, after a request of `refused` tokens was refused. Where the
 * turn has had a request taken (`accepted`, the largest), the window lies between the two, so: the
 * least of the trigger, what was taken and just under what was refused. Else a quarter of what was
 * refused. Then held like stage 0, so a turn refused once does not rewrite the provider's cache on
 * every later step. FOUND ON OPENBOT CLOUD, 8 Dec 2026: a harder stage cleared every result but the
 * last three on every later step, so a turn refused once rewrote its cache on every call.
 */
export function harderTrigger(
  trigger: number,
  refused: number,
  accepted = 0,
): number {
  return Math.floor(
    accepted > 0
      ? Math.min(trigger, accepted, refused * UNDER_REFUSED_SHARE)
      : Math.min(trigger, refused) * HARDER_SHARE,
  );
}

type Part = Record<string, unknown>;

function isImage(part: Part): boolean {
  return (
    part.type === "image_url" ||
    part.type === "image" ||
    part.type === "input_image"
  );
}

function hasToolUse(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((part) => (part as Part)?.type === "tool_use")
  );
}

/** A message's size, as characters plus images. */
function sizeOf(message: BaseMessage): { chars: number; images: number } {
  let chars = 0;
  let images = 0;
  const content = message.content as unknown;
  if (typeof content === "string") chars += content.length;
  else if (Array.isArray(content)) {
    for (const part of content as Part[]) {
      if (!part || typeof part !== "object") continue;
      if (isImage(part)) images += 1;
      else if (typeof part.text === "string") chars += part.text.length;
      else chars += JSON.stringify(part).length;
    }
  }
  const calls = (message as AIMessage).tool_calls;
  // A call carried in the content as a tool_use block is counted there already.
  if (calls?.length && !hasToolUse(content)) chars += callChars(calls);
  return { chars, images };
}

/** A call's name and arguments, as OpenBot counts a call it sends a Bot when it makes room. */
function callChars(
  calls: readonly { name?: string; args?: unknown }[],
): number {
  return calls.reduce(
    (sum, call) =>
      sum + (call.name ?? "").length + JSON.stringify(call.args ?? {}).length,
    0,
  );
}

/**
 * About how many input tokens these messages, plus `extraChars` of tools, come to, at the rate of
 * the rule the room clears by (`base`, the run's route's rule, else the table's: `charsPerTokenOf`).
 * One rate, so a trigger lowered after a refusal is in the unit the clearing measures in.
 */
export function estimateTokens(
  messages: readonly BaseMessage[],
  extraChars: number,
  base: RoomRule | undefined,
): number {
  let chars = extraChars;
  let images = 0;
  for (const message of messages) {
    const size = sizeOf(message);
    chars += size.chars;
    images += size.images;
  }
  return chars / charsPerTokenOf(base) + images * IMAGE_TOKENS;
}

/** Every call's tool name and arguments, by call id. */
function callsById(
  messages: readonly BaseMessage[],
): Map<string, { name: string; args: unknown }> {
  const calls = new Map<string, { name: string; args: unknown }>();
  for (const message of messages) {
    if (message.getType() !== "ai") continue;
    for (const call of (message as AIMessage).tool_calls ?? []) {
      if (call.id) calls.set(call.id, { name: call.name, args: call.args });
    }
  }
  return calls;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        typeof (part as Part)?.text === "string"
          ? String((part as Part).text)
          : JSON.stringify(part),
      )
      .join("\n");
  return JSON.stringify(content ?? "");
}

/** A result's words, its pictures counted apart. */
function resultWords(content: unknown): { text: string; images: number } {
  if (!Array.isArray(content)) return { text: resultText(content), images: 0 };
  const parts = content as Part[];
  return {
    text: resultText(parts.filter((part) => !part || !isImage(part))),
    images: parts.filter((part) => part && isImage(part)).length,
  };
}

/** Whether a message is the note that says where earlier steps were left out. */
function isLeftOutNote(message: BaseMessage): boolean {
  return message.getType() === "human" && message.id === LEFT_OUT_ID;
}

/**
 * The conversation as the shared rule reads it: every message but the instructions, which no room
 * takes anything out of, counted as the engine counts a request (`conversationTokens`).
 */
function conversationOf(messages: readonly BaseMessage[]): BaseMessage[] {
  return messages.filter((message) => message.getType() !== "system");
}

/** The conversation as the shared rule's entries. */
export function entriesOf(conversation: readonly BaseMessage[]): RoomEntry[] {
  const calls = callsById(conversation);
  return conversation.map((message): RoomEntry => {
    const type = message.getType();
    if (type === "tool") {
      const result = message as ToolMessage;
      const { text, images } = resultWords(result.content);
      const call = calls.get(result.tool_call_id);
      return {
        kind: "result",
        callId: result.tool_call_id,
        tool: call?.name ?? result.name ?? "",
        text,
        ...(images ? { images } : {}),
        // LangChain's own word that the call failed; a failed call's note names its arguments.
        ...(result.status === "error" ? { failed: true } : {}),
        ...(call ? { args: call.args } : {}),
      };
    }
    const size = sizeOf(message);
    const base = {
      kind: "other" as const,
      chars: size.chars,
      ...(size.images ? { images: size.images } : {}),
    };
    if (type === "human" && !isLeftOutNote(message))
      return {
        ...base,
        fromPerson: true,
        ...(message.id ? { id: message.id } : {}),
      };
    const ids = ((message as AIMessage).tool_calls ?? [])
      .map((call) => call.id)
      .filter((id): id is string => !!id);
    if (type === "ai" && ids.length) return { ...base, callIds: ids };
    return base;
  });
}

/**
 * The room a run with nothing forwarded holds: the thread replayed request by request as it grew,
 * each request planned by the shared rule with what the ones before it cleared, which lands on the
 * same cleared results, in the same words, on every step of a turn. FOUND IN THE WASTE AUDIT AFTER
 * 1.2.7: worked out afresh on each step, each new result pushed one more out, so the prefix the
 * provider caches changed on every step of a long task.
 */
function replayedRoom(
  conversation: readonly BaseMessage[],
  entries: readonly RoomEntry[],
  rule: RoomRule,
  extraChars: number,
): HeldRoom {
  let held: HeldRoom = EMPTY_ROOM;
  // Every step the model made was answered to the request of everything before it.
  for (const [at, message] of conversation.entries()) {
    if (at === 0 || message.getType() !== "ai") continue;
    held = heldAfter(
      held,
      planRoom(entries.slice(0, at), held, rule, extraChars),
    );
  }
  return held;
}

/** A result as its note: the same call, its words replaced. */
function noteFor(result: ToolMessage, note: string): ToolMessage {
  return new ToolMessage({
    ...(result.id ? { id: result.id } : {}),
    content: note,
    tool_call_id: result.tool_call_id,
    ...(result.name ? { name: result.name } : {}),
    ...(result.status ? { status: result.status } : {}),
  });
}

/** How many steps a note on left-out steps already in the messages says were left out. */
function leftOutAlready(messages: readonly BaseMessage[]): number {
  const note = messages.find(isLeftOutNote);
  const count = note
    ? /^\[(\d+) earlier steps/.exec(resultText(note.content))?.[1]
    : undefined;
  return count ? Number(count) : 0;
}

/**
 * The messages a plan sends: every cleared result as its note, every step left out gone, and the
 * note on left-out steps right after the person's latest message, counting any the server left out
 * before. The same array when nothing is taken out.
 */
function sentMessages(
  messages: readonly BaseMessage[],
  plan: RoomPlan,
  recall: boolean,
): readonly BaseMessage[] {
  if (plan.notes.size === 0 && plan.leftOut.size === 0) return messages;
  const already = leftOutAlready(messages);
  const sending = messages.flatMap((message): BaseMessage[] => {
    const type = message.getType();
    if (type === "tool") {
      const result = message as ToolMessage;
      if (plan.leftOut.has(result.tool_call_id)) return [];
      const note = plan.notes.get(result.tool_call_id);
      return note === undefined ? [message] : [noteFor(result, note)];
    }
    if (plan.leftOutSteps > 0 && isLeftOutNote(message)) return [];
    const calls = (message as AIMessage).tool_calls ?? [];
    if (
      type === "ai" &&
      calls.length &&
      calls.every((call) => call.id && plan.leftOut.has(call.id))
    )
      return [];
    return [message];
  });
  if (plan.leftOutSteps === 0) return sending;
  /*
   * After the person's message the first step left out came after: never moved onto a note OpenBot
   * adds for one step (a run guard's steer, a reminder), which moved it back and forth, a rewrite from
   * the person's message each time (PX-53's recorded shape, candidate 3).
   */
  const first = messages.findIndex((message) => {
    const calls = (message as AIMessage).tool_calls ?? [];
    return (
      message.getType() === "ai" &&
      calls.length > 0 &&
      calls.every((call) => call.id && plan.leftOut.has(call.id))
    );
  });
  const anchor =
    first < 0 ? undefined : messages[latestAsk(messages.slice(0, first))];
  const ask =
    anchor === undefined ? latestAsk(sending) : sending.indexOf(anchor);
  const note = new HumanMessage({
    id: LEFT_OUT_ID,
    content: leftOutNote(already + plan.leftOutSteps, recall),
  });
  return [...sending.slice(0, ask + 1), note, ...sending.slice(ask + 1)];
}

/**
 * The shared rule at a stage: stage 0 the table's, with Anthropic's own clearing where the request
 * carries it (`native`), each later one harder, past `trigger`.
 */
function ruleAt(
  stage: number,
  trigger: number,
  recall: boolean,
  native?: NativeRoom,
  base?: RoomRule,
): RoomRule {
  // The route's own rule (`roomRuleFor`), where the run named its route: Codex's on the OpenAI ones.
  if (base && native !== "clearing")
    return {
      ...ruleAtLevel(base, { stage: Math.min(stage, LAST_STAGE), trigger }),
      recall: recall && base.recall,
    };
  const rule =
    stage > 0
      ? harderRule(trigger, Math.min(stage, LAST_STAGE))
      : roomRule(trigger, CONTEXT_ROOM, native);
  return { ...rule, recall };
}

/**
 * The messages with old tool results replaced by their notes and old steps left out, by the shared
 * rule at `stage`, held from step to step (`replayedRoom`). The same array when nothing is cleared.
 */
export function clearOldResults(
  messages: readonly BaseMessage[],
  options: {
    stage: number;
    trigger: number;
    recall?: boolean;
    native?: NativeRoom;
    /** The run's route's rule (`roomRuleFor`). Absent: the table's rule past `trigger`. */
    base?: RoomRule;
  },
  extraChars = 0,
): readonly BaseMessage[] {
  const recall = (options.recall ?? true) && (options.base?.recall ?? true);
  const rule = ruleAt(
    options.stage,
    options.trigger,
    recall,
    options.native,
    options.base,
  );
  const conversation = conversationOf(messages);
  const entries = entriesOf(conversation);
  const held = replayedRoom(conversation, entries, rule, extraChars);
  return sentMessages(
    messages,
    planRoom(entries, held, rule, extraChars),
    recall,
  );
}

function cutText(text: string): string {
  return text.length > CUT_AT
    ? `${text.slice(0, CUT_AT)}\n\n${CUT_NOTE}`
    : text;
}

const REASONING = new Set(["thinking", "redacted_thinking", "reasoning"]);

function cutContent(content: unknown, dropReasoning: boolean): unknown {
  if (typeof content === "string") return cutText(content);
  if (!Array.isArray(content)) return content;
  return (content as Part[])
    .filter((part) => !(dropReasoning && REASONING.has(String(part?.type))))
    .map((part) =>
      part?.type === "text" && typeof part.text === "string"
        ? { ...part, text: cutText(part.text) }
        : part?.type === "tool_use" &&
            JSON.stringify(part.input ?? {}).length > CUT_AT
          ? { ...part, input: {} }
          : part,
    );
}

/**
 * The hard retry's cuts, to everything before the person's latest message: each message's text to
 * its first 2,000 characters, old reasoning dropped, and call arguments over 2,000 characters
 * emptied. The system prompt, the latest message and everything after it are kept as they are.
 */
export function cutEarlier(
  messages: readonly BaseMessage[],
): readonly BaseMessage[] {
  const latest = latestAsk(messages);
  return messages.map((message, index) => {
    if (index >= latest) return message;
    const type = message.getType();
    if (type === "human")
      return new HumanMessage({
        ...(message.id ? { id: message.id } : {}),
        content: cutContent(message.content, false) as never,
      });
    if (type !== "ai") return message;
    const ai = message as AIMessage;
    return new AIMessage({
      ...(ai.id ? { id: ai.id } : {}),
      content: cutContent(ai.content, true) as never,
      tool_calls: (ai.tool_calls ?? []).map((call) =>
        JSON.stringify(call.args ?? {}).length > CUT_AT
          ? { ...call, args: {} }
          : call,
      ),
      additional_kwargs: ai.additional_kwargs,
      response_metadata: ai.response_metadata,
    });
  });
}

/**
 * What one model call is sent at this stage. A first try goes as it came where OpenBot's server made
 * the room before it reached here (`serverMadeRoom`), and where Anthropic makes it on its side
 * (`clearsOnServer`) until the room's count passes the shared ceiling. Every other request, and every
 * retry, is made room in here.
 */
export function roomFor(
  messages: readonly BaseMessage[],
  options: {
    stage: number;
    clearsOnServer: boolean;
    /**
     * The server made room in these messages by the shared rule, counted in the provider's own
     * tokens, and forwarded what it applied (`forwardedProps.openbotContextRoom`).
     */
    serverMadeRoom?: boolean;
    extraChars?: number;
    /**
     * The trigger: the run's model's (`clearTriggerFor`), else `CLEAR_TRIGGER_TOKENS`, lowered by
     * each refusal (`harderTrigger`). Every stage clears past it, held between clearings.
     */
    trigger?: number;
    /** Whether the run offers `recall_earlier_results`, so a note says how to read a result back. */
    recall?: boolean;
    /**
     * The summary of what was said before the person's latest message, where a hard stage gives
     * that up (`needsEarlierMade`): it stands in that place, as Claude Code compacts. Without one,
     * each earlier message is cut to its start instead.
     */
    summary?: string;
    /**
     * The run's route's rule (`roomRuleFor`, shared/context-room.ts): on the OpenAI routes Codex's,
     * every result cut once and nothing cleared below the hard cap. Absent: the table's rule.
     */
    base?: RoomRule;
  },
): BaseMessage[] {
  const trigger =
    options.trigger || options.base?.trigger || CLEAR_TRIGGER_TOKENS;
  const base = options.base ? { base: options.base } : {};
  /*
   * Anthropic clears old results on its side, and the room steps aside, but only up to the shared
   * ceiling (`nativeCeiling`): where Anthropic has less than its clear_at_least to clear (helpers'
   * answers it never clears, the newest it keeps) it clears nothing, and past the ceiling the room
   * clears here, held from step to step like any clearing (`replayedRoom`).
   */
  if (options.stage === 0 && options.clearsOnServer)
    return [
      ...clearOldResults(
        messages,
        {
          stage: 0,
          trigger,
          native: "clearing",
          ...(options.recall === undefined ? {} : { recall: options.recall }),
        },
        options.extraChars ?? 0,
      ),
    ];
  if (options.stage === 0 && options.serverMadeRoom) return [...messages];
  const cleared = clearOldResults(
    messages,
    {
      stage: options.stage,
      trigger,
      ...(options.recall === undefined ? {} : { recall: options.recall }),
      ...base,
    },
    options.extraChars ?? 0,
  );
  // Cut only once the conversation has passed the trigger, so the cut too holds from step to step.
  const cut =
    cuts(options.stage) &&
    conversationTokens(messages, options.extraChars ?? 0, options.base) >
      trigger;
  if (!cut) return [...cleared];
  return options.summary
    ? withSummary(cleared, options.summary)
    : [...cutEarlier(cleared)];
}

/**
 * The next stage worth trying after a refusal: the one after `stage`, or past it to the first stage
 * that gives up the earlier messages, where clearing old tool results alone can't bring the request
 * under `bound` (the room the provider's numbers leave, else the trigger). A conversation of long
 * messages and few tool results was refused three times before anything but its tool results was
 * made smaller.
 */
export function nextStage(
  messages: readonly BaseMessage[],
  stage: number,
  trigger: number,
  extraChars: number,
  base: RoomRule | undefined,
  bound?: number,
): number {
  let next = Math.min(stage + 1, LAST_STAGE);
  while (next < LAST_STAGE && !cuts(next)) {
    // Cleared by the run's own rule, as the step will be, and counted at its rate.
    const sent = roomFor(messages, {
      stage: next,
      clearsOnServer: false,
      extraChars,
      trigger,
      ...(base ? { base } : {}),
    });
    if (conversationTokens(sent, extraChars, base) <= (bound ?? trigger)) break;
    next += 1;
  }
  return next;
}

/**
 * About how many tokens of conversation a request holds, the instructions left out, at the rate of
 * the rule the room clears by (`estimateTokens`).
 */
export function conversationTokens(
  messages: readonly BaseMessage[],
  extraChars: number,
  base: RoomRule | undefined,
): number {
  return estimateTokens(conversationOf(messages), extraChars, base);
}

// ---- the room's AG-UI report ----

/**
 * The CUSTOM event a run hands its room back to the server in (shared/context-room.ts): the level a
 * refusal took the turn to, and what its first model call came to in the provider's own count. The
 * server keeps it with the thread and forwards it to the run that carries the turn on.
 */
export function roomReport(report: RoomReport): {
  type: "CUSTOM";
  name: string;
  value: RoomReport;
} {
  return { type: "CUSTOM", name: CONTEXT_ROOM_EVENT, value: report };
}

/** How hard a run clears what it sends: its stage, the trigger it clears past, the most taken. */
export type RoomLevel = { stage: number; trigger: number; accepted: number };

/** A run as the level reads it: its thread, what was forwarded, and its messages. */
export type LevelInput = {
  readonly threadId?: string;
  readonly forwardedProps?: unknown;
  readonly messages?: readonly { id?: string; role?: string }[];
};

/** The turn a run belongs to: the id of the person's latest message (not the note on left-out steps). */
function turnOfRun(input: LevelInput): string | undefined {
  return input.messages?.findLast(
    (message) => message.role === "user" && message.id !== LEFT_OUT_ID,
  )?.id;
}

/**
 * The level of each thread's turn, for a run nothing was forwarded for (the engine on its own, with
 * no server keeping it): this process's memory, for the most recent threads only.
 */
const standaloneLevels = new Map<string, HeldRoom>();
const MOST_THREADS = 1_000;

/**
 * Where a run starts: the level kept for its thread's turn, the turn being the person's latest
 * message, never past the run's own `trigger`; else stage 0. Kept by the server with the thread
 * (`forwardedProps.openbotContextRoom`, from the run's report, `runReport`) wherever it forwards a
 * room; else in this process (`keepLevel`). FOUND ON A 300-STEP TURN: every run began at stage 0,
 * and the provider refused the first request of 293 of them. Kept only in an engine copy's memory, a
 * step that landed on another copy, or after a restart, started again: so the server keeps it.
 */
export function startingLevel(input: LevelInput, trigger: number): RoomLevel {
  // A run that answers the person's new message begins their turn: nothing of another one carries.
  const latest = input.messages?.findLast(
    (message) => message.id !== LEFT_OUT_ID,
  );
  if (!latest || latest.role === "user")
    return { stage: 0, trigger, accepted: 0 };
  const forwarded = readForwardedRoom(input.forwardedProps);
  const held = forwarded
    ? forwarded.held
    : input.threadId
      ? standaloneLevels.get(input.threadId)
      : undefined;
  return levelOf(held, turnOfRun(input), trigger);
}

/** Keep a run's level for its thread's next run, where no server keeps it (nothing forwarded). */
export function keepLevel(input: LevelInput, level: RoomLevel): void {
  if (!input.threadId || readForwardedRoom(input.forwardedProps)) return;
  standaloneLevels.delete(input.threadId);
  const room = withLevel(EMPTY_ROOM, turnOfRun(input), level);
  if (room.level) standaloneLevels.set(input.threadId, room);
  if (standaloneLevels.size > MOST_THREADS) {
    const oldest = standaloneLevels.keys().next().value;
    if (oldest !== undefined) standaloneLevels.delete(oldest);
  }
}

/**
 * What a run hands back about its room, or undefined where it has nothing to say: the level it ended
 * at where that moved from where it started (a refusal, or a larger request taken), and what its first
 * model call came to in the provider's own count.
 */
export function runReport(
  started: RoomLevel,
  ended: RoomLevel,
  firstCallTokens: number | undefined,
): RoomReport | undefined {
  const moved =
    ended.stage !== started.stage ||
    ended.trigger !== started.trigger ||
    ended.accepted !== started.accepted;
  const level = moved
    ? {
        stage: ended.stage,
        trigger: Math.floor(ended.trigger),
        accepted: Math.floor(ended.accepted),
      }
    : undefined;
  if (!level && !firstCallTokens) return undefined;
  return {
    ...(level ? { level } : {}),
    ...(firstCallTokens ? { firstCallTokens } : {}),
  };
}

/** A count, where it is one. */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** One Anthropic usage's (or usage iteration's) input, cached included. */
function anthropicInput(usage: Record<string, unknown>): number | undefined {
  const parts = [
    countOf(usage.input_tokens),
    countOf(usage.cache_read_input_tokens),
    countOf(usage.cache_creation_input_tokens),
  ];
  if (parts.every((part) => part === undefined)) return undefined;
  const sum = parts.reduce<number>((total, part) => total + (part ?? 0), 0);
  return sum > 0 ? sum : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * HOW BIG THE CONVERSATION WAS, AS ONE READING OF IT BY THE MODEL: the count the server's room and
 * this engine's report keep a thread by, never what the call was billed.
 *
 * FOUND ON STAGING (candidate-20261213-123, Claude plan): a call on which Anthropic's tool search ran
 * was sampled once per search, and its usage summed the samplings ("The top-level `input_tokens` ...
 * reflect the sum of all non-compaction iterations", platform.claude.com/docs/en/build-with-claude/
 * compaction-threshold, read 12 Dec 2026): calls of about 100,000 tokens were counted at 250,000 to
 * 406,000, and the room in front of the Bot cleared on that count. Checked live: three searches said
 * 6,708 on `message_start` and 14,025 summed. LangChain keeps only the summed count on a streamed
 * answer (`usage_metadata`, from `message_delta`). Claude Code reads its context from its last
 * response's usage, one sampling (every one of its recorded responses carries one `message`
 * iteration). So, as the model gateway reads it (`contextTokens`, analytics/token-usage.ts):
 * - Anthropic's last `message` entry of `usage.iterations`, where the answer lists them (never a
 *   `compaction` entry);
 * - else, where a tool ran on Anthropic's side (a search, a fetch, an MCP call), no count: a summed
 *   count never stands, and the server counts the thread by its own estimate until the next call;
 * - else the answer's input, cached included (one sampling). OpenAI's routes keep their count.
 */
export function inputTokensOf(message: {
  usage_metadata?: { input_tokens?: number };
  response_metadata?: unknown;
  content?: unknown;
}): number | undefined {
  const usage = recordOf(recordOf(message.response_metadata)?.usage);
  const iterations = usage?.iterations;
  if (Array.isArray(iterations))
    for (let at = iterations.length - 1; at >= 0; at -= 1) {
      const entry = recordOf(iterations[at]);
      if (entry?.type === "message") return anthropicInput(entry);
    }
  const ranServerTool =
    Array.isArray(message.content) &&
    message.content.some((block) => {
      const type = recordOf(block)?.type;
      return type === "server_tool_use" || type === "mcp_tool_use";
    });
  if (ranServerTool) return undefined;
  const tokens = message.usage_metadata?.input_tokens;
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0
    ? tokens
    : undefined;
}

// ---- Anthropic's context editing ----

/** The addresses that refused context editing, kept for the life of the process. */
const editingRefused = new Set<string>();

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

/**
 * The table's row for a Claude model this engine calls: the route its address takes, where that row
 * speaks Anthropic's Messages API; else Anthropic's own, whose wire this engine speaks at any address
 * (OpenBot's gateway, a Claude plan, a proxy in front of Claude).
 */
export function anthropicRoute(
  model: ChatAnthropic,
  signIn?: string,
): RoutePolicy {
  const found = routeFor({
    ...(signIn ? { signIn } : {}),
    provider: "anthropic",
    baseUrl: model.apiUrl,
    model: model.model,
  });
  return found.wire === "anthropic.messages"
    ? found
    : routePolicy("anthropic-api");
}

/** The beta every Claude route's clearing goes under, for a proxy that refuses it. */
const CLEARING_BETAS = new Set(
  (["anthropic-api", "claude-plan", "bedrock-claude"] as const)
    .map((id) => routePolicy(id).context.native_clearing?.beta)
    .filter((beta): beta is string => !!beta),
);

const routes = new WeakMap<ChatAnthropic, RoutePolicy>();
const triggers = new WeakMap<ChatAnthropic, number>();

/**
 * A Claude model with Anthropic's context editing on, past `trigger`, with the table's numbers for
 * its route (shared `anthropicClearing`), unless its address has refused it.
 */
export function withContextEditing(
  model: ChatAnthropic,
  trigger: number = CLEAR_TRIGGER_TOKENS,
  route: RoutePolicy = anthropicRoute(model),
): ChatAnthropic {
  if (editingRefused.has(addressOf(model))) return model;
  const clearing = anthropicClearing(route, trigger);
  if (!clearing) return model;
  routes.set(model, route);
  triggers.set(model, trigger);
  model.contextManagement = {
    edits: [...thinkingEditsOf(model), ...clearing.contextManagement.edits],
  } as never;
  model.betas = withBeta(model.betas, clearing.beta);
  return model;
}

/** The `clear_thinking` edits a model already sends ({@link withKeptThinking}), kept first. */
function thinkingEditsOf(model: ChatAnthropic): unknown[] {
  const edits = (model.contextManagement as { edits?: unknown[] } | undefined)
    ?.edits;
  return (edits ?? []).filter(
    (edit) =>
      !!edit &&
      typeof edit === "object" &&
      (edit as { type?: unknown }).type === CLEAR_THINKING,
  );
}

function withBeta(betas: readonly string[] | undefined, beta: string) {
  return betas?.includes(beta) ? [...betas] : [...(betas ?? []), beta];
}

/**
 * A Claude model that sends Claude Code's one context edit on every request, `clear_thinking_20251015`
 * keep "all", identical step to step, so every earlier thought is kept whatever the model's own
 * default (shared/thinking-edit.ts), unless its address has refused context editing. Only where the
 * route's row offers Anthropic's context editing and the model thinks.
 */
export function withKeptThinking(
  model: ChatAnthropic,
  route: RoutePolicy = anthropicRoute(model),
): ChatAnthropic {
  if (editingRefused.has(addressOf(model))) return model;
  const kept = keptThinking(route, model.thinking, model.model);
  if (!kept) return model;
  model.contextManagement = withKeptThinkingEdits(
    model.contextManagement,
    kept.edits,
  ) as never;
  model.betas = withBeta(model.betas, kept.beta);
  return model;
}

/** How many results the latest step made: the calls of the last step that called any. */
export function latestStepResults(messages: readonly BaseMessage[]): number {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message?.getType() !== "ai") continue;
    const calls = (message as AIMessage).tool_calls?.length ?? 0;
    if (calls > 0) return calls;
  }
  return 0;
}

/**
 * Anthropic's clearing for this step: it keeps the table's number of results, or every result of
 * the latest step where it made more, as the room never clears the latest step's.
 */
export function keepLatestStep(
  model: BaseChatModel,
  messages: readonly BaseMessage[],
): void {
  if (!(model instanceof ChatAnthropic) || !clearsOnServer(model)) return;
  const clearing = anthropicClearing(
    routes.get(model) ?? anthropicRoute(model),
    triggers.get(model) ?? CLEAR_TRIGGER_TOKENS,
    latestStepResults(messages),
  );
  if (clearing)
    model.contextManagement = {
      edits: [...thinkingEditsOf(model), ...clearing.contextManagement.edits],
    } as never;
}

/** Whether this model's provider clears old tool results itself: an edit besides `clear_thinking`. */
export function clearsOnServer(model: BaseChatModel): boolean {
  if (!(model instanceof ChatAnthropic) || !model.contextManagement)
    return false;
  const edits = (model.contextManagement as { edits?: unknown[] }).edits ?? [];
  return edits.length > thinkingEditsOf(model).length;
}

/** Whether this model sends Anthropic any context edit, so a refusal of it can name one. */
export function sendsContextEditing(model: BaseChatModel): boolean {
  return model instanceof ChatAnthropic && !!model.contextManagement;
}

/** Turn context editing off for this model, and for every later one at its address. */
export function stopContextEditing(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  editingRefused.add(addressOf(model));
  model.contextManagement = undefined;
  model.betas = (model.betas ?? []).filter((beta) => !CLEARING_BETAS.has(beta));
}

function wordsOf(link: Record<string, unknown>): string {
  return `${providerWords(link)} ${String(link.message ?? "")}`;
}

/** A proxy in front of Claude that does not take context editing: a 4xx naming it. */
export function refusesContextEditing(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    return (
      status !== undefined &&
      status < 500 &&
      /context[_-]management/i.test(wordsOf(link))
    );
  });
}

/**
 * The provider's words when it refused the request as too big for the model, and what they say is
 * over (shared/context-overflow.ts: every provider's wording, Groq's per-minute caps, llama.cpp's,
 * vLLM's and LM Studio's windows among them), or undefined.
 */
export function tooBig(
  error: unknown,
): { words: string; overflow: Overflow } | undefined {
  const chain = links(error);
  for (const link of chain) {
    const status = statusOf(link);
    const said = `${wordsOf(link)} ${JSON.stringify(link.error ?? "")}`;
    const overflow =
      readOverflow(said, status) ??
      (ContextOverflowError.isInstance(link)
        ? ({ part: "input" } as Overflow)
        : undefined);
    if (!overflow) continue;
    // The words of the provider's own answer, which LangChain keeps as the cause of its wrapper.
    const answered = chain.find((each) => statusOf(each) !== undefined);
    const words = providerWords(answered ?? chain[0] ?? {});
    // The numbers, read again from the provider's own words where the first link had none.
    const read = overflow.limit === undefined ? readOverflow(words) : undefined;
    return {
      words,
      overflow: read && read.limit !== undefined ? read : overflow,
    };
  }
  return undefined;
}

/** The provider's words when it refused the request as too long, or undefined. */
export function tooLong(error: unknown): string | undefined {
  return tooBig(error)?.words;
}

// ---- summarizing the earlier part ----

/** Where the person's latest message is, or -1. The note on left-out steps is not theirs. */
function latestAsk(messages: readonly BaseMessage[]): number {
  let latest = -1;
  for (const [index, message] of messages.entries())
    if (message.getType() === "human" && !isLeftOutNote(message))
      latest = index;
  return latest;
}

/**
 * Whether this stage, on this request, gives up what was said before the person's latest message:
 * a hard stage, once the request has passed its trigger, with something before that message to
 * give up. Then it is summarized (`withSummary`), or cut where no summary could be made.
 */
export function needsEarlierMade(
  messages: readonly BaseMessage[],
  options: {
    stage: number;
    trigger?: number;
    extraChars?: number;
    /** The run's route's rule, whose rate the room counts at (`estimateTokens`). */
    base?: RoomRule;
  },
): boolean {
  if (!cuts(options.stage)) return false;
  const trigger = options.trigger || CLEAR_TRIGGER_TOKENS;
  if (
    conversationTokens(messages, options.extraChars ?? 0, options.base) <=
    trigger
  )
    return false;
  return earlier(messages).length > 0;
}

/** What was said before the person's latest message, the instructions left out. */
function earlier(messages: readonly BaseMessage[]): BaseMessage[] {
  const latest = latestAsk(messages);
  return messages
    .slice(0, Math.max(0, latest))
    .filter((message) => message.getType() !== "system");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Part[])
    .map((part) =>
      part?.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** What was said before the person's latest message, as the summarizer reads it. */
export function earlierSaid(messages: readonly BaseMessage[]): Said[] {
  const said: Said[] = [];
  for (const message of earlier(messages)) {
    const type = message.getType();
    if (type === "human")
      said.push({ role: "user", text: textOf(message.content) });
    else if (type === "ai") {
      const ai = message as AIMessage;
      const text = textOf(ai.content);
      if (text) said.push({ role: "assistant", text });
      for (const call of ai.tool_calls ?? [])
        said.push({
          role: "assistant",
          tool: call.name,
          text: JSON.stringify(call.args ?? {}),
        });
    } else if (type === "tool") {
      const result = message as ToolMessage;
      said.push({
        role: "tool",
        tool: result.name,
        text: resultText(result.content),
      });
    }
  }
  return said;
}

/**
 * The messages with everything said before the person's latest message given up for its summary:
 * the instructions, the summary, then the latest message and every step after it, as they are.
 */
export function withSummary(
  messages: readonly BaseMessage[],
  summary: string,
): BaseMessage[] {
  const latest = latestAsk(messages);
  if (latest <= 0) return [...messages];
  return [
    ...messages
      .slice(0, latest)
      .filter((message) => message.getType() === "system"),
    new HumanMessage({ content: summaryNote(summary) }),
    ...messages.slice(latest),
  ];
}

// ---- recall_earlier_results ----

/** The most a recall returns, so reading a result back cannot fill the window again. */
export const RECALL_LIMIT = 20_000;
const RECALL_MATCHES = 3;

export const RECALL_TOOL: Tool = {
  name: RECALL,
  description:
    "Read again a tool result that was cleared from this conversation to make room. Give the call_id a cleared result names to get that result whole, or a few words to find the most recent earlier results whose call or answer contains them all.",
  parameters: {
    type: "object",
    properties: {
      call_id: {
        type: "string",
        description: "The call_id a cleared result names.",
      },
      words: {
        type: "string",
        description:
          "A few words the earlier call or its result contains, to find it by.",
      },
    },
  },
};

/**
 * The run's tools, with recall added for a Bot that has any. A caller that offers its own recall
 * keeps it, and answers it (`answersRecall` in run.ts).
 */
export function withRecall(tools: readonly Tool[]): Tool[] {
  if (tools.length === 0 || tools.some((tool) => tool.name === RECALL))
    return [...tools];
  return [...tools, RECALL_TOOL];
}

/**
 * A recall, answered from the whole thread the run holds: one result by its call id, or the three
 * most recent whose tool name, arguments or output hold every word.
 */
export function recall(
  messages: readonly BaseMessage[],
  args: Record<string, unknown>,
): string {
  const calls = callsById(messages);
  const results = messages
    .filter((message) => message.getType() === "tool")
    .map((message) => {
      const result = message as ToolMessage;
      const call = calls.get(result.tool_call_id);
      return {
        id: result.tool_call_id,
        name: call?.name ?? result.name ?? "a tool",
        args: call?.args,
        text: resultText(result.content),
      };
    })
    // A recall's own answer is a copy, not an earlier result.
    .filter((result) => result.name !== RECALL);
  const heading = (result: (typeof results)[number]) =>
    `Result of ${result.name} (call_id "${result.id}"):\n${result.text}`;

  const callId = typeof args.call_id === "string" ? args.call_id.trim() : "";
  const words =
    typeof args.words === "string"
      ? args.words.toLowerCase().split(/\s+/).filter(Boolean)
      : [];
  let found: typeof results;
  if (callId) {
    found = results.filter((result) => result.id === callId);
    if (found.length === 0)
      return `No earlier result in this conversation has call_id "${callId}".`;
  } else if (words.length) {
    found = results
      .filter((result) => {
        const haystack =
          `${result.name}\n${JSON.stringify(result.args ?? {})}\n${result.text}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .reverse()
      .slice(0, RECALL_MATCHES);
    if (found.length === 0)
      return `No earlier result in this conversation contains all of: ${words.join(" ")}.`;
  } else {
    return "Give the call_id a cleared result names, or a few words to look for.";
  }
  const text = found.map(heading).join("\n\n");
  return text.length > RECALL_LIMIT
    ? `${text.slice(0, RECALL_LIMIT)}\n\n[Cut here: what was recalled ran past ${RECALL_LIMIT.toLocaleString("en-US")} characters.]`
    : text;
}
