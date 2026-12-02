/**
 * What a Bot's steps say in a conversation, as the web app's transcript says them
 * (app/src/components/channels/tool-activity.tsx): one line a step, in the web app's words for the tool it called
 * (./shared-copy/tool-name.js), with what it was done to beside it: the search, the site a page is on, the app, the
 * command, the file. Never what the tool answered. That was written for the Bot, and the web app keeps it behind a
 * second tap, cut short.
 *
 * A step read back over REST is a `tool` message whose text is the tool's answer and nothing else: it has no name.
 * Its name is the one the conversation's live socket carried for the same call ({@link knownCalls}), found by the
 * message its answer came in, by the call's id, or by the answer itself. A step whose call was never seen says only
 * that the Bot used a tool.
 */
import type { ConversationMessage } from "./api/generated/model";
import { isDrawn } from "./gallery/drawn";
import { type LiveRuns, liveStep, liveStepCall, stepWords } from "./live-run";
import { readToolName, researchRoleOfToolName } from "./shared-copy/tool-name";

/** One step as a line: what was done, and what it was done to, muted beside it. */
export type StepLine = { label: string; detail?: string };

/** A tool call a Bot made: its name, and its arguments as the run sent them (JSON). */
export type KnownCall = { name: string; args: string };

/**
 * The tool calls a conversation's runs made, by each id the conversation's messages may read a step back by: the
 * call's own, and the message its answer came in. Also by the answer itself, for a step read back under an id of its
 * own; null where calls that differ answered the same.
 */
export type KnownCalls = ReadonlyMap<string, KnownCall | null>;

export const NO_CALLS: KnownCalls = new Map();

/** A step whose call was never seen: all that is known is that the Bot used a tool. */
const USED_A_TOOL = "Used a tool";

/** The steps on a Bot's computer that name the file or folder they were done to. */
const FILE_STEPS = new Set([
  "computer_read_file",
  "computer_write_file",
  "computer_list_files",
]);

const answerKey = (answer: string) => `answer:${answer.trim()}`;

const same = (a: KnownCall | null, b: KnownCall | null) =>
  a === b ||
  (a !== null && b !== null && a.name === b.name && a.args === b.args);

/**
 * `held`, with the calls of `runs` added: each one whose arguments are whole, or all there will be once its run
 * ended. `held` itself when nothing is new, so a screen that keeps them is not drawn again for every word a reply
 * streams.
 */
export function knownCalls(held: KnownCalls, runs: LiveRuns): KnownCalls {
  let next: Map<string, KnownCall | null> | null = null;
  const put = (key: string, call: KnownCall | null) => {
    const now = (next ?? held).get(key);
    if (now !== undefined && same(now, call)) return;
    next ??= new Map(held);
    next.set(key, call);
  };
  for (const run of runs)
    for (const tool of run.tools) {
      if (!tool.done && !run.ended) continue;
      const call = { name: tool.name, args: tool.args };
      put(tool.id, call);
      if (tool.resultId) put(tool.resultId, call);
      const answer = tool.result?.trim();
      if (!answer) continue;
      const had = (next ?? held).get(answerKey(answer));
      put(
        answerKey(answer),
        had === undefined || (had !== null && same(had, call)) ? call : null,
      );
    }
  return next ?? held;
}

/** The call a step stands for, when the conversation's runs carried it. */
function callOf(
  message: ConversationMessage,
  known: KnownCalls,
): KnownCall | null {
  const live = liveStepCall(message);
  if (live !== null) return known.get(live) ?? null;
  return (
    known.get(message.id) ??
    (message.text.trim() ? known.get(answerKey(message.text)) : null) ??
    null
  );
}

/**
 * A run of steps as lines, oldest first, as the web app's folded line opens to them: a `tool` message for each step
 * (one a live run is taking, or one read back), and a Bot's reply that only called tools. Such a reply is said only
 * where no step follows it: when the server recorded each step after it, those say what it did. A question the Bot
 * drew a card for is answered in a `tool` message too, and is no step: its card is drawn.
 */
export function stepLines(
  steps: readonly ConversationMessage[],
  known: KnownCalls,
): StepLine[] {
  const said: (KnownCall | string)[] = [];
  steps.forEach((message, index) => {
    if (message.role === "tool") {
      const call = callOf(message, known);
      if (call && isDrawn(call.name)) return;
      // A live step already says what it did in these words. A step read back holds only the tool's answer.
      said.push(
        call ??
          (liveStep(message) && message.text ? message.text : USED_A_TOOL),
      );
      return;
    }
    if (steps[index + 1]?.role === "tool") return;
    said.push(
      message.toolCalls && message.toolCalls > 1
        ? `Used ${message.toolCalls} tools`
        : USED_A_TOOL,
    );
  });
  const alone = said.length === 1;
  return said.map((step) =>
    typeof step === "string" ? { label: step } : stepLine(step, alone),
  );
}

/**
 * One call as a line, as the web app draws it in the list a folded line opens to: "Search the web" and what was
 * searched, "Read web pages" and the site, "Send email" and "Gmail". `alone`, it is the step's own line, as the web
 * app's line for one call: a search that is over reads "Searched the web", and research names nothing beside it.
 */
export function stepLine(call: KnownCall, alone = false): StepLine {
  const role = researchRoleOfToolName(call.name);
  const label = alone
    ? stepWords(call.name, false)
    : readToolName(call.name).label;
  const detail =
    alone && role ? undefined : detailOf(call.name, objectOf(call.args), role);
  return detail ? { label, detail } : { label };
}

/** What a step was done to, as the web app's list says it beside the step (`detailsOf` in tool-activity.tsx). */
function detailOf(
  name: string,
  args: Record<string, unknown>,
  role: "search" | "fetch" | null,
): string | undefined {
  if (name === "computer_run_command") return oneLine(args.command);
  if (FILE_STEPS.has(name)) return oneLine(args.path);
  if (!name.startsWith("mcp__")) return undefined;
  if (role === "search")
    return oneLine(
      firstString(
        args.query,
        args.objective,
        args.search_queries,
        args.queries,
      ),
    );
  if (role === "fetch") {
    const [first, ...more] = urlsOf(args);
    if (!first) return undefined;
    return more.length
      ? `${hostOf(first)} and ${more.length} more`
      : hostOf(first);
  }
  return readToolName(name).detail;
}

function objectOf(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A value as one line, as the web app's line truncates it: its whitespace run together. */
function oneLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim() || undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const found = value.find(
        (entry): entry is string => typeof entry === "string" && !!entry.trim(),
      );
      if (found) return found.trim();
    }
  }
  return undefined;
}

function urlsOf(args: Record<string, unknown>): string[] {
  const urls = Array.isArray(args.urls) ? args.urls : [args.url];
  return urls.filter(
    (url): url is string => typeof url === "string" && !!url.trim(),
  );
}

/** The site an address is on, without `www.`; the address itself where it isn't one. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}
