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

/**
 * What kind of step a line is, as the web app sorts its steps (`StepKind` in tool-activity.tsx): it picks the line's
 * icon, and how the folded line counts it ({@link summarise}).
 */
export type StepKind =
  | "search"
  | "fetch"
  | "browser"
  | "connector"
  | "tool"
  | "file"
  | "directory"
  | "command"
  | "saved"
  | "subtask";

/**
 * One step as a line: what was done, and what it was done to, muted beside it. `pages` is how many pages a read
 * read, and `app` the app a connector step used, which the folded line counts and names.
 */
export type StepLine = {
  label: string;
  detail?: string;
  kind: StepKind;
  pages?: number;
  app?: string;
};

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

/** The browser steps on a Bot's computer, as the web app lists them (`BROWSER_STEPS` in browser-activity.tsx). */
const BROWSER_STEPS = new Set([
  "computer_navigate",
  "computer_read",
  "computer_snapshot",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
]);

/** The web app's tool that hands work to a subtask (shared/subagent.ts `SUBAGENT_TOOL`). */
const SUBTASK_TOOL = "run_subagent";

/** What kind of step a call is, as the web app's `detailsOf` sorts it. */
export function kindOf(name: string): StepKind {
  const role = researchRoleOfToolName(name);
  if (role) return role;
  if (name.startsWith("mcp__")) return "connector";
  if (BROWSER_STEPS.has(name)) return "browser";
  if (name === SUBTASK_TOOL) return "subtask";
  if (name === "computer_run_command") return "command";
  if (name === "computer_write_file") return "saved";
  if (name === "computer_read_file") return "file";
  if (name === "computer_list_files") return "directory";
  return "tool";
}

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
    typeof step === "string"
      ? { label: step, kind: "tool" }
      : stepLine(step, alone),
  );
}

/**
 * One call as a line, as the web app draws it in the list a folded line opens to: "Search the web" and what was
 * searched, "Read web pages" and the site, "Send email" and "Gmail". `alone`, it is the step's own line, as the web
 * app's line for one call: a search that is over reads "Searched the web", and research names nothing beside it.
 */
export function stepLine(call: KnownCall, alone = false): StepLine {
  const role = researchRoleOfToolName(call.name);
  const args = objectOf(call.args);
  const kind = kindOf(call.name);
  const label = alone
    ? stepWords(call.name, false)
    : readToolName(call.name).label;
  const detail = alone && role ? undefined : detailOf(call.name, args, role);
  const app = kind === "connector" ? readToolName(call.name).detail : undefined;
  return {
    label,
    kind,
    ...(detail ? { detail } : {}),
    ...(kind === "fetch" ? { pages: Math.max(urlsOf(args).length, 1) } : {}),
    ...(app ? { app } : {}),
  };
}

/**
 * What a run of steps did, as one phrase on the line they fold into, as the web app says it (`summarise` in
 * tool-activity.tsx): "Searched the web and read 2 pages". Counted by kind, because the list is what the line
 * opens to. An app is named, because which one was reached is the person's own fact.
 */
export function summarise(lines: readonly StepLine[]): string {
  const of = (kind: StepKind) => lines.filter((line) => line.kind === kind);
  const phrases: string[] = [];
  const files = of("file").length;
  if (files) phrases.push(`read ${plural(files, "file", "files")}`);
  const directories = of("directory").length;
  if (directories)
    phrases.push(`listed ${plural(directories, "directory", "directories")}`);
  if (of("search").length) phrases.push("searched the web");
  const read = of("fetch").reduce((sum, line) => sum + (line.pages ?? 1), 0);
  if (read) phrases.push(`read ${plural(read, "page", "pages")}`);
  if (of("browser").length) phrases.push("used the browser");
  const commands = of("command").length;
  if (commands)
    phrases.push(commands === 1 ? "ran a command" : `ran ${commands} commands`);
  const saved = of("saved").length;
  if (saved)
    phrases.push(saved === 1 ? "saved a file" : `saved ${saved} files`);
  const apps = [
    ...new Set(of("connector").map((line) => line.app ?? "")),
  ].filter(Boolean);
  if (apps.length === 1) phrases.push(`used ${apps[0]}`);
  else if (apps.length > 1)
    phrases.push(`used ${plural(apps.length, "app", "apps")}`);
  const unnamed = of("connector").filter((line) => !line.app).length;
  const subtasks = of("subtask").length;
  if (subtasks)
    phrases.push(subtasks === 1 ? "ran a subtask" : `ran ${subtasks} subtasks`);
  const tools = of("tool").length + unnamed;
  if (tools) phrases.push(`used ${plural(tools, "tool", "tools")}`);
  const sentence =
    phrases.length > 1
      ? `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}`
      : (phrases[0] ?? `took ${plural(lines.length, "step", "steps")}`);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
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
