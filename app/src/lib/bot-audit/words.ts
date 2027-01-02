import { botAuditSentence } from "@openbot/shared/audit-words";
import { formatDate, formatTime } from "@openbot/shared/time-text";
import type {
  BotAuditEntry,
  BotRunTrace,
  BotRunTraceConversationRun,
  BotRunTraceStep,
  BotRunTraceTokens,
} from "@/lib/api/generated/model";
import { subjectWords } from "@/lib/bot-admin/viewer-words";
import { count, usd } from "@/lib/bot-usage/words";

/**
 * Bot Admin's audit log and traces in words, as the prototype says them: "Omar Haddad started a
 * conversation", a trace's "7.6 s · 6,658 tokens · $0.04 · 2 tool calls", each step's kind and what
 * it did. Never a word anybody wrote: the server sends none, and a step's input and output say
 * "hidden" where there was content.
 */

/** An entry's sentence after its actor's name ("started a conversation"). */
export function entryWords(entry: BotAuditEntry): string {
  return botAuditSentence(entry);
}

/** Who an entry is about, said to whoever reads the log: "You" when it was them (viewer-words.ts). */
export function actorWords(
  entry: Pick<BotAuditEntry, "actor">,
  viewerId: string | null | undefined,
): string {
  return entry.actor.type === "person"
    ? subjectWords(entry.actor, viewerId)
    : entry.actor.name;
}

/** A duration as the prototype writes it: "640 ms", "2.1 s", "1 min 4 s". */
export function durationWords(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0)
    return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${Number((ms / 1000).toFixed(1))} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

const plural = (value: number, one: string, many: string) =>
  `${count(value)} ${value === 1 ? one : many}`;

/** The chips under a trace's title: its time, tokens, cost and what it did. */
export function traceChips(
  trace: Pick<BotRunTrace, "durationMs" | "totals">,
): string[] {
  const { totals } = trace;
  return [
    durationWords(trace.durationMs),
    plural(totals.tokens, "token", "tokens"),
    totals.estimatedUsd === null ? "" : usd(totals.estimatedUsd),
    totals.modelCalls
      ? plural(totals.modelCalls, "model call", "model calls")
      : "",
    totals.toolCalls ? plural(totals.toolCalls, "tool call", "tool calls") : "",
    totals.skills ? plural(totals.skills, "skill", "skills") : "",
    totals.codeRuns ? plural(totals.codeRuns, "code run", "code runs") : "",
  ].filter(Boolean);
}

/** Who or what started a run, for its title: "You" when it was the viewer. */
export function traceStarter(
  trace: Pick<BotRunTrace, "person" | "routine">,
  viewerId?: string | null,
): string {
  if (trace.person) return subjectWords(trace.person, viewerId);
  return trace.routine?.name ?? "Someone";
}

/** The line under a trace's title: who, the Bot, when, and whose conversation. */
export function traceMeta(
  trace: Pick<
    BotRunTrace,
    "person" | "routine" | "botName" | "startedAt" | "startedBy" | "shared"
  >,
  now = new Date(),
  viewerId?: string | null,
): string {
  return [
    traceStarter(trace, viewerId),
    trace.botName,
    whenWords(trace.startedAt, now),
    trace.startedBy === "routine"
      ? "Routine"
      : trace.shared
        ? "Shared conversation"
        : "Private conversation",
  ].join(" · ");
}

/** "Today 12:41 PM", "Yesterday 9:02 AM", "Dec 14, 4:10 PM". */
export function whenWords(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = formatTime(at, { hour: "numeric", minute: "2-digit" }, "en-US");
  const day = (date: Date) => date.toDateString();
  if (day(at) === day(now)) return `Today ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day(at) === day(yesterday)) return `Yesterday ${time}`;
  return `${formatDate(
    at,
    {
      month: "short",
      day: "numeric",
      ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    },
    "en-US",
  )}, ${time}`;
}

/** A step's kind in words, as the prototype labels it. */
export function stepKindWords(kind: string): string {
  switch (kind) {
    case "message":
      return "Message";
    case "routine":
      return "Routine";
    case "model":
      return "Model call";
    case "tool":
      return "Tool call";
    case "skill":
      return "Skill";
    case "code":
      return "Code";
    case "reply":
      return "Reply";
    default:
      return "Step";
  }
}

/** What a step did, in a line under its title. Never what anybody wrote. */
export function stepWords(step: BotRunTraceStep): string {
  const tokens = step.tokens;
  if (step.kind === "model" && tokens) {
    const input =
      (tokens.input ?? 0) + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0);
    const parts = [
      `${count(input)} in · ${count(tokens.output ?? 0)} out tokens`,
    ];
    if (step.firstTokenMs !== null && step.firstTokenMs !== undefined)
      parts.push(`first token after ${durationWords(step.firstTokenMs)}`);
    return `${parts.join(", ")}.`;
  }
  if (step.kind === "message") return "Sent a message.";
  if (step.kind === "routine") return "Started the run on its schedule.";
  if (step.kind === "skill") return "Loaded its instructions.";
  if (step.kind === "code") return "Ran code.";
  if (step.kind === "tool")
    return step.status === "failed" ? "The call failed." : "Called the tool.";
  if (step.kind === "reply")
    return step.status === "failed" ? "The run failed." : "Answered.";
  return "";
}

/**
 * Why a model call's prompt cache held or started over, from where its prompt first changed against
 * the conversation's previous call. Empty for the first call, and where it couldn't be told.
 */
export function prefixChangeWords(change: string | null | undefined): string {
  switch (change) {
    case null:
    case undefined:
      return "";
    case "none":
      return "Prompt kept, only added to";
    case "model":
      return "Model changed";
    case "tools":
      return "Tools changed";
    case "system":
      return "System prompt changed";
    case "params":
      return "Call settings changed";
    case "messages":
      return "Earlier messages changed, as when compacted";
    default:
      return "Prompt changed";
  }
}

/** A model call's whole input: what was read from the cache, written to it, and neither. */
function wholeInput(tokens: BotRunTraceTokens): number {
  return (
    (tokens.input ?? 0) + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0)
  );
}

/**
 * The share of a model call's input read from the prompt cache, 0 to 1, or null where the call
 * reported no input.
 */
export function cacheReadShare(tokens: BotRunTraceTokens): number | null {
  const whole = wholeInput(tokens);
  return whole > 0 ? (tokens.cacheRead ?? 0) / whole : null;
}

/** "72% read from cache", or empty where it can't be told. */
export function cacheShareWords(tokens: BotRunTraceTokens): string {
  const share = cacheReadShare(tokens);
  return share === null ? "" : `${Math.round(share * 100)}% read from cache`;
}

/** What a figure the provider left out says, to a screen reader and on hover; the card draws a dash. */
export const NOT_REPORTED = "Not reported";

/** A model call's four counts, as its cache card lists them. A count not reported is null. */
export function cacheFigures(
  tokens: BotRunTraceTokens,
): { label: string; value: string | null }[] {
  const figure = (value: number | null) =>
    value === null ? null : count(value);
  return [
    { label: "Cache read", value: figure(tokens.cacheRead) },
    { label: "Cache write", value: figure(tokens.cacheWrite) },
    { label: "Input", value: figure(tokens.input) },
    { label: "Output", value: figure(tokens.output) },
  ];
}

/** "Run 2 of 5" over a trace that is one of its conversation's runs. */
export function conversationRunWords(
  run: Pick<BotRunTraceConversationRun, "number" | "of">,
): string {
  return `Run ${count(run.number)} of ${count(run.of)}`;
}

/** A step's input or output as the panel shows it: its JSON, or a dash when there is none. */
export function stepPayload(
  value: Record<string, unknown> | undefined,
): string {
  if (!value || Object.keys(value).length === 0) return "—";
  return JSON.stringify(value, null, 2);
}

/** "Kept 90 days" under a trace; the log's own retention line. */
export function retentionWords(
  auditDays: number | null,
  conversationDays: number,
): string {
  const changes =
    auditDays === null
      ? "Changes are kept as long as your audit trail."
      : `Changes are kept ${count(auditDays)} days.`;
  return `Conversations from the last ${count(conversationDays)} days. ${changes}`;
}
