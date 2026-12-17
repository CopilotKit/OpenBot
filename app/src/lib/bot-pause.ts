import {
  connectorName,
  pausePhrase,
  readToolName,
} from "@openbot/shared/tool-name";
import { z } from "zod";
import type { BotInterrupt } from "@/lib/api/generated/model";
import type { ApprovalDecision, ApprovalRequest } from "@/lib/approvals";

/**
 * A Bot's own pause, held by the server as an approval (`Approval.interrupt`).
 *
 * A connected Bot can stop its run to ask the person (AG-UI's `interrupt` outcome): approve one of
 * its tool calls, confirm something, or fill in an answer shaped by a JSON Schema. The server turns
 * each pause into an approval, through the same rules as a tool call, and carries the conversation
 * on once it is decided. This file says what such an approval asks and how its answer is built and
 * checked, for every place that draws one: the card in the conversation and the Needs you rows.
 *
 * AS THE LEADERS DRAW A FORM AN AGENT ASKS FOR. MCP's elicitation (answered in Claude Code, Cursor and
 * VS Code) asks with a flat object of plain fields, a string, a number, a true-or-false or a choice
 * (one, or several from a list), and the client draws its own form from it. That is what is drawn
 * here. A schema past it (an object inside an object, a list of objects, a reference) is not guessed
 * at: the card says what the Bot asked and offers only Deny, which lets the conversation go on.
 */
export type BotPause = BotInterrupt;

/** The pause an approval holds, or undefined for an approval OpenBot asked for itself. */
export function pauseOf(request: {
  interrupt?: BotPause | undefined;
}): BotPause | undefined {
  return request.interrupt;
}

/**
 * Whether a pause is about one of the Bot's tool calls: its card is drawn at that call, as a tool's
 * approval card, and it can be allowed for the conversation or always, where the policy allows.
 */
export function isToolCallPause(request: {
  interrupt?: BotPause | undefined;
  action: { toolCallId?: string };
}): boolean {
  return (
    request.interrupt?.reason === "tool_call" &&
    Boolean(request.action.toolCallId)
  );
}

/** Whether the Bot stopped taking an answer to this pause: it can only be denied then. */
export function pauseExpired(pause: BotPause, now = new Date()): boolean {
  if (!pause.expiresAt) return false;
  const at = new Date(pause.expiresAt).getTime();
  return Number.isFinite(at) && at <= now.getTime();
}

/** One field of a pause's form, drawn with the app's own controls. */
export type PauseField = {
  /** The property's name in the schema; `ANSWER` for a schema that asks for one plain value. */
  name: string;
  label: string;
  /** The schema's own description of the field, shown under it. */
  help?: string;
  required: boolean;
  control:
    | "text"
    | "long_text"
    | "email"
    | "url"
    | "date"
    | "number"
    | "integer"
    | "check"
    | "choice"
    | "choices";
  /** For a choice: each value the Bot takes, and the words it gave it. */
  options?: { key: string; value: unknown; label: string }[];
  min?: number;
  max?: number;
  maxLength?: number;
  /** The schema's default, as the form starts. */
  initial?: FieldValue;
};

/** What a field holds while the person fills it in. */
export type FieldValue = string | boolean | string[];
export type FormValues = Record<string, FieldValue>;

/** What a pause asks the person, for the card that draws it. */
export type PauseAsk =
  /** A plain yes or no, given by the decision: Allow once or Deny. */
  | { kind: "yes_no" }
  /** An answer to fill in. `single` when the schema asks for one plain value, not an object. */
  | { kind: "form"; fields: PauseField[]; single: boolean }
  /** An answer whose form can't be drawn here: the card shows the question and offers Deny. */
  | { kind: "unreadable" };

/** The field's name for a schema that asks for one plain value, not an object of fields. */
export const ANSWER = "answer";

type Schema = Record<string, unknown>;

const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The schema's type, where it names one ("string", or ["string", "null"]). */
function typeOf(schema: Schema): string | undefined {
  const { type } = schema;
  if (typeof type === "string") return type;
  if (Array.isArray(type)) {
    const named = type.filter(
      (one): one is string => typeof one === "string" && one !== "null",
    );
    return named.length === 1 ? named[0] : undefined;
  }
  if (Array.isArray(schema.enum)) return "enum";
  if (isSchema(schema.properties)) return "object";
  return undefined;
}

/**
 * The answers a choice takes: `enum`, or `oneOf` / `anyOf` whose every entry is a `const` with an
 * optional `title`, as MCP's titled choices are written. Undefined when it is not a choice.
 */
function choicesOf(schema: Schema): PauseField["options"] | undefined {
  if (Array.isArray(schema.enum) && schema.enum.length > 0)
    return schema.enum.map((value, index) => ({
      key: String(index),
      value,
      label: String(value),
    }));
  const listed = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined;
  if (
    listed &&
    listed.length > 0 &&
    listed.every((entry) => isSchema(entry) && "const" in entry)
  )
    return (listed as Schema[]).map((entry, index) => ({
      key: String(index),
      value: entry.const,
      label:
        typeof entry.title === "string" ? entry.title : String(entry.const),
    }));
  return undefined;
}

/** "includeDrafts" and "include_drafts" as a person reads them: "Include drafts". */
export function wordsOfName(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A string longer than this is answered in a box of several lines. */
const LONG_TEXT = 120;

const numberOf = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** One property as a field, or null when it can't be drawn as one. */
function fieldOf(
  name: string,
  schema: unknown,
  required: boolean,
  labels: Record<string, string> | undefined,
): PauseField | null {
  if (!isSchema(schema)) return null;
  const label =
    labels?.[name]?.trim() ||
    (typeof schema.title === "string" && schema.title.trim()) ||
    (name === ANSWER ? "Your answer" : wordsOfName(name));
  const help =
    typeof schema.description === "string" && schema.description.trim()
      ? schema.description.trim()
      : undefined;
  const base = { name, label, required, ...(help ? { help } : {}) };
  const options = choicesOf(schema);
  if (options) {
    const initial = options.find((option) =>
      Object.is(option.value, schema.default),
    )?.key;
    return {
      ...base,
      control: "choice",
      options,
      ...(initial === undefined ? {} : { initial }),
    };
  }
  const type = typeOf(schema);
  if (type === "boolean")
    return {
      ...base,
      control: "check",
      initial: schema.default === true,
    };
  if (type === "number" || type === "integer") {
    const min = numberOf(schema.minimum);
    const max = numberOf(schema.maximum);
    const initial = numberOf(schema.default);
    return {
      ...base,
      control: type,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
      ...(initial === undefined ? {} : { initial: String(initial) }),
    };
  }
  if (type === "string") {
    const maxLength = numberOf(schema.maxLength);
    const format = typeof schema.format === "string" ? schema.format : "";
    const control: PauseField["control"] =
      format === "email"
        ? "email"
        : format === "uri" || format === "url"
          ? "url"
          : format === "date"
            ? "date"
            : maxLength !== undefined && maxLength <= LONG_TEXT
              ? "text"
              : maxLength !== undefined || format === "textarea"
                ? "long_text"
                : "text";
    return {
      ...base,
      control,
      ...(maxLength === undefined ? {} : { maxLength }),
      ...(typeof schema.default === "string"
        ? { initial: schema.default }
        : {}),
    };
  }
  // Several from a list: an array of choices, one level deep and no deeper.
  if (type === "array" && isSchema(schema.items)) {
    const listed = choicesOf(schema.items);
    if (!listed) return null;
    const initial = Array.isArray(schema.default)
      ? listed
          .filter((option) =>
            (schema.default as unknown[]).some((value) =>
              Object.is(value, option.value),
            ),
          )
          .map((option) => option.key)
      : [];
    return { ...base, control: "choices", options: listed, initial };
  }
  return null;
}

/**
 * Whether a schema asks a plain yes or no: none at all, a schema that is itself true-or-false, or
 * an object whose one field is a required true-or-false and nothing else. The answer is then the
 * decision itself (Allow once or Deny), as the API says.
 */
/**
 * The schema the answer must match. A pause that asks for input and gives no schema takes a line of
 * text, as an older LangGraph pause does (`ag-ui-langgraph`'s default interrupt): the server reads
 * its answer as a plain string. Any other pause without one is a yes or no.
 */
function answerSchema(pause: BotPause): Schema | undefined {
  if (isSchema(pause.responseSchema)) return pause.responseSchema;
  return pause.reason === "input_required" ? { type: "string" } : undefined;
}

function asksYesNo(schema: Schema | undefined): boolean {
  if (!schema) return true;
  if (typeOf(schema) === "boolean") return true;
  if (!isSchema(schema.properties)) return false;
  const names = Object.keys(schema.properties);
  const required = Array.isArray(schema.required) ? schema.required : [];
  const only = names[0];
  return (
    names.length === 1 &&
    only !== undefined &&
    required.length === 1 &&
    required[0] === only &&
    isSchema(schema.properties[only]) &&
    typeOf(schema.properties[only] as Schema) === "boolean"
  );
}

/**
 * What a pause asks: a yes or no, a form drawn from its schema, or an answer too complex to draw.
 * A tool call's pause is always a yes or no on that call.
 */
export function pauseAsk(pause: BotPause): PauseAsk {
  const schema = answerSchema(pause);
  if (pause.reason === "tool_call" || asksYesNo(schema))
    return { kind: "yes_no" };
  if (!schema) return { kind: "yes_no" };
  const type = typeOf(schema);
  if (type === "object") {
    const properties = isSchema(schema.properties) ? schema.properties : {};
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter(
            (name): name is string => typeof name === "string",
          )
        : [],
    );
    const fields: PauseField[] = [];
    for (const [name, property] of Object.entries(properties)) {
      const field = fieldOf(
        name,
        property,
        required.has(name),
        pause.fieldLabels,
      );
      if (!field) return { kind: "unreadable" };
      fields.push(field);
    }
    return { kind: "form", fields, single: false };
  }
  const field = fieldOf(ANSWER, schema, true, pause.fieldLabels);
  return field
    ? { kind: "form", fields: [field], single: true }
    : { kind: "unreadable" };
}

/** What the form starts with: each field's default, or empty. */
export function initialValues(fields: readonly PauseField[]): FormValues {
  return Object.fromEntries(
    fields.map((field) => [
      field.name,
      field.initial ??
        (field.control === "check"
          ? false
          : field.control === "choices"
            ? []
            : ""),
    ]),
  );
}

/** Whether a field was left empty. */
function empty(value: FieldValue | undefined): boolean {
  return (
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** One field's value as the Bot takes it, or undefined for an optional field left empty. */
function answerOf(field: PauseField, value: FieldValue | undefined): unknown {
  if (field.control === "check") return value === true;
  if (empty(value)) return undefined;
  if (field.control === "choice")
    return field.options?.find((option) => option.key === value)?.value;
  if (field.control === "choices")
    return (field.options ?? [])
      .filter((option) => (value as string[]).includes(option.key))
      .map((option) => option.value);
  if (field.control === "number" || field.control === "integer")
    return Number(value);
  return (value as string).trim();
}

/** The answer the form sends: the object of fields, or the one value a single-value schema asks for. */
export function pauseResponse(
  ask: Extract<PauseAsk, { kind: "form" }>,
  values: FormValues,
): unknown {
  if (ask.single) {
    const [field] = ask.fields;
    return field ? answerOf(field, values[field.name]) : undefined;
  }
  const answer: Record<string, unknown> = {};
  for (const field of ask.fields) {
    const value = answerOf(field, values[field.name]);
    if (value !== undefined) answer[field.name] = value;
  }
  return answer;
}

/** Where the whole answer is wrong and no one field is, this names it. */
export const WHOLE_ANSWER = "";

/**
 * What is wrong with the answer, by field, in the person's words, or nothing when it fits.
 *
 * Each field is checked first in words the person can act on ("Quarter is required."), then the
 * whole answer against the Bot's own schema with Zod, the validator the app already ships
 * (`z.fromJSONSchema`, no code compiled at run time, so it works under OpenBot Desktop's content
 * policy). The server checks the same schema again and refuses an answer that doesn't fit, so this
 * only saves the person a round trip.
 */
export function pauseProblems(
  pause: BotPause,
  ask: Extract<PauseAsk, { kind: "form" }>,
  values: FormValues,
): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const field of ask.fields) {
    const value = values[field.name];
    if (empty(value)) {
      if (field.required && field.control !== "check")
        problems[field.name] = `${field.label} is required.`;
      continue;
    }
    if (field.control === "number" || field.control === "integer") {
      const number = Number(value);
      if (!Number.isFinite(number)) problems[field.name] = "Enter a number.";
      else if (field.control === "integer" && !Number.isInteger(number))
        problems[field.name] = "Enter a whole number.";
      else if (field.min !== undefined && number < field.min)
        problems[field.name] = `Enter ${field.min} or more.`;
      else if (field.max !== undefined && number > field.max)
        problems[field.name] = `Enter ${field.max} or less.`;
    } else if (
      typeof value === "string" &&
      field.maxLength !== undefined &&
      value.trim().length > field.maxLength
    )
      problems[field.name] =
        `Use ${field.maxLength.toLocaleString()} characters or fewer.`;
  }
  if (Object.keys(problems).length > 0) return problems;
  const schema = answerSchema(pause);
  if (!schema) return problems;
  let check: z.ZodType;
  try {
    check = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    // A schema Zod can't read is still the server's to check.
    return problems;
  }
  const result = check.safeParse(pauseResponse(ask, values));
  if (result.success) return problems;
  for (const issue of result.error.issues) {
    const name = ask.single
      ? (ask.fields[0]?.name ?? WHOLE_ANSWER)
      : typeof issue.path[0] === "string"
        ? issue.path[0]
        : WHOLE_ANSWER;
    const known = ask.fields.some((field) => field.name === name);
    const key = known ? name : WHOLE_ANSWER;
    problems[key] ??= known
      ? "This doesn't fit what the Bot asked for."
      : "This answer doesn't fit what the Bot asked for.";
  }
  return problems;
}

/** The answer in one line, for the answered card: "Quarter: Q4 · Include drafts: No". */
export function answerSummary(
  ask: Extract<PauseAsk, { kind: "form" }>,
  values: FormValues,
): string {
  const said = (field: PauseField): string | undefined => {
    const value = values[field.name];
    if (field.control === "check") return value === true ? "Yes" : "No";
    if (empty(value)) return undefined;
    if (field.control === "choice")
      return field.options?.find((option) => option.key === value)?.label;
    if (field.control === "choices")
      return (field.options ?? [])
        .filter((option) => (value as string[]).includes(option.key))
        .map((option) => option.label)
        .join(", ");
    return String(value).trim();
  };
  if (ask.single) return said(ask.fields[0] as PauseField) ?? "";
  return ask.fields
    .flatMap((field) => {
      const value = said(field);
      return value === undefined ? [] : [`${field.label}: ${value}`];
    })
    .join(" · ");
}

/**
 * The answers a pause can be given on a card or a row, or null when it asks for an answer to fill
 * in, which is given on its card in the conversation.
 *
 * Past the time the Bot gave, only Deny. A tool call's pause offers what any tool's approval offers
 * (Allow for this conversation and Always allow where the policy allows them, I did it myself for a
 * hand-off). Anything else is a yes or no to this one question: Allow once and Deny, since no rule
 * can answer a question for the person.
 */
export function pauseChoices(
  request: Pick<ApprovalRequest, "interrupt" | "action">,
  standing: boolean,
  now = new Date(),
): ApprovalDecision[] | null {
  const pause = request.interrupt;
  if (!pause) return null;
  if (pauseExpired(pause, now)) return ["deny"];
  if (isToolCallPause(request)) {
    if (request.action.policy?.behaviour === "hand_off")
      return ["handled", "deny"];
    return standing
      ? ["allow_once", "allow_conversation", "allow_always", "deny"]
      : ["allow_once", "deny"];
  }
  const ask = pauseAsk(pause);
  if (ask.kind === "form") return null;
  if (ask.kind === "unreadable") return ["deny"];
  return ["allow_once", "deny"];
}

/**
 * A pause's heading, by the rule the server titles it with (`pausePhrase`): its title, then what it
 * asked, then "<Bot> paused to ask you". A tool call's with no title is the tool as its steps name it
 * ("Send report", "Create comment on Notion").
 */
export function pauseTitle(
  request: Pick<ApprovalRequest, "interrupt" | "action">,
  botName: string,
): string {
  const pause = request.interrupt;
  if (pause && isToolCallPause(request) && !pause.title?.trim()) {
    const named = readToolName(request.action.toolRef);
    return named.detail
      ? `${named.label} on ${connectorName(named.detail)}`
      : named.label;
  }
  return pausePhrase(pause, botName);
}

/**
 * What the Bot said under its heading: its description, and its message where the heading didn't
 * already say it. A tool call's message is left out: a harness words it for a terminal
 * (`Approve "shell"? Input: {...}`), and the card shows the call itself.
 */
export function pauseSaid(
  request: Pick<ApprovalRequest, "interrupt" | "action">,
  title: string,
): string[] {
  const pause = request.interrupt;
  if (!pause) return [];
  const lines: string[] = [];
  const message = pause.message?.trim();
  if (message && message !== title && !isToolCallPause(request))
    lines.push(message);
  const description = pause.description?.trim();
  if (description && description !== title && description !== message)
    lines.push(description);
  return lines;
}

/**
 * What a Bot sent with a pause that isn't about a tool call (the steps it proposes, the plan it
 * asks about), for the card's detail lines (`ActionDetails`): the server puts it on
 * `action.args.value` (an older LangGraph pause's value read from its JSON), masked and cut short,
 * in whatever shape the Bot sent. A value that isn't an object is shown under "Details", and a field
 * that only repeats the heading or a line the card already says is left out. Undefined when there is
 * nothing more to show, and for a tool call, whose arguments the card shows as any tool approval's.
 */
export function pauseArgs(
  request: Pick<ApprovalRequest, "interrupt" | "action">,
  title: string,
): Record<string, unknown> | undefined {
  if (!request.interrupt || isToolCallPause(request)) return;
  const held: unknown = request.action.args;
  const args: unknown =
    held && typeof held === "object" && !Array.isArray(held) && "value" in held
      ? held.value
      : held;
  if (args === undefined || args === null || args === "") return;
  if (typeof args !== "object" || Array.isArray(args)) return { details: args };
  const shown = new Set([title.trim(), ...pauseSaid(request, title)]);
  const rest = Object.fromEntries(
    Object.entries(args).filter(
      ([, value]) => !(typeof value === "string" && shown.has(value.trim())),
    ),
  );
  return Object.keys(rest).length > 0 ? rest : undefined;
}
