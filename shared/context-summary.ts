/**
 * SUMMARIZING THE OLDEST EXCHANGES WHEN CLEARING OLD TOOL RESULTS IS NOT ENOUGH.
 *
 * Every engine keeps a long run inside its model's window by clearing old tool results first
 * (Anthropic's context editing rule, the lightest touch). When a provider still refuses the request
 * as too long, what is left to make smaller is what was said before. The engines used to cut each
 * earlier message to its first 2,000 characters; what was cut was simply gone from what the model
 * saw.
 *
 * The leaders summarize instead (sources retrieved 9 Dec 2026):
 * - Claude Code: "When automatic compaction runs on this error, it normally summarizes your oldest
 *   exchanges and keeps the newest", and as a last resort "keeps your newest prompt word for word
 *   and summarizes everything before it" (code.claude.com, Error reference, "Prompt is too long").
 * - Claude.ai: "Claude automatically manages long conversations by summarizing earlier messages when
 *   context limits are approached", and the full history stays (support.claude.com, "Understand
 *   Claude error messages").
 * - Cursor summarizes older messages when the chat outgrows the window (docs.cursor.com, Message
 *   summarization).
 * - ChatGPT alone stops the conversation instead (help.openai.com, "What is the context window").
 *
 * So: everything before the person's latest message is summarized by the run's own model, and the
 * latest message, the turn's own steps and every call still waiting on its result stay as they
 * are. The summary stands in that place only in what the model is SENT. The conversation OpenBot
 * keeps is whole, but a result the summary covers is not put back whole: as after Claude Code's
 * compaction, the model works from the summary and searches a result only for one detail.
 *
 * ONCE PER CONVERSATION, NOT EVERY STEP. A step of a long turn sends the same earlier part again,
 * so the summary is kept by what it summarizes ({@link summaryCache}): the next step is sent the same
 * words, word for word, and the provider's prompt cache keeps working. A summary that cannot be made
 * (the model refuses it too) leaves the engine to cut as before.
 *
 * One rule for every engine that summarizes: the built-in agent and the LangGraph engine. The text
 * here is written for the model, not shown to the person: Claude Code keeps its summary in the
 * transcript and shows none of it.
 */

import { SUMMARY_PIECE_CHARS_PER_TOKEN } from "./model-call-policy";

/** One earlier message, as the summarizer reads it. */
export type Said = {
  role: "user" | "assistant" | "tool";
  text: string;
  /** For a call: the tool's name. For a result: the tool that returned it. */
  tool?: string;
};

/** What the summarizer is told. Written for the model. */
export const SUMMARY_INSTRUCTIONS = [
  "You are summarizing the earlier part of a conversation between a person and an AI assistant, so the assistant can carry on within its model's context window without the original messages.",
  "Keep: what the person asked for, and every instruction, preference and correction they gave; decisions made; the facts, names, numbers, IDs, links and file names the work depends on; what the assistant did and found, including which tools it used and what they returned that still matters; and anything left unfinished or promised.",
  "Leave out greetings and anything later superseded. Write plain prose and short lists, in the language of the conversation. Add nothing that is not in the conversation.",
].join("\n\n");

/** How the summary starts in what the model is sent. */
export const SUMMARY_NOTE_START =
  "[The earlier part of this conversation was summarized to make room in the model's context window. Work from this summary: an earlier tool result it covers is not put back whole. For one detail from one, call recall_earlier_results with a search for that detail.]";

/**
 * WHAT FOLLOWS EVERY SUMMARY: CARRY ON, NO QUESTION, NO ACKNOWLEDGEMENT, NO RECAP.
 *
 * Claude Code ends its summary by telling the model to continue from where it left off without
 * asking any further questions, to resume directly without acknowledging the summary or recapping
 * what was happening, and to pick up the last task as if the break never happened (its compacted
 * transcripts, Claude Code 2.1.x, read 14 Dec 2026); the first answer after its compactions calls a
 * tool every time it carries on. Codex's local summary says the same in other words: "build on the
 * work that has already been done and avoid duplicating work" (openai/codex,
 * codex-rs/prompts/templates/compact/summary_prefix.md, read 14 Dec 2026). Gemini CLI follows its
 * snapshot with an acknowledgement in the model's place instead ("Got it. Thanks for the additional
 * context!", google-gemini/gemini-cli packages/core/src/context/chatCompressionService.ts, read
 * 14 Dec 2026); Claude Code, the standard here, asks for none. Before this, OpenBot's engines sent
 * their summary with nothing after it, and the model gateway asked only for no questions. Every
 * summary OpenBot sends ends with this line: the gateway's, and each engine's own.
 */
export const SUMMARY_CARRY_ON =
  "Carry on with the task from exactly where it stopped. Do not ask the person anything about it, do not acknowledge this summary and do not recap it: go straight to your next step, as if the conversation had never been cut.";

/** The summary, as the model is sent it in place of what it summarizes. */
export function summaryNote(summary: string): string {
  return `${SUMMARY_NOTE_START}\n\n${summary.trim()}\n\n${SUMMARY_CARRY_ON}`;
}

/** Whether a message's text is a summary this module wrote. */
export function isSummaryNote(text: unknown): boolean {
  return typeof text === "string" && text.startsWith(SUMMARY_NOTE_START);
}

/** How much of one earlier message the summarizer reads: enough to keep what matters. */
const ENTRY_CHARS = { user: 6_000, assistant: 4_000, call: 600, result: 1_500 };

function cut(text: string, most: number): string {
  return text.length <= most ? text : `${text.slice(0, most)} [...]`;
}

/** The earlier messages as one transcript for the summarizer. */
export function transcriptOf(said: readonly Said[]): string {
  return said
    .map((entry) => {
      const text = entry.text.trim();
      if (entry.role === "user")
        return `Person: ${cut(text, ENTRY_CHARS.user)}`;
      if (entry.role === "tool")
        return `Result of ${entry.tool ?? "a tool"}: ${cut(text, ENTRY_CHARS.result)}`;
      if (entry.tool)
        return `Assistant called ${entry.tool}: ${cut(text, ENTRY_CHARS.call)}`;
      return `Assistant: ${cut(text, ENTRY_CHARS.assistant)}`;
    })
    .filter((line) => !/:\s*$/.test(line))
    .join("\n\n");
}

/**
 * Characters per token for cutting the summarizer's pieces: each piece is a request of its own, never
 * measured against a room's trigger, read from the table (`SUMMARY_PIECE_CHARS_PER_TOKEN`), never a
 * rate of its own.
 */
const CHARS_PER_TOKEN = SUMMARY_PIECE_CHARS_PER_TOKEN;

/** The longest summary asked for, in tokens. */
export const SUMMARY_TOKENS = 2_000;

/** The text cut into pieces of at most `most` characters, at a paragraph break where there is one. */
export function piecesOf(text: string, most: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const at = rest.lastIndexOf("\n\n", most);
    const end = at > most / 2 ? at : most;
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end).replace(/^\n+/, "");
  }
  if (rest.trim()) pieces.push(rest);
  return pieces;
}

/**
 * Asks the run's model: the instructions, then the text, and gives back its words. `signal` ends the
 * call: the attempt's bound ({@link SUMMARY_ATTEMPT_MS}) or the run stopped. One try: a summary is
 * never asked again inside its attempt (no retry layer of its own), as the gateway's never is.
 */
export type Ask = (
  instructions: string,
  text: string,
  signal: AbortSignal,
) => Promise<string>;

/**
 * A summary of `transcript`, made in pieces that each fit `roomTokens` of the model's window, and
 * the pieces' summaries summarized again until one fits. Throws when the model gives nothing.
 */
export async function summarize(
  transcript: string,
  ask: Ask,
  roomTokens: number,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
  const most = Math.max(
    4_000,
    Math.floor((roomTokens - SUMMARY_TOKENS) * CHARS_PER_TOKEN * 0.8),
  );
  let text = transcript;
  for (let round = 0; round < 4; round += 1) {
    const pieces = piecesOf(text, most);
    const summaries: string[] = [];
    for (const piece of pieces) {
      signal.throwIfAborted();
      const summary = (await ask(SUMMARY_INSTRUCTIONS, piece, signal)).trim();
      if (!summary) throw new Error("The model gave no summary.");
      summaries.push(summary);
    }
    if (summaries.length === 1) return summaries[0] as string;
    text = summaries.join("\n\n");
    if (text.length <= most) return text;
  }
  return cut(text, most);
}

/** A short hash of a string (cyrb53), to keep a summary by what it summarizes. */
export function textHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const MOST_SUMMARIES = 200;
/** Summaries already made in this process, by what they summarize. */
const summaryCache = new Map<string, Promise<string>>();

/**
 * How long a summary that could not be made stays refused before a step asks for it again: every
 * step of a long turn sends the same earlier part, and asking a model that refused it on every step
 * would add a failing request to each.
 */
export const FAILED_SUMMARY_MS = 10 * 60 * 1000;

/**
 * ONE BOUND AND ONE BREAKER FOR EVERY SUMMARY, on every path that makes one: the model gateway's
 * (both routes) and each engine's own (the built-in Bot's, the LangGraph engine's).
 *
 * Claude Code's compaction holds the turn only within its request watchdogs: no response headers
 * within 180 seconds on the direct API ends the attempt (code.claude.com/docs/en/network-config,
 * "Streaming idle watchdogs", read 15 Dec 2026). And after three failed compactions in a row it
 * stops trying, "to avoid wasting API calls on a loop that isn't making progress"
 * (code.claude.com/docs/en/troubleshooting, read 14 Dec 2026). So here:
 * - A SUMMARY ATTEMPT IS BOUNDED, every piece and every call of it together, by
 *   {@link SUMMARY_ATTEMPT_MS}, and asked once: a summarizer that errors, refuses, is overloaded or
 *   never answers ends the attempt there, and the step goes on as it stands (the engine cuts, the
 *   gateway sends the request under its window guard). FOUND 15 Dec 2026: the built-in Bot's summary
 *   went through its model's retries, ten tries from 500 ms to 32 s apart, "Retrying" shown to the
 *   person, a silent one waited out twice at five minutes each, all while the step waited.
 * - {@link MOST_FAILED_SUMMARIES} FAILED IN A ROW AND THE CONVERSATION ASKS FOR NO MORE: Claude
 *   Code's three. A summary made starts the count again.
 */
export const SUMMARY_ATTEMPT_MS = 180_000;

/** Failed summaries in a row after which a conversation asks for no more (Claude Code's 3). */
export const MOST_FAILED_SUMMARIES = 3;

let attemptMs = SUMMARY_ATTEMPT_MS;

/** For tests: a shorter bound on a summary attempt. Gives back what puts it back. */
export function useSummaryTiming(next: { attemptMs: number }): () => void {
  const before = attemptMs;
  attemptMs = next.attemptMs;
  return () => {
    attemptMs = before;
  };
}

/** The bound on one summary attempt now, in milliseconds (for the gateway, which bounds its own). */
export function summaryAttemptMs(): number {
  return attemptMs;
}

/** Failed summaries in a row, by conversation. */
const failuresInARow = new Map<string, number>();

/** Thrown where a conversation has stopped asking for summaries. */
export class SummariesStoppedError extends Error {
  override name = "SummariesStoppedError";
  constructor() {
    super(
      `${MOST_FAILED_SUMMARIES} summaries failed in a row in this conversation: no more are asked.`,
    );
  }
}

export type SummaryOptions = {
  /**
   * The conversation, for the breaker: the thread where the engine knows it. Absent: the start of
   * what is summarized, the same for every turn of a conversation.
   */
  readonly conversation?: string;
  /** The run's own end: a summary stopped with the run is not a failed one. */
  readonly signal?: AbortSignal;
  /** Told once, when the conversation stops asking (for the engine's log line). */
  readonly onStopped?: () => void;
};

/**
 * The summary of `transcript`, made once and then the same words for every step that sends the same
 * earlier part, within one bounded attempt. A summary that failed fails the same way for
 * {@link FAILED_SUMMARY_MS} (no step of the turn holds on it again), and the engine cuts instead;
 * then a step may ask again, until {@link MOST_FAILED_SUMMARIES} failed in a row.
 */
export function cachedSummary(
  transcript: string,
  ask: Ask,
  roomTokens: number,
  options: SummaryOptions = {},
): Promise<string> {
  const key = textHash(transcript);
  const kept = summaryCache.get(key);
  if (kept) return kept;
  const conversation =
    options.conversation ?? `start:${textHash(transcript.slice(0, 2_000))}`;
  if ((failuresInARow.get(conversation) ?? 0) >= MOST_FAILED_SUMMARIES)
    return Promise.reject(new SummariesStoppedError());
  const bound = AbortSignal.timeout(attemptMs);
  const signal = options.signal
    ? AbortSignal.any([bound, options.signal])
    : bound;
  const made = summarize(transcript, ask, roomTokens, signal);
  summaryCache.set(key, made);
  made.then(
    () => failuresInARow.delete(conversation),
    () => {
      // Stopped with its run: not the summarizer's failure.
      if (!options.signal?.aborted) {
        const inARow = (failuresInARow.get(conversation) ?? 0) + 1;
        failuresInARow.delete(conversation);
        failuresInARow.set(conversation, inARow);
        while (failuresInARow.size > MOST_SUMMARIES) {
          const oldest = failuresInARow.keys().next().value;
          if (oldest === undefined) break;
          failuresInARow.delete(oldest);
        }
        if (inARow === MOST_FAILED_SUMMARIES) options.onStopped?.();
      } else if (summaryCache.get(key) === made) {
        summaryCache.delete(key);
        return;
      }
      const timer = setTimeout(() => {
        if (summaryCache.get(key) === made) summaryCache.delete(key);
      }, FAILED_SUMMARY_MS);
      (timer as { unref?: () => void }).unref?.();
    },
  );
  while (summaryCache.size > MOST_SUMMARIES) {
    const oldest = summaryCache.keys().next().value;
    if (oldest === undefined) break;
    summaryCache.delete(oldest);
  }
  return made;
}

/** For tests: forget every summary made. */
export function forgetSummaries(): void {
  summaryCache.clear();
  failuresInARow.clear();
}
