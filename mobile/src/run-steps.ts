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
import {
  declinedByPerson,
  skippedForPerson,
} from "./shared-copy/approval-outcomes";
import { noAnswer } from "./shared-copy/no-answer";
import {
  desktopStepEnding,
  ownToolAttempt,
  ownToolFailedLabel,
  readToolName,
  researchRoleOfToolName,
  withoutOpenBotNotes,
} from "./shared-copy/tool-name";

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
  /** The step didn't do what it says: refused (`Blocked`), or it broke (`Didn't work`), as the web app marks it. */
  outcome?: StepOutcome;
  /** Why it was refused, in the server's words, said in full beside it: a reason cut off says nothing. */
  reason?: string;
  /** The app a connector step used, by its id (`mcp__<app id>__<action>`): what its logo is found by. */
  server?: string;
};

/** The app a step's call used, from its name as a run names it: `mcp__<app id>__<action>`. */
export function appOfTool(name: string): string | undefined {
  const match = /^mcp__(.+?)__/.exec(name);
  return match?.[1] || undefined;
}

/**
 * How a step that didn't happen ended, as the web app's step says it (`StepStatus` in tool-activity.tsx, and
 * `SubtaskStatus` for a subtask OpenBot didn't start, "not-started": never a block, and never an issue).
 */
export type StepOutcome =
  | "refused"
  | "failed"
  | "not-started"
  // A Windows step waiting for its computer to start, and one whose outcome nobody knows (shared/desktop-step.ts):
  // the web app's "not done yet" and "interrupted". Neither is an issue.
  | "not-yet"
  | "interrupted";

/** What a Windows step waiting for its computer says beside it, as the web app's (`STILL_STARTING_DETAIL`). */
const STILL_STARTING = "The computer is still starting.";

/** What a refused call's answer starts with (`REFUSAL_MARKER`). */
const REFUSED = "Refused.";

/**
 * A subtask OpenBot didn't start: one of its own limits or rules, said with a code from servers that code it
 * (shared/subtask-ending.ts `NOT_STARTED_REASONS`). Only `blocked` is a block. Seen in real use (EBNX14):
 * subtasks the one-round rule declined read as a red "Blocked".
 */
const NOT_STARTED =
  /^Refused\. No subagent was started(?: \(([a-z][a-z-]*)\))?:\s*([\s\S]*)$/;

/**
 * A tool's answer as it gave it: the run can carry it JSON-encoded (`asText` in tool-result.ts), and without the notes
 * OpenBot wrote onto it for the model (`withoutOpenBotNotes`), so a refusal's reason is its own words.
 */
function answerOf(text: string): string {
  const trimmed = withoutOpenBotNotes(text).trim();
  if (!trimmed.startsWith('"')) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed.trim() : trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Whether a step's answer says it didn't happen, read as the web app reads it: a refusal or a step the person declined
 * (`refusalOf`), or a call that broke (`toolResultFailed`, app/src/lib/plugins/tool-result.ts).
 */
export function stepOutcome(
  text: string | undefined,
  /** The tool the step called, when known: a Windows step's answer is read by its own rule. */
  name?: string,
): StepOutcome | undefined {
  if (!text) return undefined;
  const said = answerOf(text);
  const desktop = name ? desktopStepEnding(name, said) : null;
  if (desktop === "failed") return "failed";
  if (desktop === "starting") return "not-yet";
  if (desktop === "unknown") return "interrupted";
  const notStarted = NOT_STARTED.exec(said);
  if (notStarted && notStarted[1] !== "blocked") return "not-started";
  // The person's no, or a step skipped for nobody to approve (shared/approval-outcomes.ts).
  if (
    said.startsWith(REFUSED) ||
    declinedByPerson(said) ||
    skippedForPerson(said)
  )
    return "refused";
  const answer = said.replace(/^Error: /, "");
  if (
    answer.startsWith("The vendor reported an error:") ||
    answer.startsWith("That tool could not be called") ||
    answer.startsWith("That host operation could not be completed") ||
    drewNothing(answer)
  )
    return "failed";
  /*
   * A step its platform answered in place of a result (shared/no-answer.ts): OpenBot's stand-in for a run cut off before
   * its answer was recorded, or CopilotKit's closer for a call still open when its run was stopped. It never finished,
   * and the web app says so (`cutOffStep`, app/src/lib/plugins/tool-result.ts). The phone drew it as done. FOUND ON
   * STAGING (1.5): a stock AG-UI Bot's step a take over cut carried the stop closer.
   */
  if (noAnswer(said) !== null) return "interrupted";
  return undefined;
}

/**
 * What a cut-off step says happened to it, as the web app says it (`CutOffWord`): "stopped" in the latest turn of a job
 * the person stopped, where their Stop cut it off; "interrupted" otherwise, cut off by nobody's choice.
 */
export type CutOffWord = "interrupted" | "stopped";

/** The runtime's answer to a drawing that drew nothing (`drewNothing` in tool-result.ts). */
function drewNothing(answer: string): boolean {
  if (!answer.startsWith("{")) return false;
  try {
    const parsed: unknown = JSON.parse(answer);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { status?: unknown }).status === "error" &&
      (parsed as { applied?: unknown }).applied === 0
    );
  } catch {
    return false;
  }
}

/** A step's line with how it ended: "Blocked: Send email", "Searched the web, didn't work" (`ToolLine`). */
function withOutcome(
  line: StepLine,
  outcome: StepOutcome | undefined,
  /**
   * Its words for a step that didn't happen: what was tried ("Open program"), what it says when it didn't work
   * ("Didn't open program"), and what it was doing ("Opening program"), as the web app's line says them.
   */
  words: { attempted: string; failed?: string; running?: string },
  answer: string,
  cutOff: CutOffWord = "interrupted",
): StepLine {
  const { attempted } = words;
  if (!outcome) return line;
  const said = answerOf(answer);
  const notStarted = NOT_STARTED.exec(said);
  // A block's reason as the server said it before the codes, without the code.
  const reason = notStarted
    ? outcome === "not-started"
      ? notStarted[2]?.trim()
      : `No subagent was started: ${notStarted[2]?.trim() ?? ""}`
    : outcome === "refused" && said.startsWith(REFUSED)
      ? said.slice(REFUSED.length).trim()
      : undefined;
  const { detail: _detail, ...rest } = line;
  return {
    ...(reason ? rest : line),
    outcome,
    label:
      outcome === "refused"
        ? `Blocked: ${attempted}`
        : outcome === "not-started"
          ? `Not started: ${attempted}`
          : outcome === "not-yet"
            ? `${attempted}, not done yet`
            : outcome === "interrupted"
              ? `${words.running ?? line.label}, ${cutOff}`
              : (words.failed ?? `${line.label}, didn't work`),
    ...(reason
      ? { reason }
      : outcome === "not-yet"
        ? { reason: STILL_STARTING }
        : {}),
  };
}

/**
 * What the folded line says beside its phrase about steps that didn't happen: "1 issue" (the web app's asides). A
 * subtask OpenBot didn't start is not an issue.
 */
export function stepIssues(lines: readonly StepLine[]): string | undefined {
  const issues = lines.filter(
    (line) => line.outcome === "refused" || line.outcome === "failed",
  ).length;
  if (!issues) return undefined;
  return issues === 1 ? "1 issue" : `${issues} issues`;
}

/**
 * A tool call a Bot made: its name, its arguments as the run sent them (JSON), and what it answered once a live run
 * carried the answer, so a live step that is over says how it ended, as one read back does.
 */
export type KnownCall = { name: string; args: string; answer?: string };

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
  (a !== null &&
    b !== null &&
    a.name === b.name &&
    a.args === b.args &&
    a.answer === b.answer);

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
      const call: KnownCall = {
        name: tool.name,
        args: tool.args,
        ...(tool.answered && tool.result !== undefined
          ? { answer: tool.result }
          : {}),
      };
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
  /** What a step cut off here says happened to it (`CutOffWord`). */
  cutOff: CutOffWord = "interrupted",
): StepLine[] {
  const said: {
    step: KnownCall | string;
    outcome?: StepOutcome;
    answer?: string;
  }[] = [];
  steps.forEach((message, index) => {
    if (message.role === "tool") {
      const call = callOf(message, known);
      if (call && isDrawn(call.name)) return;
      // A live step's text is its words; whether it happened is in its call's answer, which the run carried. A step
      // read back holds only the tool's answer, which says it.
      const live = liveStep(message);
      const answer = live
        ? live === "over"
          ? call?.answer
          : undefined
        : message.text;
      said.push({
        step: call ?? (live && message.text ? message.text : USED_A_TOOL),
        ...(answer === undefined
          ? {}
          : { outcome: stepOutcome(answer, call?.name), answer }),
      });
      return;
    }
    if (steps[index + 1]?.role === "tool") return;
    said.push({
      step:
        message.toolCalls && message.toolCalls > 1
          ? `Used ${message.toolCalls} tools`
          : USED_A_TOOL,
    });
  });
  const alone = said.length === 1;
  return said.map(({ step, outcome, answer = "" }) =>
    typeof step === "string"
      ? withOutcome(
          { label: step, kind: "tool" },
          outcome,
          { attempted: "Use a tool" },
          answer,
          cutOff,
        )
      : withOutcome(
          stepLine(step, alone),
          outcome,
          {
            attempted:
              ownToolAttempt(step.name) ?? readToolName(step.name).label,
            ...(ownToolFailedLabel(step.name)
              ? { failed: ownToolFailedLabel(step.name) ?? undefined }
              : {}),
            running: readToolName(step.name, true).label,
          },
          answer,
          cutOff,
        ),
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
  const server = kind === "connector" ? appOfTool(call.name) : undefined;
  return {
    label,
    kind,
    ...(server ? { server } : {}),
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
  /*
   * Never a step that didn't happen unless the line says so beside the count, as the web app counts (`countedSteps`):
   * one that was blocked or didn't work is one of the line's issues ("1 issue"); one not started, not done yet or
   * interrupted is not, so it is not counted.
   */
  const counted = lines.filter(
    (line) =>
      line.outcome !== "not-started" &&
      line.outcome !== "not-yet" &&
      line.outcome !== "interrupted",
  );
  const of = (kind: StepKind) => counted.filter((line) => line.kind === kind);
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
    phrases.push(`used ${plural(apps.length, "connector", "connectors")}`);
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
  // OpenBot's own page read is a fetch too (`researchRoleOfToolName`): it names the site it read, as
  // a research app's read does, where it named nothing.
  if (!name.startsWith("mcp__") && role !== "fetch") return undefined;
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
