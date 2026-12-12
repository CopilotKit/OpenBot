/**
 * THE ONE CONTEXT ROOM: WHAT EVERY ENGINE KEEPS OF A LONG RUN, WHATEVER THE PROVIDER.
 *
 * A long task piles up tool results, and every step sends the whole conversation, so past a point
 * (shared/context-window.ts: 150,000 input tokens, earlier on a small window) old results are
 * cleared. This module is the rule, once, for the server's room in front of every Bot, the built-in
 * agent, the LangGraph engine and (in Python, shared/context_room.py) the Claude Agent SDK engine.
 * Each engine turns its own messages into {@link RoomEntry}s, asks {@link planRoom} what to send, and
 * keeps what it is told to keep ({@link HeldRoom}) with the thread. The numbers come from the provider
 * table (`context_room` in shared/model-call-policy.json).
 *
 * FOUND IN THE PARITY RUNS, 11 Dec 2026 (20 office tasks on staging): five copies of this rule each
 * counted 2.3 characters to a token, where those results measure 3.4, so "150,000" was about 100,000;
 * 54 clearings each broke the provider's cache; the Bot read cleared results back 101 times, because
 * a cleared result left only "[This result was cleared]" behind; and the LangGraph engine kept how
 * hard it had cleared in one server copy's memory, so a step on another copy started again.
 *
 * So, as the leaders do it (searched 11 Dec 2026):
 * - COUNTED IN THE PROVIDER'S OWN TOKENS. A request comes to what the provider said the last one
 *   came to (input, cached included), plus an estimate only for what changed since, as Codex counts
 *   its context (codex-rs/core/src/context_manager/history.rs, `get_total_token_usage`: the last
 *   server-reported usage plus an estimate of the items after it). The table's characters per token
 *   is used only where no provider said anything ({@link HeldRoom.last}).
 * - THE NEWEST RESULTS WHOLE, OLDER ONES AS A SHORT PREVIEW AND A HANDLE. The newest
 *   `keep_recent_tokens` of results stay whole, by size (OpenCode protects the newest 40,000 tokens
 *   of tool output, Gemini CLI 50,000); an older one becomes its first `preview_chars` characters and the handle that
 *   reads it back in one step (the OpenAI Agents SDK trims older outputs to a 200-character preview,
 *   `ToolOutputTrimmer`; Claude Code, Cursor and Gemini CLI keep a preview and a path to the whole).
 *   The handle is the call's id, read by `recall_earlier_results`; a result already kept whole behind
 *   a `res_` handle (the result budget) keeps that handle.
 * - HELD. Once a result is cleared it stays cleared, in the same words, and nothing before the last
 *   cleared result is rewritten again, so every later request starts with the one before it and the
 *   provider reads it from cache ("Any change anywhere in the prefix invalidates everything after it",
 *   claude.com/blog, prompt caching is everything; GPT-6.2+ also drops its reasoning after a prefix
 *   change, developers.openai.com, Reasoning). What was cleared is kept with the thread, not worked out
 *   again, so another server copy, a restart or a new release lands on the same request.
 * - IN BATCHES THAT PAY FOR THE MISS. A clearing breaks the cache from its first result on, so it runs
 *   only past the trigger, clears down to `low_share` of it, and only if it frees at least
 *   `clear_at_least_tokens` (Anthropic's `clear_at_least`, "whether context clearing is worth breaking
 *   your prompt cache").
 * - THE PROVIDER'S OWN WHERE IT HAS ONE. On a route the table gives native clearing (Anthropic's
 *   `clear_tool_uses_20250919`) or native compaction (OpenAI's), the room steps aside
 *   ({@link stepsAside}) and the request carries the provider's edit with the same numbers
 *   ({@link anthropicClearing}), instead of trimming on top of it: one clearing down to the low mark
 *   there too ({@link nativeClearAtLeast}).
 *
 * NOTHING IS LOST. Only what is sent is cut. The thread stays whole, and the handle reads any cleared
 * result back.
 */

import {
  clearTriggerFor,
  contextWindowOf,
  WINDOW_RESERVE_TOKENS,
} from "./context-window";
import {
  CONTEXT_ROOM,
  type ContextRoom,
  type ResultCut,
  type RoomRuleKind,
  type RoutePolicy,
  compactPoints,
  roomRuleOf,
  ruleWindow,
} from "./model-call-policy";
import { READ_RESULT_PART } from "./read-result-part";
import { RECALL_EARLIER_RESULTS } from "./recall-earlier-results";
import { SUBAGENT_TOOL } from "./subagent";
import { SEARCH_TOOLS, TOOLS_FOUND_LINE } from "./tool-search";

/** About what a provider charges for a picture: Anthropic's estimate for a 1,092-pixel square. */
export const IMAGE_TOKENS = 1_600;

/**
 * Steps never left out, and results the provider's own clearing never clears: a search's answer names
 * the tools a Bot may call, on its first line ({@link TOOLS_FOUND_LINE}), which is what the server
 * reads to send them. The room clears a search's answer like any other but keeps that line whole.
 * FOUND IN THE ROOM'S LONG-RUN TEST: kept whole, a 300-step task's sixty searches came to about 50,000
 * tokens that nothing could ever take out.
 */
/** The tools that read a guide or a skill's instructions: kept whole like an answer ({@link KEPT_WHOLE}). */
export const GUIDE_READS: readonly string[] = [
  "read_ui_guide",
  "read_skill",
  "copilotkit_read_skill_file",
];

export const NEVER_CLEARED: readonly string[] = [
  SEARCH_TOOLS,
  // Every answer below too (`KEPT_WHOLE`).
  SUBAGENT_TOOL,
  "message_bot",
  "ask_person",
  /*
   * And the guides a Bot reads to know how to do the job in front of it: how to draw an interface,
   * a skill's instructions. Cleared, they are read again, step after step. FOUND ON CANDIDATE 3
   * (PX-53): the drawing guide read back 8 times once cleared. Claude Code keeps a skill's
   * instructions in its context once invoked, and Anthropic's own clearing leaves a tool's results
   * alone when `exclude_tools` names it (platform.claude.com/docs/en/build-with-claude/context-editing,
   * read 12 Dec 2026).
   */
  ...GUIDE_READS,
];

/**
 * Answers the room clears last, only once nothing else is left to clear (as Anthropic's
 * `exclude_tools` keeps a tool's results out of its own clearing): what costs a whole run or the
 * person's own time to get again, a helper's answer (`run_subagent`), another Bot's
 * (`message_bot`) and the person's (`ask_person`). FOUND ON CANDIDATE 1 (PX-52): a Bot read two long
 * results part by part, the room cleared its two helpers' answers to make room for those parts, and
 * the Bot, refused a second read-back of each, looped until the repeat stop.
 */
export const KEPT_WHOLE: readonly string[] = NEVER_CLEARED.filter(
  (tool) => tool !== SEARCH_TOOLS,
);

/**
 * The heading a read-back names each result it read back by, on every engine (`rereadHeading` in the
 * toolkit, the LangGraph engine's recall): `Result of <tool> (call_id "<id>"):`.
 */
const READ_BACK_HEADING = /^Result of (.+?) \(call_id "([^"]+)"\):$/gm;

/** What a read-back (`recall_earlier_results`) read back, by tool and call id, in order. */
export function readBackOf(entry: {
  readonly tool: string;
  readonly text: string;
}): { tool: string; callId: string }[] {
  if (entry.tool !== RECALL_EARLIER_RESULTS) return [];
  return [...entry.text.matchAll(READ_BACK_HEADING)].flatMap((match) =>
    match[1] && match[2] ? [{ tool: match[1], callId: match[2] }] : [],
  );
}

/**
 * Whether a result is cleared last ({@link KEPT_WHOLE}): an answer that costs a run to get again, or
 * a read-back of one, which takes its source's place. FOUND ON CANDIDATE 2 (DB56): a helper's answer,
 * cleared as a last resort and read back, was cleared again as an ordinary result by the next long
 * transcripts, the same turn's limit on rereads refused a second read-back, and the Bot drafted two
 * replies quoting a speaker who doesn't exist.
 */
export function keptWhole(entry: {
  readonly tool: string;
  readonly text: string;
}): boolean {
  return (
    KEPT_WHOLE.includes(entry.tool) ||
    readBackOf(entry).some((source) => KEPT_WHOLE.includes(source.tool))
  );
}

/**
 * HOW THE ROOM TRAVELS OVER PLAIN AG-UI, SO EVERY BOT GETS IT.
 *
 * The server makes room in what it sends every Bot, and keeps the thread's room with the thread. It
 * forwards each run what it applied (`forwardedProps[CONTEXT_ROOM_PROP]`, a {@link ForwardedRoom}),
 * so a Bot that calls the model itself counts from the same place and starts at the same level.
 * A Bot that learns something the server can't see hands it back as a `CUSTOM` event named
 * {@link CONTEXT_ROOM_EVENT} whose value is a {@link RoomReport}: the level a refusal took its turn
 * to, and what its first model call of the run came to in the provider's own count. A Bot that
 * sends the provider's own clearing when told declares {@link CONTEXT_ROOM_CAPABILITY} in its AG-UI
 * capabilities (`{"custom": {"openbot.contextRoom": {"native": true}}}`), and the server then steps
 * aside for it on a route that has one. A stock AG-UI agent ignores all three: the server makes room
 * for it, and counts by its RUN_FINISHED usage.
 */
export const CONTEXT_ROOM_PROP = "openbotContextRoom";
export const CONTEXT_ROOM_EVENT = "openbot.context_room";
export const CONTEXT_ROOM_CAPABILITY = "openbot.contextRoom";

/** The words a result kept whole behind the result budget's handle carries, and its handle. */
const KEPT_HANDLE = /kept whole under handle "(res_[0-9a-f]{24})"/;
/** A result that names a `res_` handle: one kept whole behind it, or a read of one. */
const RES_HANDLE = /\bres_[0-9a-f]{24}\b/;
/** The result budget's own note line, kept word for word in a preview. */
const KEPT_NOTE =
  /\[OpenBot: this answer is [^\]\n]*kept whole under handle "res_[0-9a-f]{24}"[^\]\n]*\]/;

/** One message of a conversation, as the room sees it, whatever the engine's message type. */
export type RoomEntry =
  | {
      readonly kind: "result";
      /** The call this result answers: also its handle. */
      readonly callId: string;
      /** The tool that was called. */
      readonly tool: string;
      /** The result's words, as they would be sent. */
      readonly text: string;
      readonly images?: number;
      /**
       * The engine's own word that the call failed, where its messages carry one: AG-UI's `error`
       * on a tool message, the AI SDK's `error-text`/`error-json` output, LangChain's
       * `status: "error"`, Claude's `is_error`. The words are read too ({@link failureOf}).
       */
      readonly failed?: boolean;
      /** The call's arguments, as the model sent them: an object, or its JSON text. */
      readonly args?: unknown;
    }
  | {
      readonly kind: "other";
      /** How many characters it sends: text, reasoning, a call's name and arguments. */
      readonly chars: number;
      readonly images?: number;
      /** The calls it makes, where it is the model's step. */
      readonly callIds?: readonly string[];
      /** A message from the person: a new turn begins here. */
      readonly fromPerson?: boolean;
      /** Its id, for a message from the person (the turn a level belongs to). */
      readonly id?: string;
    };

/** A result cleared, and the words sent in its place, word for word for the rest of the thread. */
export type Cleared = { readonly callId: string; readonly note: string };

/**
 * What a thread keeps of its room between steps, wherever it is kept (the server's database, or a
 * Bot's own store): a plain JSON value.
 */
export type HeldRoom = {
  readonly v: 1;
  /** Every result cleared, in the order it was cleared. */
  readonly cleared: readonly Cleared[];
  /**
   * Every step left out whole, call and results, by its first call's id, in the order left out. A task
   * of hundreds of steps outgrows the room on its notes alone; then its oldest steps go.
   */
  readonly leftOut?: readonly string[];
  /**
   * The last request the provider counted: how many characters the room counted in it, and the
   * input tokens the provider said it came to, cached included.
   */
  readonly last?: {
    readonly chars: number;
    readonly tokens: number;
    /**
     * Characters a token the provider counted on what was added between its last two counts: the
     * text's own density, whatever the instructions and tools around it weigh.
     */
    readonly rate?: number;
  };
  /**
   * How hard the turn had to be cleared after a provider refused it as too long: kept so every later
   * step of the same turn starts there instead of being refused first. `turn` is the id of the
   * person's message that began the turn; a new message starts again at stage 0.
   */
  readonly level?: {
    readonly turn: string;
    readonly stage: number;
    readonly trigger: number;
    readonly accepted: number;
  };
};

export const EMPTY_ROOM: HeldRoom = { v: 1, cleared: [] };

/** The rule one request is made room in by. */
export type RoomRule = {
  /** Make room once a request passes this many tokens. */
  readonly trigger: number;
  /** Down to this many, then hold. */
  readonly low: number;
  /**
   * How many of the newest results the provider's own clearing keeps, where it clears
   * (`clearResults` false): it counts them.
   */
  readonly keep: number;
  /**
   * How many tokens of the newest results stay whole, newest first, where the room clears: by size,
   * not by count, so one job's long parts stay together and a run of small results all stay. The
   * newest result and the latest step's always do, whatever their size.
   */
  readonly keepTokens: number;
  /** Clear nothing unless at least this many tokens would go, short of the `ceiling`. */
  readonly clearAtLeast: number;
  /** How much of a cleared result stays, beside its handle. */
  readonly previewChars: number;
  /** Characters per token, only where no provider count is known. */
  readonly charsPerToken: number;
  /**
   * Whether nothing before the last cleared result may be cleared now (the boundary holds). A harder
   * try after a refusal lets go of it: fitting matters more than the cache then.
   */
  readonly holdBoundary: boolean;
  /**
   * Whether the room clears results itself. Not where the provider clears them on its side
   * ({@link stepsAside} "clearing"): then only old steps are left out here, once what the provider
   * counted passes the trigger, a result older than the newest `keep` taken as the provider's
   * placeholder.
   */
  readonly clearResults: boolean;
  /** Whether the Bot is offered `recall_earlier_results`, so a note says how to read it back. */
  readonly recall: boolean;
  /**
   * The room old steps (every result cleared) may take, in tokens, before the oldest are left out
   * whole, down to `lowShare` of it.
   */
  readonly oldSteps: number;
  /** The share of a room it is brought down to once passed: the table's `low_share`. */
  readonly lowShare: number;
  /**
   * The count past which the room clears whatever it must, a whole band or not, letting the newest
   * results kept whole go too ({@link nativeCeiling}). Where the provider clears results itself
   * (`clearResults` false), also where the room clears them here after all.
   */
  readonly ceiling: number;
  /** Where the provider clears results itself, the least it clears at once (`nativeClearAtLeast`). */
  readonly nativeLeast: number;
  /**
   * Whether a helper's, another Bot's or the person's answer given in the turn now under way is kept
   * whole whatever the count (planRoom, step 3). False only on a harder try after the provider
   * refused the turn as too long. Absent: true.
   */
  readonly keepsTurnAnswers?: boolean;
  /**
   * The kind of rule the route keeps its history by (`room_rules` in the provider table). Absent:
   * `clear`, the rule above.
   */
  readonly kind?: RoomRuleKind;
  /**
   * Where the rule is `cut_once`: how every result is cut once, as it arrives, and sent cut on every
   * request after, byte for byte ({@link cutResult}).
   */
  readonly cut?: ResultCut;
  /**
   * Where the rule is `cut_once`: the count past which the provider's own compaction runs (the
   * model gateway sends it). The room itself clears only past `trigger`, the hard cap, as a last
   * resort where nothing compacted.
   */
  readonly compactAt?: number;
  /** Where the rule is `cut_once` or `compact`: the window it counts in. */
  readonly window?: number;
  /**
   * Where the rule is `compact` (Claude Code's): how many tokens of the newest messages a compaction
   * keeps word for word. Its `compactAt` (and `trigger`) is where the model gateway compacts; the
   * room makes room only as a last resort where nothing compacted ({@link planRoom}).
   */
  readonly keepRecent?: number;
  /**
   * Where the rule is `compact`: the count no request may pass, near the model's own window (its
   * window less `hard_cap_buffer_tokens`). The room makes room past `trigger` only where the
   * provider counted the last request past it (no gateway compacted), or past this.
   */
  readonly hardCap?: number;
  /** The rule's name in `room_rules`, where it was picked by route ({@link roomRuleFor}). */
  readonly name?: string;
  /** The provider row the rule was picked for, where known. */
  readonly route?: string;
};

/** What a route's rule is asked with: the route, the run's model and what is known of its window. */
export type RoomQuestion = {
  readonly route?: Pick<RoutePolicy, "context">;
  readonly model?: string;
  /** The model's window, as its listing or the shared table gives it (`contextWindowFor`). */
  readonly window?: unknown;
  /** Where the model's price rises for the whole request (`priceCliffTokens`). */
  readonly priceCliffTokens?: number;
  /** Where the provider makes room itself (`stepsAside`). */
  readonly native?: NativeRoom;
  readonly table?: ContextRoom;
};

/**
 * THE ONE PLACE A ROUTE'S RULE IS PICKED, for every engine: the rule its row in the provider table
 * names (`context.room_rule`, `room_rules` in shared/model-call-policy.json).
 * - `clear` (every route that names none): the room above, past the trigger of
 *   shared/context-window.ts ({@link clearTriggerFor}), exactly as before.
 * - `cut_once` (the OpenAI routes, Codex's own rule): every result cut once as it arrives
 *   ({@link cutResult}); nothing cleared below the hard cap (95% of the rule's window), where the
 *   room clears only as a last resort; the provider's compaction at 90% (`compactAt`), sent by the
 *   model gateway; a cut result's whole kept under the handle its marker names ({@link cutNote}).
 * - `compact` (the Claude routes, Claude Code's own rule): nothing cleared mid-run, so every request
 *   starts with the one before; at the auto-compact window less its buffer (`compactAt`: about
 *   367,000 on a native-1M model) the model gateway compacts with a summary asked on the same
 *   prefix, keeping the newest `keepRecent` tokens word for word; the room makes room (from
 *   `trigger`, the compaction point) only as a last resort, where the provider still counted a
 *   request past it (no gateway compacted) or one would pass `hardCap`. Never the provider's own clearing
 *   ({@link anthropicClearing}), whatever the row offers. Read-back stays (`recall_earlier_results`).
 */
export function roomRuleFor(question: RoomQuestion): RoomRule {
  const table = question.table ?? CONTEXT_ROOM;
  const policy = roomRuleOf(question.route);
  // Named, with the row it was picked for: what every change of the history says it was made by.
  const named = {
    name: policy.name,
    ...(question.route && "id" in question.route
      ? { route: String(question.route.id) }
      : {}),
  };
  if (policy.kind === "compact") {
    const { window, compactAt, hardCap } = compactPoints(
      policy,
      question.model,
      contextWindowOf(question.window),
    );
    return {
      // Never the provider's own clearing on a compact route; the room's batch runs from the
      // compaction point, and only where nothing compacted (planRoom).
      ...roomRule(compactAt, table),
      recall: policy.read_back,
      kind: "compact",
      charsPerToken: policy.chars_per_token,
      compactAt,
      window,
      ...(policy.keep_recent_tokens !== undefined
        ? { keepRecent: policy.keep_recent_tokens }
        : {}),
      hardCap,
      ...named,
    };
  }
  if (policy.kind !== "cut_once")
    return {
      ...roomRule(
        clearTriggerFor(question.window, question.priceCliffTokens),
        table,
        question.native,
      ),
      ...(question.route ? named : {}),
    };
  const listed = contextWindowOf(question.window);
  const window = Math.min(
    ruleWindow(policy, question.model),
    listed ?? Number.POSITIVE_INFINITY,
  );
  const cap = Math.floor(window * policy.hard_cap_share);
  return {
    ...roomRule(cap, table),
    recall: policy.read_back,
    kind: "cut_once",
    cut: policy.result_cut,
    compactAt: Math.floor(window * policy.compact_at_share),
    window,
    ...named,
  };
}

/**
 * The rule with no cut of its own: for a room that can't keep a cut result whole to be read (an
 * engine with no store), whose model calls go through OpenBot's model gateway, which cuts every
 * result there with the note naming where it is kept (model-gateway/compaction/codex.ts). Cut here
 * first, with no note, the rest would be out of reach.
 */
export function withoutCut(rule: RoomRule): RoomRule {
  const { cut: _cut, ...rest } = rule;
  return rest;
}

/**
 * A route's rule at a turn's level after a refusal (`levelOf`): the rule itself at stage 0 and its
 * own trigger; else cleared harder from the level's trigger ({@link harderRule}), still cutting
 * every result where the route cuts, never offering a read-back the route doesn't.
 */
export function ruleAtLevel(
  base: RoomRule,
  level: { readonly stage: number; readonly trigger: number },
  table: ContextRoom = CONTEXT_ROOM,
): RoomRule {
  if (level.stage <= 0 && level.trigger === base.trigger) return base;
  const rule =
    level.stage > 0
      ? harderRule(level.trigger, level.stage, table)
      : roomRule(
          level.trigger,
          table,
          base.clearResults ? undefined : "clearing",
        );
  return {
    ...rule,
    recall: rule.recall && base.recall,
    ...(base.kind ? { kind: base.kind } : {}),
    ...(base.cut ? { cut: base.cut } : {}),
    ...(base.compactAt !== undefined ? { compactAt: base.compactAt } : {}),
    ...(base.window !== undefined ? { window: base.window } : {}),
    ...(base.keepRecent !== undefined ? { keepRecent: base.keepRecent } : {}),
    ...(base.name !== undefined ? { name: base.name } : {}),
    ...(base.route !== undefined ? { route: base.route } : {}),
    // A harder try after a refusal must fit: no waiting on the gateway there.
    ...(base.hardCap !== undefined && level.stage <= 0
      ? { hardCap: base.hardCap }
      : {}),
  };
}

/**
 * How much of a request old steps may take as their calls and notes, in tokens, before the oldest
 * are left out whole: about two hundred steps. The server's room has held old steps to it since a
 * task of 2,400 steps outgrew its window on calls and notes alone.
 */
export const OLD_STEPS_TOKENS = 25_000;

/** About how long the provider's own placeholder for a result it cleared is, in characters. */
const PROVIDER_PLACEHOLDER_CHARS = 100;

/** The rule past `trigger`, with the table's numbers; `native` where the provider makes room itself. */
export function roomRule(
  trigger: number,
  table: ContextRoom = CONTEXT_ROOM,
  native?: NativeRoom,
): RoomRule {
  return {
    trigger,
    low: Math.floor(trigger * table.low_share),
    keep: table.keep_recent_results,
    /*
     * Never more than half the room between the trigger and the low mark, so a clearing can reach the
     * low mark with the notes of a long run in the way too. FOUND BY THE ENGINE'S LONG-RUN TEST: kept
     * up to the whole of that room, a 200-step task at a 37,000 trigger could never get below about
     * 30,000, and cleared a result or two on every few steps, each a miss of the cache.
     */
    keepTokens: Math.min(
      table.keep_recent_tokens,
      Math.floor((trigger * (1 - table.low_share)) / 2),
    ),
    /*
     * A whole band, from the trigger down to the low mark, as Anthropic's own clearing is told
     * (`nativeClearAtLeast`), so between two clearings the history only grows. FOUND ON CANDIDATE 2
     * (12 Dec 2026): 215 of 446 ChatGPT-plan calls rewrote earlier history, 212 of them mid-run. A Bot
     * whose instructions and tools came to 50,000-60,000 tokens sat at the 60,000 low mark of a
     * 100,000 trigger, so each clearing stopped just under the trigger and the next step or two
     * cleared again, each a miss of the cache and, on GPT-6.2 and later, of the reasoning carried.
     */
    clearAtLeast: nativeClearAtLeast(trigger, table),
    previewChars: table.preview_chars,
    charsPerToken: table.chars_per_token_fallback,
    holdBoundary: table.hold_boundary,
    clearResults: native !== "clearing",
    recall: true,
    oldSteps: OLD_STEPS_TOKENS,
    lowShare: table.low_share,
    /*
     * Where a clearing can't free a whole band yet (what can't be cleared, instructions, tools and the
     * newest results, sits close under the trigger), the request may grow to this before the room
     * clears anyway: the same ceiling as where the room takes over from the provider's own clearing.
     */
    ceiling: nativeCeiling(trigger, table),
    nativeLeast: native === "clearing" ? nativeClearAtLeast(trigger, table) : 0,
  };
}

/**
 * WHERE THE PROVIDER'S OWN CLEARING STOPPED KEEPING UP, THE ROOM TAKES OVER.
 *
 * Anthropic clears only where at least `clear_at_least` can go (`nativeClearAtLeast`), and never what
 * its `exclude_tools` names or the newest it keeps. A run whose old room is mostly helpers' answers,
 * other Bots' and the person's, or a few large results kept as the newest, has less than that to
 * clear: Anthropic then clears nothing, and every request grows past the trigger toward the window,
 * until the provider refuses one. The leaders never wait for that: Anthropic calls compaction "the
 * primary strategy for managing context in long-running conversations", its clearing "useful for
 * specific scenarios", and says only that where `clear_at_least` can't be met "the strategy isn't
 * applied" (platform.claude.com/docs/en/build-with-claude/context-editing); Claude Code "manages
 * context automatically as you approach the auto-compact window" (code.claude.com/docs/en/
 * how-claude-code-works, "When context fills up"). Both read 12 Dec 2026.
 *
 * So where the provider clears, the room still counts every request (what the provider said the one
 * before came to, plus what is new), and once that passes this ceiling, the provider evidently did
 * not clear: the room clears and leaves out on that request itself, down to the low mark, as on any
 * route. Under the ceiling it steps aside again. The ceiling: the trigger plus what Anthropic may
 * leave above it between two of its own clearings (one `clear_at_least`), never more than half of
 * what the trigger keeps free below the window or the price cliff for the step's own growth
 * (`WINDOW_RESERVE_TOKENS`), so a request the room makes never reaches either.
 */
export function nativeCeiling(
  trigger: number,
  table: ContextRoom = CONTEXT_ROOM,
): number {
  return Math.floor(
    trigger +
      Math.min(
        nativeClearAtLeast(trigger, table),
        Math.floor(WINDOW_RESERVE_TOKENS / 2),
      ),
  );
}

/**
 * Each try after the provider still refused a request as too long, cleared harder: fewer results
 * kept, down to none, any size of clearing, and the boundary let go of. Three tries, as Claude Code
 * gives up compacting after three failures in a row. `stage` 1 to 3; 0 is {@link roomRule}.
 */
export function harderRule(
  trigger: number,
  stage: number,
  table: ContextRoom = CONTEXT_ROOM,
): RoomRule {
  const base = roomRule(trigger, table);
  if (stage <= 0) return base;
  const keep = [3, 1, 0][Math.min(stage, 3) - 1] ?? 0;
  const keepTokens = Math.floor(
    base.keepTokens * ([0.75, 0.25, 0][Math.min(stage, 3) - 1] ?? 0),
  );
  /*
   * Any amount: after a refusal the request must fit, and the turn's later steps too. FOUND IN THE
   * LONG-RUN TEST: with a batch minimum here, an agent whose tool schemas filled most of its window
   * was sent the refused request again unchanged, and its turn ended on the refusal.
   */
  const clearAtLeast = 0;
  return {
    ...base,
    keep,
    keepTokens,
    clearAtLeast,
    holdBoundary: false,
    keepsTurnAnswers: false,
  };
}

/** Whitespace run together, so a preview's few characters carry words, not indentation. */
function squeezed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A string cut at `length` UTF-16 units, never inside a surrogate pair. */
function headOf(text: string, length: number): string {
  if (text.length <= length) return text;
  const code = text.charCodeAt(length - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? length - 1 : length);
}

/** The result budget's note line in a result kept whole behind its handle, as it is written. */
function keptNoteOf(text: string): string | undefined {
  const line = KEPT_NOTE.exec(text)?.[0];
  if (line) return line;
  // A JSON result carries the note in its "openbot_note" field.
  const field = /"openbot_note"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
  if (!field) return undefined;
  try {
    const note = JSON.parse(field) as unknown;
    return typeof note === "string" && KEPT_HANDLE.test(note)
      ? note
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A CALL THAT FAILED STAYS FAILED, WHATEVER IS CLEARED.
 *
 * FOUND ON CANDIDATE 2 (NX-11, 12 Dec 2026): a Bot guessed a Gmail thread id, Gmail answered 404 "not
 * found" at 02:15:18, the answer was cleared to make room, and six minutes later the Bot cited that id
 * in a handoff page as "the setup email". Its call, with the id, was still in the conversation; what
 * it came to was not. A note that keeps only a result's first characters keeps a failure only by
 * chance (where it is written first and the id is beside it), and a step left out whole keeps nothing.
 *
 * The leaders keep failures through every cut (searched 12 Dec 2026): Claude Code's compaction summary
 * has a section of its own for "Errors and fixes" (its compact prompt, v2.0.69); Anthropic's own
 * compaction summary keeps "Errors encountered and how they were resolved" (platform.claude.com/docs/
 * en/build-with-claude/context-editing); Gemini CLI's says "All crucial details, plans, errors, and
 * user directives MUST be preserved" (packages/core/src/prompts/snippets.ts); Manus leaves failed
 * actions and their errors in on purpose, "Erasing failure removes evidence" (manus.im/blog,
 * Context Engineering for AI Agents); the OpenAI Agents SDK's `ToolOutputTrimmer` never trims an
 * output of 500 characters or fewer, which an error almost always is.
 *
 * So a failed result's note keeps one line of what failed, ahead of its preview and never cut by it:
 * the call, its key arguments and the outcome, `Failed: <tool>(<args>) → not found (404): <what the
 * app said>`. A failure is known by the engine's own flag where its messages carry one
 * ({@link RoomEntry} `failed`), or by its words: the openings OpenBot writes every failed app call's
 * answer with (`call-outcome.ts` on the server, on every Bot's app calls), a runtime's `Error: `,
 * Claude Code's `<tool_use_error>`, and a JSON answer flagged failed at its top (MCP's `isError`,
 * `"successful": false`, `"ok": false`, `"error": true`). And where old steps are left out whole, a
 * step that failed goes last.
 */
const FAILED_OPENINGS: readonly string[] = [
  "The vendor reported an error:",
  "That tool could not be called",
  "That host operation could not be completed",
];
/** A runtime's word that a call threw (the AI SDK, CopilotKit, LangGraph's `ToolNode`). */
const RUNTIME_ERROR = /^Error: /;
const TOOL_USE_ERROR = /^<tool_use_error>/;
/** Only an answer this short is read as JSON for its flag: a failure is short. */
const FAILURE_JSON_CHARS = 20_000;
/** How much of a failed answer is read for its status and what it said. */
const FAILURE_WINDOW_CHARS = 4_000;
/** How much of what a failed call said its note keeps. */
const FAILED_SAID_CHARS = 160;
/** How many of a call's arguments a failed call's note names, and how much of each. */
const FAILED_ARGS = 4;
const FAILED_ARG_CHARS = 80;
const STATUS_FIELD =
  /"(?:code|status|statusCode|status_code)"[ \t\r\n]*:[ \t\r\n]*"?([45][0-9][0-9])(?![0-9])/;
const STATUS_WORDS =
  /\b(?:HTTP(?:\/[0-9.]+)?|status(?: code)?:?)[ \t]+([45][0-9][0-9])(?![0-9])/i;
// Words apart from letters and digits, so an app's own code counts too (`channel_not_found`).
const NOT_FOUND_WORDS =
  /(?<![A-Za-z0-9])(?:not[_ ]found|does not exist|doesn't exist|no such|could not find)(?![A-Za-z0-9])/i;
const REFUSED_WORDS =
  /(?<![A-Za-z0-9])(?:unauthori[sz]ed|forbidden|permission[_ ]denied|access denied)(?![A-Za-z0-9])/i;
const MESSAGE_FIELD =
  /"(?:message|error_description|detail)"[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\.)*")/;

/** Leading space and line breaks, as JSON and the openings above count it. */
function leadingSpaceGone(text: string): string {
  return text.replace(/^[ \t\r\n]+/, "");
}

/** A JSON answer flagged failed at its top, or undefined. */
function flaggedJson(body: string): Record<string, unknown> | undefined {
  if (!body.startsWith("{") || body.length > FAILURE_JSON_CHARS)
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return undefined;
  const top = parsed as Record<string, unknown>;
  return top.isError === true ||
    top.is_error === true ||
    top.error === true ||
    top.successful === false ||
    top.success === false ||
    top.ok === false ||
    top.status === "error" ||
    top.status === "failed"
    ? top
    : undefined;
}

/** What a JSON answer flagged failed says went wrong, from its own fields. */
function saidInJson(top: Record<string, unknown>): string | undefined {
  const error = top.error;
  const content = top.content;
  const first = Array.isArray(content) ? content[0] : undefined;
  const candidates = [
    top.message,
    typeof error === "string" ? error : undefined,
    error && typeof error === "object" && !Array.isArray(error)
      ? (error as Record<string, unknown>).message
      : undefined,
    typeof content === "string" ? content : undefined,
    first && typeof first === "object" && !Array.isArray(first)
      ? (first as Record<string, unknown>).text
      : undefined,
  ];
  return candidates.find(
    (said): said is string => typeof said === "string" && squeezed(said) !== "",
  );
}

/**
 * Whether a result is a call that failed, and if so its outcome as its note keeps it: `not found
 * (404): Requested entity was not found.`. Undefined for a result that did not fail.
 */
export function failureOf(entry: {
  readonly text: string;
  readonly failed?: boolean;
}): string | undefined {
  const text = leadingSpaceGone(entry.text);
  const body = leadingSpaceGone(text.replace(RUNTIME_ERROR, ""));
  const json = flaggedJson(body);
  const failed =
    entry.failed === true ||
    RUNTIME_ERROR.test(text) ||
    FAILED_OPENINGS.some((opening) => body.startsWith(opening)) ||
    TOOL_USE_ERROR.test(body) ||
    json !== undefined;
  if (!failed) return undefined;
  const window = headOf(body, FAILURE_WINDOW_CHARS);
  const code = STATUS_FIELD.exec(window)?.[1] ?? STATUS_WORDS.exec(window)?.[1];
  const kind =
    code === "404"
      ? "not found"
      : code === "401" || code === "403"
        ? "refused"
        : code
          ? "failed"
          : NOT_FOUND_WORDS.test(window)
            ? "not found"
            : REFUSED_WORDS.test(window)
              ? "refused"
              : "failed";
  const status = code ? `${kind} (${code})` : kind;
  let said = json ? saidInJson(json) : undefined;
  if (said === undefined) {
    const field = MESSAGE_FIELD.exec(window)?.[1];
    if (field)
      try {
        const value = JSON.parse(field) as unknown;
        if (typeof value === "string" && squeezed(value)) said = value;
      } catch {
        // Not a JSON string after all: the first line below says it.
      }
  }
  said ??= body.replace(TOOL_USE_ERROR, "").split("\n", 1)[0] ?? "";
  const flat = squeezed(said);
  const head = headOf(flat, FAILED_SAID_CHARS);
  const words = (head.length < flat.length ? `${head}…` : head).replace(
    /\.+$/,
    "",
  );
  // In quotes: what an app said is its words, never OpenBot's (it may come from inside its
  // untrusted envelope).
  return words ? `${status}: "${words}"` : status;
}

/** A call's key arguments as a failed call's note names them: `thread_id "1a1b…", format "full"`. */
export function keyArgsOf(args: unknown): string {
  let value = args;
  if (typeof value === "string") {
    if (value.length > FAILURE_JSON_CHARS) return "";
    try {
      value = JSON.parse(value);
    } catch {
      return "";
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const shown: string[] = [];
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (shown.length >= FAILED_ARGS) break;
    if (/^[0-9]+$/.test(key)) continue;
    if (typeof field === "string") {
      const flat = squeezed(field);
      if (!flat) continue;
      const head = headOf(flat, FAILED_ARG_CHARS);
      shown.push(`${key} "${head}${head.length < flat.length ? "…" : ""}"`);
    } else if (typeof field === "number" && Number.isSafeInteger(field))
      shown.push(`${key} ${field}`);
    else if (typeof field === "boolean") shown.push(`${key} ${field}`);
  }
  return shown.join(", ");
}

/**
 * What a cleared result says in its place: its tool, its first characters, how long it was, and how
 * to read it whole in one step. Written for the model. Where the result is already kept whole behind
 * a `res_` handle, that handle's own note is kept word for word, and reads it back. Where the call
 * failed, the note says so first, with what it named ({@link failureOf}).
 */
export function previewNote(
  entry: {
    readonly callId: string;
    readonly tool: string;
    readonly text: string;
    readonly failed?: boolean;
    readonly args?: unknown;
  },
  previewChars: number = CONTEXT_ROOM.preview_chars,
  recall = true,
): string {
  // A search's first line names the tools it found, and stays whole: the server reads it.
  const first = entry.text.split("\n", 1)[0] ?? "";
  const found =
    NEVER_CLEARED.includes(entry.tool) && first.startsWith(TOOLS_FOUND_LINE)
      ? first
      : undefined;
  const body = found ? entry.text.slice(first.length) : entry.text;
  const kept = keptNoteOf(body);
  const flat = squeezed(kept ? body.replace(kept, "") : body);
  const head = headOf(flat, previewChars);
  const more = head.length < flat.length ? "…" : "";
  const tool = entry.tool || "a tool";
  /*
   * A read-back's note names what it read back: the recall reads the source, never a recall's own
   * answer, so a handle to the read-back itself would find nothing.
   */
  const sources = [
    ...new Set(readBackOf(entry).map((source) => source.callId)),
  ];
  const handle =
    sources.length > 1
      ? `each call_id of ${sources.map((id) => `"${id}"`).join(", ")} to read them whole.`
      : `call_id "${sources[0] ?? entry.callId}" to read it whole.`;
  // Where the Bot is offered no way to read it back (`recall`), the note says nothing of one.
  const how = kept
    ? ` ${kept}`
    : recall
      ? ` Call ${RECALL_EARLIER_RESULTS} with ${handle}`
      : "";
  const failure = found ? undefined : failureOf(entry);
  const args = failure ? keyArgsOf(entry.args) : "";
  const cleared = failure
    ? `cleared to make room. Failed: ${tool}${args ? `(${args})` : ""} → ${failure}. It began`
    : "cleared to make room";
  const note = `[Earlier result of ${tool}, ${entry.text.length.toLocaleString("en-US")} characters, ${cleared}: "${head}${more}"${how}]`;
  return found ? `${found}\n${note}` : note;
}

/**
 * A RESULT CUT ONCE, AS IT ARRIVES, ON A `cut_once` ROUTE: Codex's own cut, byte for byte.
 *
 * Codex records every tool result cut to its model's `truncation_policy` (gpt-6.x: 10,000 tokens,
 * with a 20% allowance) and never touches it again (openai/codex core/src/context_manager/
 * history.rs:915-925): its UTF-8 bytes counted at 4 a token, the first and last halves of the budget
 * kept, each cut on a character's edge, and `…N tokens truncated…` between them, N the tokens taken
 * out (utils/string/src/truncate.rs:6, :28-40, :149-152; read 12 Dec 2026). The cut is a pure
 * function of the result, so every engine and every request sends the same bytes with nothing kept,
 * and it is cut again to itself: a result already cut by a room in front (the server's, before a
 * Bot) is sent as it came.
 */
export function cutResult(
  text: string,
  cut: ResultCut,
  /**
   * OpenBot's words after Codex's marker, where the whole result is kept to be read: its handle and
   * the two tools that read it ({@link cutNote}). Codex has none (its own tools page themselves);
   * kept so nothing cut on arrival becomes unreachable.
   */
  note?: string,
): string {
  const maxBytes = Math.floor(cut.limit * cut.allowance) * cut.bytes_per_token;
  const bytes = UTF8.encode(text);
  if (bytes.length <= maxBytes) return text;
  // Already cut, by a room in front or the gateway: sent as it came.
  if (bytes.length <= maxBytes + CUT_SLACK_BYTES && cutMarkerIn(text, cut))
    return text;
  const left = Math.floor(maxBytes / 2);
  const right = maxBytes - left;
  let start = left;
  while (start > 0 && isContinuation(bytes[start])) start -= 1;
  let end = bytes.length - right;
  while (end < bytes.length && isContinuation(bytes[end])) end += 1;
  const removed = Math.ceil((bytes.length - maxBytes) / cut.bytes_per_token);
  const decoder = new TextDecoder();
  const marker = cut.marker.replace("{n}", String(removed));
  return `${decoder.decode(bytes.subarray(0, start))}${marker}${note ? `\n${note}\n` : ""}${decoder.decode(bytes.subarray(end))}`;
}

/** Room past the budget a cut result may take: the marker and OpenBot's note beside it. */
const CUT_SLACK_BYTES = 2_048;

/**
 * What a cut result says where its middle was, after Codex's marker: the handle it is kept whole
 * under, and the two tools every Bot holds from the start that read it, by search or by lines and
 * parts. The same words on every engine, the gateway and every later request.
 */
export function cutNote(handle: string, tool: string): string {
  const name = tool || "a tool";
  return `[OpenBot: the middle of this result of ${name} was cut to fit. It is kept whole under handle "${handle}": search it with ${RECALL_EARLIER_RESULTS} {"handle": "${handle}", "search": "words to find"}, or read a range of lines or a part with ${READ_RESULT_PART} {"handle": "${handle}", "lines": "120-260"}.]`;
}

const UTF8 = new TextEncoder();

function isContinuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}

function cutMarkerIn(text: string, cut: ResultCut): boolean {
  const [before, after] = cut.marker.split("{n}");
  const at = text.indexOf(before ?? "");
  if (at < 0) return false;
  const digits = /^[0-9]+/.exec(text.slice(at + (before ?? "").length))?.[0];
  return (
    digits !== undefined &&
    text.startsWith(after ?? "", at + (before ?? "").length + digits.length)
  );
}

/** The id of the note that says where earlier steps were left out. Never kept in a conversation. */
export const LEFT_OUT_ID = "openbot:context-room:left-out";

/**
 * What stands, as a message from the person right after their latest one, where earlier steps were
 * left out. Its count changes only when more steps are left out, never from one request to the next.
 */
export function leftOutNote(steps: number, recall = true): string {
  return `[${steps} earlier steps of this task, each a tool call and its result, were left out here to make room in the conversation. They were done: do not do them again.${recall ? ` Call ${RECALL_EARLIER_RESULTS} with a few words to read any of their results back.` : ""}]`;
}

/** Whether a result's words are already a room's note. */
export function isRoomNote(text: string): boolean {
  return (
    text.startsWith("[Earlier result of ") ||
    text.startsWith("[This result was cleared to make room") ||
    (text.startsWith(TOOLS_FOUND_LINE) &&
      text.includes("\n[Earlier result of "))
  );
}

/**
 * A text as a request sends it: as a JSON string, its quotes, backslashes and line breaks escaped.
 * Where no provider count is known, characters per token multiply what is sent, not the words alone.
 * FOUND BY THE RUN-SHAPE REPLAY: counted by their words, JSON-heavy results came to about half again
 * as much as sent, and a step went past its ceiling.
 */
export function sentChars(text: string): number {
  return JSON.stringify(text).length;
}

function entryChars(entry: RoomEntry, note: string | undefined): number {
  // A picture, in the characters its tokens come to, so it counts as a picture does.
  const pictures =
    (entry.images ?? 0) * IMAGE_TOKENS * CONTEXT_ROOM.chars_per_token_fallback;
  if (entry.kind === "other") return entry.chars + pictures;
  return note !== undefined
    ? sentChars(note)
    : sentChars(entry.text) + pictures;
}

/** What one request comes to, and how it was counted. */
export type RoomPlan = {
  /** Every result sent as its note, by call id: what was cleared before, and now. */
  readonly notes: ReadonlyMap<string, string>;
  /** What this request cleared, to keep with the thread. Empty when nothing new was cleared. */
  readonly added: readonly Cleared[];
  /**
   * Every call whose step is left out whole, by id: the step's message and every result of its calls
   * are not sent. Earlier left out and now.
   */
  readonly leftOut: ReadonlySet<string>;
  /** The steps this request left out, by first call id, to keep with the thread. */
  readonly leftOutAdded: readonly string[];
  /** How many steps are left out in all: the note's count ({@link leftOutNote}), 0 for no note. */
  readonly leftOutSteps: number;
  /** About how many tokens the request comes to, as sent. */
  readonly tokens: number;
  /** How the count was made: from the provider's last count, or by characters alone. */
  readonly counted: "usage" | "estimate";
  /** How many characters the room counted in what is sent: kept with the provider's count after. */
  readonly chars: number;
  /**
   * A clearing that freed less than a band because the latest two steps' results stay whole: the one
   * case a clearing short of a band is made (see `recentCalls` in {@link planRoom}). Absent otherwise.
   */
  readonly floorForced?: true;
  /** Where room was made: about how many tokens the request came to before. */
  readonly tokensBefore?: number;
};

type Step = { at: number; id: string; calls: readonly string[] };

/**
 * What one request sends: everything already cleared or left out, as before, and past the trigger,
 * one batch, down to `low`, if it frees `clearAtLeast`:
 *  1. the oldest results after the boundary become their notes: never the newest `keep`, any result
 *     of the latest step, a `search_tools` result, or one as short as its note;
 *  2. where that can't reach `low` (a task of hundreds of steps fills the room with notes alone), the
 *     oldest steps after the boundary are left out whole, call and results: never the latest step,
 *     one that searched for tools, or one with a result still whole.
 * `extraChars` is what else the request carries that the room counts (the tools' definitions).
 */
export function planRoom(
  entries: readonly RoomEntry[],
  held: HeldRoom | undefined,
  rule: RoomRule,
  extraChars = 0,
  /**
   * Where the caller keeps a cut result whole to be read (the server's store): the note naming its
   * handle ({@link cutNote}), for a result about to be cut. Undefined: Codex's marker alone.
   */
  cutNoteFor?: (entry: {
    readonly callId: string;
    readonly tool: string;
    readonly text: string;
  }) => string | undefined,
): RoomPlan {
  const cut = rule.cut;
  if (!cut) return planCleared(entries, held, rule, extraChars);
  /*
   * On a `cut_once` route every result is sent cut ({@link cutResult}), on every request, so the
   * room counts and clears what is sent. A cut result is sent in its note's place (`notes`) where
   * nothing else was put there: never kept with the thread, since it is worked out the same again.
   */
  const cuts = new Map<string, string>();
  const sent = entries.map((entry): RoomEntry => {
    if (entry.kind !== "result") return entry;
    const plain = cutResult(entry.text, cut);
    if (plain === entry.text) return entry;
    const note = cutNoteFor?.(entry);
    const text = note ? cutResult(entry.text, cut, note) : plain;
    cuts.set(entry.callId, text);
    return { ...entry, text };
  });
  const plan = planCleared(sent, held, rule, extraChars);
  if (cuts.size === 0) return plan;
  const notes = new Map(plan.notes);
  for (const [callId, text] of cuts)
    if (!notes.has(callId) && !plan.leftOut.has(callId))
      notes.set(callId, text);
  return { ...plan, notes };
}

function planCleared(
  entries: readonly RoomEntry[],
  held: HeldRoom | undefined,
  rule: RoomRule,
  extraChars: number,
): RoomPlan {
  const before = new Map(
    (held?.cleared ?? []).map((each) => [each.callId, each.note]),
  );
  const leftOutBefore = new Set(held?.leftOut ?? []);
  const notes = new Map<string, string>();
  const leftOut = new Set<string>();
  const resultAt = new Map<string, number>();
  const steps: Step[] = [];
  entries.forEach((entry, at) => {
    if (entry.kind === "result") resultAt.set(entry.callId, at);
    else if (entry.callIds?.length)
      steps.push({ at, id: entry.callIds[0] ?? "", calls: entry.callIds });
  });
  const latest = steps.at(-1);
  // The boundary: the last place anything was cleared or left out. Nothing before it changes.
  let boundary = -1;
  let leftOutSteps = 0;
  for (const step of steps) {
    if (step === latest || !leftOutBefore.has(step.id)) continue;
    leftOutSteps += 1;
    boundary = Math.max(boundary, step.at);
    for (const call of step.calls) {
      leftOut.add(call);
      boundary = Math.max(boundary, resultAt.get(call) ?? -1);
    }
  }
  let chars =
    extraChars +
    (leftOutSteps > 0 ? sentChars(leftOutNote(leftOutSteps, rule.recall)) : 0);
  const results: number[] = [];
  entries.forEach((entry, at) => {
    if (entry.kind === "result") {
      if (leftOut.has(entry.callId)) return;
      results.push(at);
      const note = before.get(entry.callId);
      if (note !== undefined) {
        notes.set(entry.callId, note);
        boundary = Math.max(boundary, at);
      }
      chars += entryChars(entry, note);
      return;
    }
    if (
      entry.callIds?.length &&
      entry.callIds.every((call) => leftOut.has(call))
    )
      return;
    chars += entryChars(entry, undefined);
  });
  const last = held?.last;
  /*
   * Characters a token, for what changed since the provider's last count: the table's, or fewer
   * where the provider's own counts of this conversation, step to step, say its text packs denser
   * (`last.rate`, never under one). FOUND BY THE LIVE TAKEOVER CHECK ON CLAUDE HAIKU 5.5:
   * number-heavy results counted about 2.1 characters a token against the table's 3.0, so each
   * step was counted about 30% low and the room cleared a request late, past its ceiling.
   */
  /*
   * On a rule that compacts (`compact`), what changed counts at the conversation's own measured
   * rate, both ways, else the provider family's documented ratio (the rule's `charsPerToken`): no
   * floor that overcounts. FOUND BY THE LIVE CHECK (12 Dec 2026, helper 2's request 18): a count of
   * 294,000 plus 609,000 characters of part-reads, at the floor of 3 a token, came to 497,000, past
   * the 475,000 hard cap, and the room cleared to 285,000; the conversation's own rate was 4.2, the
   * request about 438,000, under the hard cap and the compaction point, and only the route's
   * compaction may act there.
   */
  const cpt =
    rule.kind === "compact"
      ? last?.rate !== undefined
        ? Math.max(1, last.rate)
        : rule.charsPerToken
      : last?.rate !== undefined
        ? Math.max(1, Math.min(rule.charsPerToken, last.rate))
        : rule.charsPerToken;
  const counted = last && last.tokens > 0 ? "usage" : "estimate";
  const tokens =
    last && last.tokens > 0
      ? last.tokens + (chars - last.chars) / cpt
      : chars / cpt;
  const unchanged: RoomPlan = {
    notes,
    added: [],
    leftOut,
    leftOutAdded: [],
    leftOutSteps,
    tokens,
    counted,
    chars,
  };
  /*
   * On a Claude Code route (`compact`) the model gateway compacts past `trigger`, the compaction
   * point, so the room never moves first: it makes room only where the provider still counted a
   * request past that point (no gateway compacted it), or where this one would pass the hard cap
   * near the model's own window. FOUND REPLAYING EA56 ON THE CLAUDE ROUTE: clearing on its own
   * estimate, the room cleared a step of 20,000 tokens from 363,000 before the gateway could
   * compact it at 367,000, a rewrite and a re-read Claude Code never makes.
   */
  if (
    rule.kind === "compact" && rule.hardCap !== undefined
      ? !((last?.tokens ?? 0) >= rule.trigger || tokens > rule.hardCap)
      : tokens <= rule.trigger
  )
    return unchanged;
  const latestCalls = new Set(latest?.calls ?? []);
  /*
   * THE LATEST TWO STEPS' RESULTS STAY WHOLE, BY COUNT, BESIDE THE NEWEST KEPT BY SIZE. FOUND
   * REPLAYING PX-57'S RECORDED SHAPE (candidate 3): kept by size alone, a clearing down to the low mark
   * took results the Bot had read a step before and still needed, and it read them back ten times
   * where it had read back once, each read-back a whole model step. As Anthropic's own clearing keeps
   * the newest tool uses by count (`keep`, three by default: platform.claude.com/docs/en/
   * build-with-claude/context-editing) and Claude Code keeps recent results whole.
   *
   * KEPT AS ANTHROPIC KEEPS ITS N: UNLESS IT MUST CLEAR THEM. The step before the latest is kept while
   * what one batch can't take (the instructions and tools, this turn's helper, Bot and person answers,
   * and the latest two steps' results) fits under the ceiling; else only the latest step is, so a
   * request never stays past the ceiling for it. Chosen over keeping it only while a band also fits:
   * on the five report tasks' replays (PX-51, PX-52, PX-53, PX-56, PX-57) and NX-11 and EA56, this is
   * the one that took no task past its model steps before the PX-51 fix (a read-back is a whole model
   * step). A harder try after the provider refused the turn (`keepsTurnAnswers` false) keeps only the
   * latest step.
   */
  const turnFrom = entries.findLastIndex(
    (entry) => entry.kind === "other" && entry.fromPerson === true,
  );
  const twoSteps = new Set(steps.slice(-2).flatMap((step) => step.calls));
  /*
   * What one batch could take: every older result (cleared, or left out with its step, notes and
   * all), and the calls of the older steps whose results all go. Not this turn's answers.
   */
  let clearable = 0;
  const holding = new Set<string>();
  for (const at of results) {
    const entry = entries[at];
    if (entry?.kind !== "result" || twoSteps.has(entry.callId)) continue;
    if (keptWhole(entry) && at > turnFrom) {
      holding.add(entry.callId);
      continue;
    }
    clearable += entryChars(entry, notes.get(entry.callId));
  }
  for (const step of steps.slice(0, -2))
    if (!step.calls.some((call) => holding.has(call)))
      clearable += entryChars(entries[step.at] as RoomEntry, undefined);
  const keepsTwo =
    rule.keepsTurnAnswers !== false && tokens - clearable / cpt <= rule.ceiling;
  const recentCalls = keepsTwo ? twoSteps : latestCalls;
  /*
   * Where the provider clears results itself, past the ceiling it evidently did not: the room clears
   * them on this request (`nativeCeiling`). Counted by the provider, its count already says what it
   * cleared. Counted by characters alone, what it will clear is worked out as it clears: every result
   * but the newest it keeps, the latest step's and those it never clears, each to a placeholder,
   * only where that comes to its `clear_at_least`, and down to the trigger.
   */
  const providerClears = () => {
    if (rule.clearResults || counted === "usage") return 0;
    const newest = new Set(
      results.slice(
        Math.max(0, results.length - Math.max(rule.keep, latestCalls.size)),
      ),
    );
    let free = 0;
    for (const at of results) {
      const entry = entries[at];
      if (newest.has(at) || entry?.kind !== "result") continue;
      if (NEVER_CLEARED.includes(entry.tool) || notes.has(entry.callId))
        continue;
      free += Math.max(
        0,
        entryChars(entry, undefined) - PROVIDER_PLACEHOLDER_CHARS,
      );
    }
    free /= cpt;
    return free < rule.nativeLeast
      ? 0
      : Math.min(free, Math.max(rule.nativeLeast, tokens - rule.trigger));
  };
  const clearResults =
    rule.clearResults || tokens - providerClears() > rule.ceiling;

  const kept = new Set<number>();
  if (!clearResults) {
    // The provider's own clearing counts what it keeps.
    for (const at of results.slice(Math.max(0, results.length - rule.keep)))
      kept.add(at);
  } else {
    // Newest first, by size, up to the budget; the first that doesn't fit ends it, so what stays
    // whole is one stretch and the held boundary still holds. Answers never cleared don't count.
    const budget = rule.keepTokens * rule.charsPerToken;
    let used = 0;
    for (const at of [...results].reverse()) {
      const entry = entries[at];
      if (entry?.kind !== "result" || keptWhole(entry)) continue;
      const size = entryChars(entry, undefined);
      if (used + size > budget && (kept.size > 0 || budget <= 0)) break;
      kept.add(at);
      used += size;
    }
  }
  for (const at of results) {
    const entry = entries[at];
    if (entry?.kind === "result" && recentCalls.has(entry.callId)) kept.add(at);
  }
  /*
   * First what reads again at no cost (a result kept whole behind a `res_` handle, or a read of one),
   * wherever it is, then the oldest after the boundary. FOUND ON CANDIDATE 1 (PX-57): a long result
   * read part by part pushed out what could not be read again, while the parts, each behind its
   * handle, stayed whole.
   */
  const readsAgain = (at: number) => {
    const entry = entries[at];
    return entry?.kind === "result" && RES_HANDLE.test(entry.text);
  };
  const open = (at: number) =>
    !rule.holdBoundary || at > boundary || readsAgain(at);
  const order = [
    ...results.filter((at) => readsAgain(at)),
    ...results.filter((at) => !readsAgain(at)),
  ];

  // 1. The oldest results after the boundary, as their notes.
  const added: Cleared[] = [];
  const newNotes = new Map<string, string>();
  // What the provider no longer reads, and what the room no longer counts: the same, but where the
  // provider clears results itself (it reads a placeholder where the room counts the whole result).
  let freedChars = 0;
  let freedOwnChars = 0;
  const over = () => tokens - freedChars / cpt > rule.low;
  for (const at of order) {
    if (!clearResults || !over()) break;
    if (!open(at) || kept.has(at)) continue;
    const entry = entries[at];
    if (entry?.kind !== "result" || notes.has(entry.callId)) continue;
    if (isRoomNote(entry.text) || keptWhole(entry)) continue;
    const note = previewNote(entry, rule.previewChars, rule.recall);
    const gain = entryChars(entry, undefined) - sentChars(note);
    if (gain <= 0) continue;
    added.push({ callId: entry.callId, note });
    newNotes.set(entry.callId, note);
    freedChars += gain;
    freedOwnChars += gain;
  }
  /*
   * Past the ceiling with less than a band freed, because what can't be cleared sits close under the
   * trigger: the newest results kept whole go too, oldest first, never the newest or the latest two
   * steps', so this one clearing frees a band and the steps after it only grow again. Short of it a
   * clearing would free a few thousand tokens a step and rewrite the history on every one.
   */
  const mustFit = clearResults && tokens > rule.ceiling;
  const newestResult = results.at(-1);
  for (const at of results) {
    if (!mustFit || !over() || freedChars / cpt >= rule.clearAtLeast) break;
    if (!kept.has(at) || at === newestResult) continue;
    const entry = entries[at];
    if (entry?.kind !== "result" || recentCalls.has(entry.callId)) continue;
    if (notes.has(entry.callId) || newNotes.has(entry.callId)) continue;
    if (isRoomNote(entry.text)) continue;
    const note = previewNote(entry, rule.previewChars, rule.recall);
    const gain = entryChars(entry, undefined) - sentChars(note);
    if (gain <= 0) continue;
    added.push({ callId: entry.callId, note });
    newNotes.set(entry.callId, note);
    kept.delete(at);
    freedChars += gain;
    freedOwnChars += gain;
  }

  /*
   * 2. Still over, and old steps' calls and notes alone fill the room, or clearing results alone
   * frees less than a band: the oldest steps left out whole, in the same batch, down to the low mark.
   *
   * FOUND ON CANDIDATE 3 (PX-51, 12 Dec 2026, a ChatGPT-plan Bot reading six Slack and Fireflies
   * results a step): what the room never clears, the instructions and tools (about 46,000 tokens),
   * the newest results it keeps whole (up to 20,000), the latest step's six results (15,000-20,000)
   * and old steps' calls and notes (kept until they pass 25,000), came to about the ceiling. So the
   * band never came free under it, and past it the room cleared whatever was left, 15,000-36,000
   * tokens, on every first or second step: 62-71% of what the provider read uncached, and the Bot read
   * cleared results back about 90 times a run. The leaders never clear a sliver: Anthropic's clearing
   * "isn't applied" where it can't free `clear_at_least`, OpenCode prunes only where it frees
   * 20,000 tokens (PRUNE_MINIMUM), and where pruning can't keep up, each compacts the whole history in
   * one go (Anthropic's server-side compaction, "the primary strategy for managing context in
   * long-running conversations"; Codex's auto-compact; OpenCode's compaction). Leaving old steps out
   * whole is this room's compaction, so a clearing short of a band takes them too, in the one batch.
   */
  const leftOutAdded: string[] = [];
  const newlyLeftOut = new Set<string>();
  const shortOfBand = clearResults && freedChars / cpt < rule.clearAtLeast;
  if (over()) {
    const old: { step: Step; gain: number; ownGain: number }[] = [];
    const failedOld: typeof old = [];
    for (const step of steps) {
      // Not held to the boundary: leaving out old steps rewrites from the oldest on, once in a long
      // stretch, as a compaction does, and the request after it reads it from cache again.
      if (step === latest || leftOutBefore.has(step.id)) continue;
      const answers = step.calls.map((call) => resultAt.get(call));
      const eligible = answers.every((at) => {
        if (at === undefined) return true;
        const entry = entries[at];
        if (entry?.kind !== "result" || kept.has(at)) return false;
        if (NEVER_CLEARED.includes(entry.tool) || keptWhole(entry))
          return false;
        // The provider cleared every result older than the newest it keeps.
        if (!clearResults) return true;
        // Every result of it cleared already, cleared now, or no longer than its note would be.
        return (
          notes.has(entry.callId) ||
          newNotes.has(entry.callId) ||
          entry.text.length <=
            previewNote(entry, rule.previewChars, rule.recall).length
        );
      });
      if (!eligible) continue;
      const own = entryChars(entries[step.at] as RoomEntry, undefined);
      let gain = own;
      let ownGain = own;
      for (const at of answers) {
        if (at === undefined) continue;
        const entry = entries[at] as Extract<RoomEntry, { kind: "result" }>;
        const counted = entryChars(
          entry,
          notes.get(entry.callId) ?? newNotes.get(entry.callId),
        );
        ownGain += counted;
        gain += clearResults
          ? counted
          : Math.min(counted, PROVIDER_PLACEHOLDER_CHARS);
      }
      const failed = answers.some((at) => {
        const entry = at === undefined ? undefined : entries[at];
        return entry?.kind === "result" && failureOf(entry) !== undefined;
      });
      (failed ? failedOld : old).push({ step, gain, ownGain });
    }
    // A step whose call failed goes last: what it came to is what keeps it from being used again.
    old.push(...failedOld);
    let total = old.reduce((sum, each) => sum + each.gain, 0) / cpt;
    // Once they pass their room, down to a share of it; or, where clearing results alone is short
    // of a band, down to the low mark: rarely, and in one go.
    const passed = total > rule.oldSteps;
    if (passed || shortOfBand)
      for (const { step, gain, ownGain } of old) {
        const forRoom = passed && total > rule.oldSteps * rule.lowShare;
        if (!forRoom && !(shortOfBand && over())) break;
        // The note that says steps were left out comes with the first.
        const note =
          leftOutSteps + leftOutAdded.length === 0
            ? sentChars(leftOutNote(1, rule.recall))
            : 0;
        leftOutAdded.push(step.id);
        for (const call of step.calls) newlyLeftOut.add(call);
        freedChars += gain - note;
        freedOwnChars += ownGain - note;
        total -= gain / cpt;
      }
  }
  /*
   * 3. Past the ceiling and still over with nothing else left: what costs a run to get again goes
   * last, oldest first, as a preview and its handle like any other: a helper's, another Bot's or the
   * person's answer (`KEPT_WHOLE`) from an earlier turn, after every other result, the newest kept
   * whole included, and after old steps are left out. Never one given in the turn now under way
   * (since the person's latest message), unless a provider already refused the turn as too long
   * (`keepsTurnAnswers` false, a harder try).
   *
   * FOUND BY THE RUN-SHAPE BUDGETS (PX-52 helper 1): never cleared at all, helpers' and other Bots'
   * answers grew a thread past its step ceiling (151,000 on the built-in Bot, 205,000 on a stock
   * agent, against 150,000). FOUND ON CANDIDATE 3 (EA56, 12 Dec 2026): cleared before the newest raw
   * results past the ceiling, two helpers' answers (8,000 and 4,000 tokens) went within four minutes
   * of being read, and the Bot wrote 27 drafts from memory, with speakers and timestamps no answer
   * held. The leaders keep such answers out of clearing: Anthropic's `exclude_tools` keeps a tool's
   * results out of its clearing whatever their age (platform.claude.com/docs/en/build-with-claude/
   * context-editing); Claude Code's compaction carries the files it read most recently back in whole.
   */
  const turnStart = entries.findLastIndex(
    (entry) => entry.kind === "other" && entry.fromPerson === true,
  );
  const refused = rule.keepsTurnAnswers === false;
  for (const at of results) {
    if (!clearResults || !(mustFit || refused) || !over()) break;
    /*
     * Past the ceiling, wherever it stands: kept whole through its own turn, an earlier turn's answer
     * may sit before the boundary later clearings moved past it, and this one batch takes it there.
     */
    if (!(open(at) || mustFit) || kept.has(at)) continue;
    if (!refused && at > turnStart) continue;
    const entry = entries[at];
    if (entry?.kind !== "result" || notes.has(entry.callId)) continue;
    if (newNotes.has(entry.callId) || !keptWhole(entry)) continue;
    const note = previewNote(entry, rule.previewChars, rule.recall);
    const gain = entryChars(entry, undefined) - sentChars(note);
    if (gain <= 0) continue;
    added.push({ callId: entry.callId, note });
    newNotes.set(entry.callId, note);
    freedChars += gain;
    freedOwnChars += gain;
  }
  if (
    (added.length === 0 && leftOutAdded.length === 0) ||
    (freedChars / cpt < rule.clearAtLeast && !mustFit)
  )
    return unchanged;
  for (const [callId, note] of newNotes) notes.set(callId, note);
  for (const call of newlyLeftOut) {
    leftOut.add(call);
    notes.delete(call);
  }
  const keptAdded = added.filter((each) => !newlyLeftOut.has(each.callId));
  return {
    notes,
    added: keptAdded,
    leftOut,
    leftOutAdded,
    leftOutSteps: leftOutSteps + leftOutAdded.length,
    tokens: tokens - freedChars / cpt,
    tokensBefore: tokens,
    counted,
    chars: chars - freedOwnChars,
    ...(keepsTwo && freedChars / cpt < rule.clearAtLeast
      ? { floorForced: true as const }
      : {}),
  };
}

/** How a conversation's history changed, as every room and the gateway say it. */
export const ROOM_CHANGES = [
  "clearing",
  "floor-clearing",
  "fallback-clearing",
  "compaction",
  "summary-fallback",
] as const;
export type RoomChangeKind = (typeof ROOM_CHANGES)[number];

/**
 * ONE LINE EVERY TIME A CONVERSATION'S HISTORY CHANGES, THE SAME SHAPE EVERYWHERE: the server's room
 * in front of every Bot, the built-in agent's room, and the model gateway's compaction each say it
 * where they change what the provider is sent. FOUND IN THE RE-READ DIAGNOSIS (candidate 4, 12 Dec
 * 2026): the one line there was (`context-room-floor-clearing`) fired only on a clearing short of a
 * band in the built-in room, the room the live runs went through logged no clearing at all, and the
 * clearings had to be inferred from the gateway's request sizes. Each change is printed (JSON, one
 * line) and handed to whatever listens ({@link onContextRoomChange}: the server's product
 * telemetry, which counts them per run).
 */
export type ContextRoomChange = {
  readonly type: "context-room-change";
  /** The conversation, where the caller knows it. */
  readonly thread?: string;
  /** The provider row the run's calls go out on, where the caller knows it. */
  readonly route?: string;
  /** The room rule the change was made by: its name and kind. */
  readonly rule: { readonly name: string; readonly kind: string };
  readonly change: RoomChangeKind;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly freed: number;
  readonly stepsLeftOut: number;
  readonly resultsCleared: number;
  /** Which room or handler said it: `server-room`, `built-in`, `gateway`. */
  readonly engine: string;
};

const roomChangeListeners = new Set<(change: ContextRoomChange) => void>();

/** Hear every change any room or handler in this process says; answers how to stop. */
export function onContextRoomChange(
  listener: (change: ContextRoomChange) => void,
): () => void {
  roomChangeListeners.add(listener);
  return () => {
    roomChangeListeners.delete(listener);
  };
}

/** Say one change: printed as one JSON line, and handed to every listener. Never throws. */
export function reportContextRoomChange(change: ContextRoomChange): void {
  console.info(JSON.stringify(change));
  for (const listener of roomChangeListeners)
    try {
      listener(change);
    } catch {
      // A listener's failure is its own: the change was said.
    }
}

/** The rule's name and kind as a change names them. */
export function ruleNameOf(rule: RoomRule): { name: string; kind: string } {
  const kind = rule.kind ?? "clear";
  return { name: rule.name ?? (kind === "clear" ? "clear" : kind), kind };
}

/**
 * The change a room's plan made, or undefined where it made none (nothing newly cleared or left
 * out): `fallback-clearing` on a rule that compacts (the room's last resort where nothing
 * compacted), `floor-clearing` for a clearing short of a band, `clearing` else.
 */
export function roomChangeOf(
  rule: RoomRule,
  plan: RoomPlan,
  where: {
    readonly engine: string;
    readonly thread?: string;
    readonly route?: string;
  },
): ContextRoomChange | undefined {
  if (plan.added.length === 0 && plan.leftOutAdded.length === 0)
    return undefined;
  const before = Math.round(plan.tokensBefore ?? plan.tokens);
  const after = Math.round(plan.tokens);
  return {
    type: "context-room-change",
    ...(where.thread ? { thread: where.thread } : {}),
    ...((where.route ?? rule.route)
      ? { route: where.route ?? rule.route }
      : {}),
    rule: ruleNameOf(rule),
    change:
      rule.kind === "compact" || rule.kind === "cut_once"
        ? "fallback-clearing"
        : plan.floorForced
          ? "floor-clearing"
          : "clearing",
    tokensBefore: before,
    tokensAfter: after,
    freed: Math.max(0, before - after),
    stepsLeftOut: plan.leftOutAdded.length,
    resultsCleared: plan.added.length,
    engine: where.engine,
  };
}

/** The room a thread keeps after this request: what it cleared and left out added, in order. */
export function heldAfter(
  held: HeldRoom | undefined,
  plan: RoomPlan,
): HeldRoom {
  const base = held ?? EMPTY_ROOM;
  if (plan.added.length === 0 && plan.leftOutAdded.length === 0) return base;
  return {
    ...base,
    cleared: [...base.cleared, ...plan.added],
    ...(plan.leftOutAdded.length > 0 || base.leftOut
      ? { leftOut: [...(base.leftOut ?? []), ...plan.leftOutAdded] }
      : {}),
  };
}

/**
 * The room after the provider counted the request: `tokens` is the input it said the request came
 * to, cached included, and `chars` what the room counted in it ({@link RoomPlan.chars}). A count of
 * nothing (a provider that reports no usage) changes nothing.
 */
/** The fewest characters added between two counts that measure the text's density. */
const MEASURED_CHARS = 2_000;

export function withCount(
  held: HeldRoom | undefined,
  chars: number,
  tokens: number | undefined,
): HeldRoom {
  const base = held ?? EMPTY_ROOM;
  if (!tokens || tokens <= 0 || !Number.isFinite(tokens)) return base;
  const before = base.last;
  // Measured only where the conversation grew enough between two counts to say anything.
  const grew =
    before && chars - before.chars >= MEASURED_CHARS && tokens > before.tokens
      ? (chars - before.chars) / (tokens - before.tokens)
      : undefined;
  const rate = grew ?? before?.rate;
  return {
    ...base,
    last: {
      chars: Math.round(chars),
      tokens: Math.round(tokens),
      ...(rate !== undefined && Number.isFinite(rate) && rate > 0
        ? { rate: Math.round(rate * 1000) / 1000 }
        : {}),
    },
  };
}

/**
 * Where a step starts after a refusal: the stage and trigger its turn last needed, if the turn is the
 * same (`turn`, the person's latest message), never above `trigger`; else stage 0 at `trigger`.
 */
export function levelOf(
  held: HeldRoom | undefined,
  turn: string | undefined,
  trigger: number,
): { stage: number; trigger: number; accepted: number } {
  const level = held?.level;
  if (!turn || !level || level.turn !== turn)
    return { stage: 0, trigger, accepted: 0 };
  return {
    stage: level.stage,
    trigger: Math.min(level.trigger, trigger),
    accepted: level.accepted,
  };
}

/** The room with the turn's level kept, or let go of where it is stage 0 with nothing taken. */
export function withLevel(
  held: HeldRoom | undefined,
  turn: string | undefined,
  level: { stage: number; trigger: number; accepted: number },
): HeldRoom {
  const { level: _gone, ...base } = held ?? EMPTY_ROOM;
  if (!turn || (level.stage <= 0 && level.accepted <= 0)) return base;
  return {
    ...base,
    level: {
      turn,
      stage: Math.floor(level.stage),
      trigger: Math.floor(level.trigger),
      accepted: Math.floor(level.accepted),
    },
  };
}

/** The id of the person's latest message in `entries`, the turn a level belongs to. */
export function turnOf(entries: readonly RoomEntry[]): string | undefined {
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry?.kind === "other" && entry.fromPerson) return entry.id;
  }
  return undefined;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * A room read from outside (a database row, `forwardedProps`, a Bot's event), or undefined where it is
 * not one. Never throws: a room that can't be read is a thread that starts with nothing cleared.
 */
export function readHeldRoom(value: unknown): HeldRoom | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || !Array.isArray(raw.cleared)) return undefined;
  const cleared: Cleared[] = [];
  for (const each of raw.cleared) {
    const item = each as Record<string, unknown> | null;
    if (
      !item ||
      typeof item.callId !== "string" ||
      typeof item.note !== "string" ||
      !item.callId
    )
      return undefined;
    cleared.push({ callId: item.callId, note: item.note });
  }
  const room: { -readonly [K in keyof HeldRoom]: HeldRoom[K] } = {
    v: 1,
    cleared,
  };
  if (Array.isArray(raw.leftOut)) {
    if (!raw.leftOut.every((id) => typeof id === "string" && id))
      return undefined;
    room.leftOut = raw.leftOut as string[];
  }
  const last = raw.last as Record<string, unknown> | undefined;
  if (last && isCount(last.chars) && isCount(last.tokens))
    room.last = {
      chars: last.chars,
      tokens: last.tokens,
      ...(typeof last.rate === "number" &&
      Number.isFinite(last.rate) &&
      last.rate > 0
        ? { rate: last.rate }
        : {}),
    };
  const level = raw.level as Record<string, unknown> | undefined;
  if (
    level &&
    typeof level.turn === "string" &&
    isCount(level.stage) &&
    isCount(level.trigger) &&
    isCount(level.accepted)
  )
    room.level = {
      turn: level.turn,
      stage: level.stage,
      trigger: level.trigger,
      accepted: level.accepted,
    };
  return room;
}

/** What the provider does itself on a route, so the room steps aside there. */
export type NativeRoom = "clearing" | "compaction";

/**
 * What the server forwards a run: the room its thread holds after this request (what was cleared and
 * left out is already applied to the messages), and, where the room stepped aside, what the Bot must
 * ask of the provider instead.
 */
export type ForwardedRoom = {
  readonly held: HeldRoom;
  readonly native?: NativeRoom;
};

/** What a Bot hands back in a {@link CONTEXT_ROOM_EVENT}. */
export type RoomReport = {
  /** The level a refusal took the turn to, for every later step of the turn. */
  readonly level?: {
    readonly stage: number;
    readonly trigger: number;
    readonly accepted: number;
  };
  /** The input tokens the run's first model call came to, cached included, as the provider said. */
  readonly firstCallTokens?: number;
};

/**
 * What the server forwards a run of `held`: what it was counted at and the turn's level. What was
 * cleared and left out is already in the messages it sends, so it is not sent twice.
 */
export function forwardedRoom(
  held: HeldRoom,
  native?: NativeRoom,
): ForwardedRoom {
  const slim: { -readonly [K in keyof HeldRoom]: HeldRoom[K] } = {
    v: 1,
    cleared: [],
  };
  if (held.last) slim.last = held.last;
  if (held.level) slim.level = held.level;
  return native ? { held: slim, native } : { held: slim };
}

/** The room a run was forwarded, or undefined (a run from a server that forwards none). */
export function readForwardedRoom(
  forwardedProps: unknown,
): ForwardedRoom | undefined {
  const value = (forwardedProps as Record<string, unknown> | undefined)?.[
    CONTEXT_ROOM_PROP
  ] as Record<string, unknown> | undefined;
  const held = readHeldRoom(value?.held);
  if (!held) return undefined;
  const native = value?.native;
  return native === "clearing" || native === "compaction"
    ? { held, native }
    : { held };
}

/** A Bot's report, or undefined where it is not one. */
export function readRoomReport(value: unknown): RoomReport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const report: { -readonly [K in keyof RoomReport]: RoomReport[K] } = {};
  const level = raw.level as Record<string, unknown> | undefined;
  if (
    level &&
    isCount(level.stage) &&
    isCount(level.trigger) &&
    isCount(level.accepted)
  )
    report.level = {
      stage: level.stage,
      trigger: level.trigger,
      accepted: level.accepted,
    };
  if (isCount(raw.firstCallTokens) && raw.firstCallTokens > 0)
    report.firstCallTokens = raw.firstCallTokens;
  return report.level || report.firstCallTokens ? report : undefined;
}

/**
 * Whether the room steps aside on `route`: where the table gives the provider's own clearing, and the
 * request carries it ({@link anthropicClearing}); or its own compaction, where the caller turned it
 * on. Undefined: the room makes room here.
 */
export function stepsAside(
  route: Pick<RoutePolicy, "context"> | undefined,
  options: { clearingSent: boolean; compactionOn: boolean },
): NativeRoom | undefined {
  if (!route) return undefined;
  if (route.context.native_compaction && options.compactionOn)
    return "compaction";
  if (
    route.context.native_clearing &&
    options.clearingSent &&
    // A compact route (Claude Code's) never sends the provider's clearing ({@link anthropicClearing}).
    roomRuleOf(route).kind !== "compact"
  )
    return "clearing";
  return undefined;
}

/**
 * The least one of Anthropic's own clearings must free: from the trigger down to the room's low mark
 * (`low_share`), and never under the table's `clear_at_least_tokens`, the same batch the room clears
 * in. Anthropic clears as soon as a request passes the trigger, oldest first, worked out again on
 * every request, so with a small `clear_at_least` the next step is soon past the trigger again and
 * clears again, each a new prefix. FOUND LIVE on Claude Haiku 5.5 through OpenBot's gateway (14
 * pages of ~9,000 tokens, 12 Dec 2026): with 20,000 the request dropped 73,000 to 60,000 every other
 * step, and each of those steps read 13% from cache. Freeing down to the low mark, the steps after a clearing grow back to the
 * trigger on the same cleared prefix, as Anthropic's own `clear_at_least` is meant for, "to determine
 * whether context clearing is worth breaking your prompt cache" (platform.claude.com/docs/en/
 * build-with-claude/context-editing, read 12 Dec 2026).
 */
export function nativeClearAtLeast(
  trigger: number,
  table: ContextRoom = CONTEXT_ROOM,
): number {
  return Math.max(
    table.clear_at_least_tokens,
    Math.floor(trigger * (1 - table.low_share)),
  );
}

/**
 * Anthropic's own clearing (`clear_tool_uses_20250919`) with the room's numbers, for a route whose
 * table row offers it, or undefined where it does not. `latestStepResults` is how many results the
 * latest step made: they are never cleared, whatever `keep_recent_results` says, as the room keeps
 * them.
 */
export function anthropicClearing(
  route: Pick<RoutePolicy, "context"> | undefined,
  trigger: number,
  latestStepResults = 0,
  table: ContextRoom = CONTEXT_ROOM,
):
  | {
      beta: string;
      contextManagement: {
        edits: Array<{
          type: string;
          trigger: { type: "input_tokens"; value: number };
          keep: { type: "tool_uses"; value: number };
          clear_at_least?: { type: "input_tokens"; value: number };
          exclude_tools: string[];
        }>;
      };
    }
  | undefined {
  const native = route?.context.native_clearing;
  if (native?.kind !== "anthropic_context_editing") return undefined;
  /*
   * Never on a route whose rule is Claude Code's (`compact`): Claude Code sends no clear_tool_uses
   * edit (its recorded requests carry only clear_thinking_20251015, 12 Dec 2026), so the history
   * only grows until the gateway compacts it. The row still says what the provider offers.
   */
  if (roomRuleOf(route).kind === "compact") return undefined;
  return {
    beta: native.beta,
    contextManagement: {
      edits: [
        {
          type: native.edit,
          trigger: { type: "input_tokens", value: Math.floor(trigger) },
          keep: {
            type: "tool_uses",
            value: Math.max(table.keep_recent_results, latestStepResults),
          },
          ...(native.clear_at_least
            ? {
                clear_at_least: {
                  type: "input_tokens" as const,
                  value: nativeClearAtLeast(trigger, table),
                },
              }
            : {}),
          exclude_tools: [...NEVER_CLEARED],
        },
      ],
    },
  };
}
