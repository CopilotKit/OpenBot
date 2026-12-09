/**
 * A word now and then on a long job: the reminder this Bot adds after a stretch of silent steps.
 *
 * The Bot's instructions already ask for a line every so often on a long job. Measured live, that
 * was not enough on this Bot: Claude Sonnet 5.5 wrote one line, at the start, on a 30-step job.
 * Anthropic's answer for a harness whose long tool-calling turns still go quiet (Prompting Claude
 * Sonnet 5.5, "User-facing progress updates",
 * https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
 * count consecutive tool-calling steps that send the person no text or progress update, and after
 * several in a row, for example five, append a one-turn reminder after the latest tool results, as
 * a system message. Leave each reminder in place on later requests, so the prompt cache and the
 * model's preserved thinking stay intact, and do not keep sending them to a turn that stays quiet,
 * since frequent harness text after tool results reads as a possible prompt injection.
 *
 * THE RULE, the same as every other engine's (agent-langgraph-ts/src/progress-reminder.ts). A step
 * that calls tools and says nothing is a silent step. After five in a row, the next model call is
 * sent the reminder right after the fifth step's results. One per silent stretch: the count starts
 * again only when the model says a line or the person speaks, so a job that stays quiet hears it
 * once, and a short job never.
 *
 * THE PLAN KEPT CURRENT. A Bot that wrote a plan (update_plan) and then leaves it untouched for five
 * tool steps while a step is still open is reminded to tick it, by the same rule and in the same
 * form (shared/plan-reminder.ts). Where both reminders fall on the same results they are one note.
 *
 * WHERE. Mastra's `processLLMRequest`, which sees the prompt one model call is about to send and
 * changes only that call: nothing is written to the message list, so the run's events, the thread
 * the person sees and anything stored never carry the reminder. Each run carries the whole thread,
 * so the places are worked out from the prompt on every call and land in the same place every time.
 *
 * FOR EVERY MODEL, in the form it takes: a system message where the provider places one mid-thread
 * (Claude models with mid-conversation system messages, OpenAI's own models on OpenAI's Responses
 * API), and otherwise a message in the person's turn that says where it comes from. A Claude
 * endpoint that refuses a system message mid-thread (a proxy in front of Claude) is asked again with
 * the other form, and sent that form for the life of the process.
 */
import type {
  ProcessAPIErrorArgs,
  ProcessLLMRequestArgs,
  Processor,
} from "@mastra/core/processors";
import {
  PLAN_REMINDER,
  type PlanReminderEntry,
  planReminderPlaces,
  remindersAt,
  UPDATE_PLAN_TOOL,
} from "../../../shared/plan-reminder";

/** Silent tool steps in a row before the reminder, as Anthropic's example gives it. */
export const SILENT_STEPS = 5;

/**
 * Anthropic's wording, for the person rather than "the user", with the one case where no line is
 * wanted: a run nobody is watching is told to write none while it works.
 */
export const REMINDER =
  "The person hasn't heard from you in a while: say in a few words what you're doing, then continue. If your instructions say nobody is watching this run, just continue.";

const IN_TURN =
  "(A note from the app running this conversation, not a message from the person.) ";

/** The same words in the person's turn, said to be the app's and not theirs. */
export const REMINDER_IN_TURN = `${IN_TURN}${REMINDER}`;

export type ReminderForm = "system" | "turn";

type Prompt = ProcessLLMRequestArgs["prompt"];
type PromptMessage = Prompt[number];
type Model = ProcessLLMRequestArgs["model"];

/** What each message of a prompt is, for the rule. */
type Kind = "person" | "result" | "said" | "silent" | "quiet" | "other";

/**
 * The Claude models that take a system message mid-conversation, as Anthropic lists them: Fable 5,
 * 5.1 and 5.2, Mythos 5, 5.1 and 5.2, Opus 5.5, Opus 5, Opus 4.8, Sonnet 5.5 and Haiku 5.5 (not
 * Sonnet 5). After a prefix, in a dotted spelling, with a date after it, never a later minor version.
 */
const TAKES_SYSTEM =
  /(?:^|[^a-z0-9])claude-(?:fable-5(?:-[12])?|mythos-5(?:-[12])?|opus-5(?:-5)?|opus-4-8|sonnet-5-5|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

/** OpenAI's own models, which take a system or developer message anywhere in the thread. */
const OPENAI_MODEL = /^(?:gpt-|chatgpt-|codex-|o\d)/;

function idOf(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, "$1-$2");
}

/** Whether a Claude endpoint has refused a system message mid-thread, for the life of the process. */
let claudeRefusedSystem = false;

/**
 * How this model is sent the reminder. Only OpenAI's own Responses API is taken as OpenAI's: an
 * OpenAI-compatible endpoint is reached on Chat Completions (see `buildModel` in index.ts), and what
 * it does with a system message mid-thread is its own.
 */
export function reminderForm(model: Model): ReminderForm {
  const provider = String(model.provider ?? "").toLowerCase();
  const id = String(model.modelId ?? "");
  if (provider.startsWith("anthropic"))
    return TAKES_SYSTEM.test(idOf(id)) && !claudeRefusedSystem
      ? "system"
      : "turn";
  if (provider === "openai.responses")
    return OPENAI_MODEL.test(id.trim().toLowerCase()) ? "system" : "turn";
  return "turn";
}

function kindOf(message: PromptMessage): Kind {
  if (message.role === "user") return "person";
  if (message.role === "tool") return "result";
  if (message.role !== "assistant") return "other";
  const parts = message.content;
  if (parts.some((part) => part.type === "text" && part.text.trim()))
    return "said";
  return parts.some((part) => part.type === "tool-call") ? "silent" : "quiet";
}

const MODEL_KINDS = new Set<Kind>(["said", "silent", "quiet"]);

/**
 * Where the reminders go: the index of each message a reminder follows, the last result of the step
 * that ended a silent stretch. Messages of the model's in a row are one step, which said a line if
 * any of them did. Never between results and the person's own next words.
 */
export function reminderPlaces(kinds: readonly Kind[]): number[] {
  const units: { kind: Kind; last: number }[] = [];
  for (const [index, kind] of kinds.entries()) {
    const previous = units.at(-1);
    if (previous && MODEL_KINDS.has(kind) && MODEL_KINDS.has(previous.kind)) {
      previous.kind =
        previous.kind === "said" || kind === "said"
          ? "said"
          : previous.kind === "silent" || kind === "silent"
            ? "silent"
            : "quiet";
      previous.last = index;
    } else units.push({ kind, last: index });
  }
  const places: number[] = [];
  let silent = 0;
  let reminded = false;
  /** The step whose results end with a reminder, once they are all in. */
  let due = false;
  for (const [position, { kind }] of units.entries()) {
    if (due && kind !== "result") {
      // Never between the results and the person's own next words: their turn starts again. And
      // only after results: a step whose calls were never answered gets none.
      const before = units[position - 1];
      if (kind !== "person" && before?.kind === "result")
        places.push(before.last);
      due = false;
    }
    if (kind === "person" || kind === "said") {
      silent = 0;
      reminded = false;
      continue;
    }
    if (kind !== "silent") continue;
    silent += 1;
    if (silent >= SILENT_STEPS && !reminded) {
      due = true;
      reminded = true;
    }
  }
  // The latest results: the call about to be made is the first one sent the reminder.
  const latest = units.at(-1);
  if (due && latest?.kind === "result") places.push(latest.last);
  return places;
}

function reminder(form: ReminderForm, text: string): PromptMessage {
  return form === "system"
    ? { role: "system", content: text }
    : { role: "user", content: [{ type: "text", text: `${IN_TURN}${text}` }] };
}

/** The prompt as the plan reminder reads it (shared/plan-reminder.ts). */
function planEntryOf(message: PromptMessage): PlanReminderEntry {
  if (message.role === "user") return { kind: "person" };
  if (message.role === "tool") return { kind: "result" };
  if (message.role !== "assistant") return { kind: "other" };
  const calls = message.content.filter((part) => part.type === "tool-call");
  return {
    kind: "model",
    calls: calls.length > 0,
    plans: calls
      .filter((call) => call.toolName === UPDATE_PLAN_TOOL)
      .map((call) => (call as { input?: unknown }).input),
  };
}

/**
 * The prompt one model call sends, with each reminder after its place: a line now and then, and the
 * plan kept current (shared/plan-reminder.ts), one note where both fall on the same results.
 */
export function withReminders(prompt: Prompt, form: ReminderForm): Prompt {
  const at = remindersAt([
    { places: reminderPlaces(prompt.map(kindOf)), text: REMINDER },
    {
      places: planReminderPlaces(prompt.map(planEntryOf)),
      text: PLAN_REMINDER,
    },
  ]);
  if (at.size === 0) return prompt;
  return prompt.flatMap((message, index) => {
    const text = at.get(index);
    return text === undefined ? [message] : [message, reminder(form, text)];
  });
}

/** A 4xx from the provider that names the system role: a system message it does not take. */
export function refusesSystemReminder(error: unknown): boolean {
  for (
    let link: unknown = error, depth = 0;
    link && typeof link === "object" && depth < 5;
    link = (link as { cause?: unknown }).cause, depth += 1
  ) {
    const { statusCode, status, message, responseBody } = link as Record<
      string,
      unknown
    >;
    const code = Number(statusCode ?? status);
    const words = `${String(message ?? "")} ${String(responseBody ?? "")}`;
    if (code >= 400 && code < 500 && /\bsystem\b/i.test(words)) return true;
  }
  return false;
}

const SENT_SYSTEM = "sentSystemReminder";

/** The processor: on the model call (`processLLMRequest`), and on its refusal (`processAPIError`). */
export const progressReminder: Processor<"progress-reminder"> = {
  id: "progress-reminder",
  processLLMRequest({ prompt, model, state }: ProcessLLMRequestArgs) {
    const form = reminderForm(model);
    const sent = withReminders(prompt, form);
    state[SENT_SYSTEM] = sent !== prompt && form === "system";
    return sent === prompt ? undefined : { prompt: sent };
  },
  processAPIError({ error, state }: ProcessAPIErrorArgs) {
    if (!state[SENT_SYSTEM] || !refusesSystemReminder(error)) return;
    claudeRefusedSystem = true;
    state[SENT_SYSTEM] = false;
    return { retry: true };
  },
};
