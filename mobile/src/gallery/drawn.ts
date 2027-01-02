/**
 * The gallery components a Bot draws in a conversation (a chart, a table, a card, a question), as the
 * phone reads them: from a message's `components` or its `steps` once it is read back, and from the
 * run's TOOL_CALL events while it is live (../live-run.ts, ../shared-conversation/run-reply.ts). Each is
 * one tool call, read the same way wherever it came from ({@link drawnCall}): a step a shared line or a
 * group saved draws the card a conversation of one draws for that call. The web app's
 * `app/src/components/gallery/` is where each one's arguments are defined; ./cards.tsx and its
 * neighbours draw them.
 *
 * Nothing here draws: it is the part the tests read.
 */
import type {
  ConversationMessage,
  ConversationStep,
  DrawnComponent,
} from "../api/generated/model";
import { withoutOpenBotNotes } from "../shared-copy/tool-name";
import { webLink } from "../web-link";
import { partialArguments } from "./partial-json";

/** Components drawn as cards that only show something. */
export const SHOWN = [
  "showBarChart",
  "showPieChart",
  "showLineChart",
  "showAreaChart",
  "showProgress",
  "showRecord",
  "showMetrics",
  "showChecklist",
  "showNotice",
  "showTable",
  "showQuote",
  "showActivityReport",
] as const;

/**
 * Components that asked the person something. The phone shows them, and what was answered. The last is OpenBot's
 * own: a run nobody was watching, paused at its limit (../run-paused.ts).
 */
export const DECISIONS = [
  "askApproval",
  "askChoice",
  "askForm",
  "openbot_run_paused",
] as const;

export type DrawnName = (typeof SHOWN)[number] | (typeof DECISIONS)[number];

const KNOWN = new Set<string>([...SHOWN, ...DECISIONS]);

/** Whether the phone draws a component by this name. Any other is skipped. */
export function isDrawn(name: unknown): name is DrawnName {
  return typeof name === "string" && KNOWN.has(name);
}

export function isDecision(name: string): boolean {
  return (DECISIONS as readonly string[]).includes(name);
}

/** What drawable made of a message's list of components, and of each entry in it, kept while they are. */
const drawnLists = new WeakMap<object, DrawnComponent[]>();
const drawnEntries = new WeakMap<object, DrawnComponent | null>();

/** One entry as the phone draws it, or null for one it doesn't draw or can't read. */
function drawnEntry(entry: object): DrawnComponent | null {
  const kept = drawnEntries.get(entry);
  if (kept !== undefined) return kept;
  const { toolCallId, name } = entry as Record<string, unknown>;
  const given = (entry as Record<string, unknown>).arguments;
  const read =
    typeof toolCallId === "string" && toolCallId && isDrawn(name)
      ? {
          toolCallId,
          name,
          arguments:
            typeof given === "object" && given !== null && !Array.isArray(given)
              ? (given as Record<string, unknown>)
              : {},
        }
      : null;
  drawnEntries.set(entry, read);
  return read;
}

/** The components a message's own `components` list holds, read once for each list. */
function listedComponents(listed: unknown): DrawnComponent[] {
  if (!Array.isArray(listed)) return [];
  const kept = drawnLists.get(listed);
  if (kept) return kept;
  const seen = new Set<string>();
  const out: DrawnComponent[] = [];
  for (const entry of listed) {
    if (typeof entry !== "object" || entry === null) continue;
    const read = drawnEntry(entry);
    if (!read || seen.has(read.toolCallId)) continue;
    seen.add(read.toolCallId);
    out.push(read);
  }
  drawnLists.set(listed, out);
  return out;
}

/**
 * One of a Bot's tool calls, wherever the phone read it: a run's TOOL_CALL events as they arrive, or a step a
 * message saved. Nothing in it is OpenBot's own: a call from any AG-UI Bot reads the same as a built-in Bot's.
 */
export type ToolCall = {
  /** The tool call's id. */
  id: string;
  name: string;
  /** Its arguments as the JSON the Bot wrote, as far as it has arrived. */
  args: string;
  /** The arguments are whole (TOOL_CALL_END, or a saved step). */
  done: boolean;
  /** The call was answered (TOOL_CALL_RESULT, or a saved step with a result). */
  answered: boolean;
  /** What it answered, without OpenBot's notes to the model. */
  result?: string;
};

/** Most calls whose last read is kept: more than a conversation draws at once. */
const READS_KEPT = 256;
/** Each call's last read, by its id: its arguments are read again only once they change. */
const callReads = new Map<
  string,
  { name: string; args: string; done: boolean; component?: DrawnComponent }
>();

/**
 * A call as the card it draws, once what has arrived of its arguments reads as an object; undefined for a call that
 * draws no card, or one whose arguments can't be read yet. The same call read again with the same arguments answers
 * the same component, whether it was read from a live run or from the step the run saved: the card a run drew live is
 * the object the saved line hands over, so it isn't drawn again when the line replaces the run.
 */
export function drawnCall(
  call: Pick<ToolCall, "id" | "name" | "args" | "done">,
): DrawnComponent | undefined {
  if (!call.id || !isDrawn(call.name)) return undefined;
  const read = callReads.get(call.id);
  if (
    read &&
    read.name === call.name &&
    read.args === call.args &&
    read.done === call.done
  )
    return read.component;
  const args =
    call.done && !call.args.trim() ? {} : partialArguments(call.args);
  const component = args
    ? { toolCallId: call.id, name: call.name, arguments: args }
    : undefined;
  callReads.delete(call.id);
  callReads.set(call.id, {
    name: call.name,
    args: call.args,
    done: call.done,
    component,
  });
  if (callReads.size > READS_KEPT)
    callReads.delete(callReads.keys().next().value as string);
  return component;
}

/**
 * A step a message saved, as the call it was; null for one drawn as its plain line: a step a server older than its
 * call's id saved (its name alone), and one whose arguments or answer were too long to keep whole (`cut`).
 */
export function stepCall(step: ConversationStep): ToolCall | null {
  if (step.cut || typeof step.id !== "string" || !step.id) return null;
  const result =
    typeof step.result === "string"
      ? withoutOpenBotNotes(step.result)
      : undefined;
  return {
    id: step.id,
    name: step.name,
    args: typeof step.arguments === "string" ? step.arguments : "",
    done: true,
    answered: result !== undefined,
    ...(result === undefined ? {} : { result }),
  };
}

/** What drawable made of a message's steps: the components list it went with, and the whole list. */
const stepLists = new WeakMap<
  object,
  { listed: DrawnComponent[]; all: DrawnComponent[] }
>();

/**
 * The components of a message the phone can draw, in the order the Bot drew them: its `components`, then any step a
 * shared conversation or a group saved that is a call to one ({@link stepCall}, {@link drawnCall}). A server older than
 * either field sends none; a name this app doesn't know, an entry it can't read and a step kept only as its name or cut
 * are left out.
 *
 * The same list, or the same entry, read again answers the same objects: a card is drawn again only
 * when what it shows changes. What a screen reads isn't changed once read.
 */
export function drawable(
  message: Pick<ConversationMessage, "components" | "steps">,
): DrawnComponent[] {
  const listed = listedComponents(message.components);
  const steps: unknown = message.steps;
  if (!Array.isArray(steps) || steps.length === 0) return listed;
  const kept = stepLists.get(steps);
  if (kept && kept.listed === listed) return kept.all;
  const seen = new Set(listed.map((component) => component.toolCallId));
  const fromSteps: DrawnComponent[] = [];
  for (const step of steps) {
    if (typeof step !== "object" || step === null) continue;
    const call = stepCall(step as ConversationStep);
    const component = call ? drawnCall(call) : undefined;
    if (!component || seen.has(component.toolCallId)) continue;
    seen.add(component.toolCallId);
    fromSteps.push(component);
  }
  const all = fromSteps.length ? [...listed, ...fromSteps] : listed;
  stepLists.set(steps, { listed, all });
  return all;
}

/** What the person answered a decision with, as far as it can be read. */
export type Answer =
  | {
      kind: "approval";
      decision: "approved" | "declined" | "other";
      note?: string;
    }
  | { kind: "choice"; choice?: string; answer?: string }
  | { kind: "form"; values: Record<string, string | number> };

/**
 * An answer from a decision's result: the JSON text a tool result carries, or the object itself. The
 * shapes are the web app's (`decisions.tsx`, `form.tsx`). Anything else is no answer.
 */
export function answerOf(result: unknown): Answer | undefined {
  let read: unknown = result;
  if (typeof result === "string") {
    try {
      // Without OpenBot's notes to the model (shared/openbot-notes.ts): the run guard's after JSON made it unreadable.
      read = JSON.parse(withoutOpenBotNotes(result));
    } catch {
      return undefined;
    }
  }
  if (typeof read !== "object" || read === null || Array.isArray(read))
    return undefined;
  const fields = read as Record<string, unknown>;
  const decision = fields.decision;
  if (
    decision === "approved" ||
    decision === "declined" ||
    decision === "other"
  )
    return typeof fields.note === "string" && fields.note
      ? { kind: "approval", decision, note: fields.note }
      : { kind: "approval", decision };
  if (typeof fields.choice === "string")
    return { kind: "choice", choice: fields.choice };
  if (typeof fields.answer === "string")
    return { kind: "choice", answer: fields.answer };
  if (
    fields.status === "submitted" &&
    typeof fields.values === "object" &&
    fields.values !== null
  ) {
    const values: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(fields.values)) {
      if (typeof value === "string" || typeof value === "number")
        values[key] = value;
    }
    return { kind: "form", values };
  }
  return undefined;
}

/**
 * The answers a decision a message drew says it got, by tool call: a component's own `result` when a server sends one
 * (not in the spec), else its step's `result`. The ones it says nothing of are listed as waiting, in order.
 */
export function answersOf(
  message: Pick<ConversationMessage, "components" | "steps">,
): { answers: Map<string, Answer>; waiting: string[] } {
  const answers = new Map<string, Answer>();
  const waiting: string[] = [];
  for (const component of drawable(message)) {
    if (!isDecision(component.name)) continue;
    const raw = (message.components ?? []).find(
      (entry) => entry?.toolCallId === component.toolCallId,
    ) as { result?: unknown } | undefined;
    const step = (message.steps ?? []).find(
      (entry) => entry?.id === component.toolCallId,
    );
    const answer =
      answerOf(raw?.result) ??
      (step ? answerOf(stepCall(step)?.result) : undefined);
    if (answer) answers.set(component.toolCallId, answer);
    else waiting.push(component.toolCallId);
  }
  return { answers, waiting };
}

/**
 * The answers a conversation's messages say, by tool call: what each Bot message says of its own decisions
 * ({@link answersOf}), else the tool lines that follow the Bot's message, read in order against the decisions it
 * asked. `oldestFirst` is the conversation in the order it was said.
 */
export function answersIn(
  oldestFirst: readonly ConversationMessage[],
): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  for (let index = 0; index < oldestFirst.length; index += 1) {
    const message = oldestFirst[index] as ConversationMessage;
    if (message.role !== "bot") continue;
    const own = answersOf(message);
    for (const [id, answer] of own.answers) answers.set(id, answer);
    const waiting = own.waiting;
    // The tool lines right after the Bot's message, up to whatever is said next.
    for (
      let next = index + 1;
      waiting.length > 0 && next < oldestFirst.length;
      next += 1
    ) {
      const line = oldestFirst[next] as ConversationMessage;
      if (line.role !== "tool") break;
      const answer = answerOf(line.text);
      if (answer) answers.set(waiting.shift() as string, answer);
    }
  }
  return answers;
}

/** Each item of a list with a key by where it arrived: a label may still be being written. */
export function byPosition<T>(items: readonly T[]): { item: T; key: string }[] {
  return items.map((item, at) => ({ item, key: `at-${at}` }));
}

/** Whether a Bot gave a web address a card may open (http or https), as the web app's cards read it. */
export const isWebAddress = (href: unknown): href is string =>
  typeof href === "string" && webLink(href) !== null;

/** A list the Bot sent, or none. */
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
/** An object the Bot sent, or an empty one. */
export const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export type Cell = string | number;

/**
 * A table (showTable) as far as it can be drawn: whole, or still arriving with its last row short of cells (set aside,
 * `held`), or `null` while what has arrived can't be drawn yet. Once its arguments are final, a table that still isn't
 * whole (no columns, the same column twice, a row short of cells) has `failed`.
 */
export function readTable(
  args: Record<string, unknown>,
  arriving: boolean,
):
  | { columns: string[]; rows: Cell[][]; held: boolean }
  | { failed: true }
  | null {
  const columns = list(args.columns).filter(
    (column): column is string => typeof column === "string",
  );
  const rows = list(args.rows).map((row) =>
    list(record(row).cells).filter(
      (cell): cell is Cell =>
        typeof cell === "string" || typeof cell === "number",
    ),
  );
  let held = false;
  const last = rows.at(-1);
  if (arriving && last && last.length < columns.length) {
    rows.pop();
    held = true;
  }
  const whole =
    columns.length > 0 &&
    new Set(columns).size === columns.length &&
    rows.every((row) => row.length === columns.length);
  if (whole) return { columns, rows, held };
  return arriving ? null : { failed: true };
}
