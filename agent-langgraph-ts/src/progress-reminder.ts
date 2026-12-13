/**
 * A word now and then on a long job: the reminder this engine adds after a stretch of silent steps.
 *
 * The Bot's instructions already ask for a line every so often on a long job, and Claude's progress
 * updates are shown (progress-updates.ts). Measured live, that was not enough on this engine:
 * Claude Sonnet 5.5 wrote one line on a 30-step job. Anthropic's answer for a harness whose long
 * tool-calling turns still go quiet (Prompting Claude Sonnet 5.5, "User-facing progress updates",
 * https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#user-facing-progress-updates):
 * count consecutive tool-calling steps that send the person no text or progress update, and after
 * several in a row, for example five, append a one-turn reminder after the latest tool results,
 * as a system message, worded "The user hasn't heard from you in a while: say in a few words what
 * you're doing, then continue." Leave each reminder in place on later requests, so the prompt cache
 * and the model's preserved thinking stay intact, and do not keep sending them to a turn that stays
 * quiet, since frequent harness text after tool results reads as a possible prompt injection.
 *
 * WHAT THIS ENGINE DOES. A step that calls tools and says nothing is a silent step. After five in a
 * row, the next model call is sent the reminder right after the fifth step's results. One per silent
 * stretch: the count starts again only when the model says a line (or the person speaks), so a job
 * that stays quiet hears it once, and a short job never. Each run sends the whole thread, so the
 * reminders are worked out from it on every call, and land in the same places every time: nothing is
 * remembered between runs, and a reminder never moves once sent.
 *
 * THE PLAN KEPT CURRENT. A Bot that wrote a plan (update_plan) and then leaves it untouched for five
 * tool steps while a step is still open is reminded to tick it, by the same rule and in the same
 * form (shared/plan-reminder.ts). Where both reminders fall on the same results they are one note.
 *
 * The reminder is only in what the model is sent. The run's thread, its events and its snapshot do
 * not carry it, so the person never sees it, and nothing else in the model's history changes.
 *
 * FOR EVERY MODEL, in the form it takes: a system message where the provider places one mid-thread
 * (Claude models with mid-conversation system messages, OpenAI's own models), and otherwise a
 * message in the person's turn that says where it comes from (older Claude, Gemini, any other
 * model). A plan's engine is reached as a model of its own and makes its own calls, so it is not
 * sent one here. A Claude proxy that refuses a system message mid-thread is sent the other form, for
 * the life of the process.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  type AIMessage,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";
import { ChatOpenAI, ChatOpenAICompletions } from "@langchain/openai";
import {
  PLAN_REMINDER,
  type PlanReminderEntry,
  planReminderPlaces,
  remindersAt,
  UPDATE_PLAN_TOOL,
} from "../../shared/plan-reminder.ts";
import { links, providerWords, statusOf } from "./errors.ts";
import { PlanHarnessChatModel } from "./plan-model.ts";

/** Silent tool steps in a row before the reminder, as Anthropic's example gives it. */
export const SILENT_STEPS = 5;

/**
 * Anthropic's wording, for the person rather than "the user", with the one case where no line is
 * wanted: a run nobody is watching is told to write none while it works.
 */
export const REMINDER =
  "The person hasn't heard from you in a while: say in a few words what you're doing, then continue. If your instructions say nobody is watching this run, just continue.";

/** The same words in the person's turn, said to be the app's and not theirs. */
const IN_TURN =
  "(A note from the app running this conversation, not a message from the person.) ";

export const REMINDER_IN_TURN = `${IN_TURN}${REMINDER}`;

export type ReminderForm = "system" | "turn";

/**
 * The Claude models that take a system message mid-conversation, as Anthropic lists them: Fable 5,
 * 5.1 and 5.2, Mythos 5, 5.1 and 5.2, Opus 5.5, Opus 5, Opus 4.8, Sonnet 5.5 and Haiku 5.5 (not
 * Sonnet 5). Matched as progress-updates.ts matches its list: after a prefix, in a dotted spelling,
 * with a date after it, never a later minor version.
 */
const TAKES_SYSTEM =
  /(?:^|[^a-z0-9])claude-(?:fable-5(?:-[12])?|mythos-5(?:-[12])?|opus-5(?:-5)?|opus-4-8|sonnet-5-5|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

/** OpenAI's own models, which take a system or developer message anywhere in the thread. */
const OPENAI_MODEL = /^(?:openai[:/])?(?:gpt-|chatgpt-|codex-|o\d)/;

function idOf(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, "$1-$2");
}

/** The Claude addresses that refused a system message mid-thread, for the life of the process. */
const systemRefused = new Set<string>();

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

/** How this model is sent the reminder, or undefined where it is not sent one. */
export function reminderForm(model: BaseChatModel): ReminderForm | undefined {
  if (model instanceof PlanHarnessChatModel) return undefined;
  if (model instanceof ChatAnthropic)
    return TAKES_SYSTEM.test(idOf(model.model)) &&
      !systemRefused.has(addressOf(model))
      ? "system"
      : "turn";
  if (model instanceof ChatOpenAI || model instanceof ChatOpenAICompletions)
    return OPENAI_MODEL.test(model.model.trim().toLowerCase())
      ? "system"
      : "turn";
  return "turn";
}

/**
 * A Claude proxy that does not take a system message mid-thread: a 4xx naming the system role. Read
 * only for a request that carried one.
 */
export function refusesSystemReminder(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    const words = `${providerWords(link)} ${String(link.message ?? "")}`;
    return status !== undefined && status < 500 && /\bsystem\b/i.test(words);
  });
}

/** Send this model, and every later one at its address, the reminder in the person's turn. */
export function stopSystemReminders(model: BaseChatModel): void {
  if (model instanceof ChatAnthropic) systemRefused.add(addressOf(model));
}

/**
 * Where the reminders go: the index of each message a reminder follows, the last result of the step
 * that ended a silent stretch. `said` tells whether a step said a line to the person.
 */
export function reminderPlaces(
  messages: readonly BaseMessage[],
  said: (message: AIMessage) => boolean,
): number[] {
  const places: number[] = [];
  let silent = 0;
  let reminded = false;
  /** The step whose results end with a reminder, once they are all in. */
  let due = false;
  for (const [index, message] of messages.entries()) {
    const type = message.getType();
    if (due && type !== "tool") {
      // Never between the results and the person's own next words: their turn starts again anyway.
      if (type !== "human") places.push(index - 1);
      due = false;
    }
    if (type === "human") {
      silent = 0;
      reminded = false;
      continue;
    }
    if (type !== "ai") continue;
    const ai = message as AIMessage;
    if (said(ai)) {
      silent = 0;
      reminded = false;
      continue;
    }
    if (!ai.tool_calls?.length) continue;
    silent += 1;
    if (silent >= SILENT_STEPS && !reminded) {
      due = true;
      reminded = true;
    }
  }
  // The latest results: the call about to be made is the first one sent the reminder.
  if (due && messages.at(-1)?.getType() === "tool")
    places.push(messages.length - 1);
  return places;
}

function reminder(form: ReminderForm, text: string): BaseMessage {
  return form === "system"
    ? new SystemMessage({ content: text })
    : new HumanMessage({ content: `${IN_TURN}${text}` });
}

/** The run's thread as the plan reminder reads it (shared/plan-reminder.ts). */
function planEntries(messages: readonly BaseMessage[]): PlanReminderEntry[] {
  return messages.map((message): PlanReminderEntry => {
    const type = message.getType();
    if (type === "human") return { kind: "person" };
    if (type === "tool") return { kind: "result" };
    if (type !== "ai") return { kind: "other" };
    const calls = (message as AIMessage).tool_calls ?? [];
    return {
      kind: "model",
      calls: calls.length > 0,
      plans: calls
        .filter((call) => call.name === UPDATE_PLAN_TOOL)
        .map((call) => call.args),
    };
  });
}

/**
 * Every reminder the run's thread has earned, by the index of the message it follows: a line now
 * and then (`reminderPlaces`), and the plan kept current (shared/plan-reminder.ts). Both on the same
 * results are one note.
 */
export function remindersFor(
  messages: readonly BaseMessage[],
  said: (message: AIMessage) => boolean,
): Map<number, string> {
  return remindersAt([
    { places: reminderPlaces(messages, said), text: REMINDER },
    { places: planReminderPlaces(planEntries(messages)), text: PLAN_REMINDER },
  ]);
}

/**
 * What one model call is sent: `sent` (the thread as cleared for room, message for message the same
 * as the run's own thread) with each reminder after its place in it.
 */
export function withReminders(
  sent: readonly BaseMessage[],
  at: ReadonlyMap<number, string>,
  form: ReminderForm,
): BaseMessage[] {
  if (at.size === 0) return [...sent];
  return sent.flatMap((message, index) => {
    const text = at.get(index);
    return text === undefined ? [message] : [message, reminder(form, text)];
  });
}
