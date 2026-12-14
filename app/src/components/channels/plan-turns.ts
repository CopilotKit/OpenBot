import {
  PLAN_SAVED,
  planAsHeld,
  readPlan,
  UPDATE_PLAN_TOOL,
} from "@openbot/shared/plan";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
import { isStartedForThePerson } from "@/lib/channels/live-check-in";
import type { VisibleChatItem } from "./chat-messages";
import { isPersons } from "./transcript-turns";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Whether a row is a Bot's plan (`update_plan`, shared/plan.ts). */
export function isPlanStep(item: {
  kind: string;
  toolCall?: { function: { name: string } };
}) {
  return (
    item.kind === "tool" && item.toolCall?.function.name === UPDATE_PLAN_TOOL
  );
}

/**
 * Where one job's plan ends and the next one's begins: where a turn starts (`isPersons`, as
 * `turnsOf` reads turns), and where a routine fires or a live check-in starts. Each is a run of its
 * own, so its plan is a checklist of its own, though no turn starts there. The person's answer to a question the Bot
 * asked starts nothing: the job carries on, and so does its plan.
 */
export function startsAPlan(item: VisibleChatItem): boolean {
  return (
    isPersons(item) ||
    // A turn nobody typed (Work on it, a routine that ran), opened by the app's own line.
    (item.kind === "activity" &&
      item.message.activityType === TURN_ORIGIN_ACTIVITY) ||
    (item.kind === "text" &&
      item.role === "user" &&
      isStartedForThePerson(item.text))
  );
}

/**
 * Whether a call's arguments are a whole plan. An update still arriving is JSON cut off part way:
 * drawn as it came, the checklist dropped to its first step and its done steps went back to not
 * started, on every update. Read as a conversation holds a plan (`planAsHeld`), so one sent while
 * plans could still mark a step failed is drawn as it was.
 */
function isWholePlan(args: string): boolean {
  try {
    return planAsHeld.safeParse(JSON.parse(args)).success;
  } catch {
    return false;
  }
}

/**
 * One plan per job: the first plan call keeps its place and shows the steps of the latest one.
 *
 * A Bot sends its whole plan on every update, so a long job holds five or six calls. Drawn each in
 * its place, the checklist moved down the conversation with every update and the old ones stayed
 * behind it. Drawn once, where the plan first appeared, it fills in where the person is already
 * looking, under the same row key, so nothing is torn down and drawn again.
 *
 * An update is taken once its arguments are a whole plan: until then the checklist keeps the last
 * one, so it never blanks or steps back while the next is written. An update the server refused (its
 * answer is not `PLAN_SAVED`) is passed over too. The job's first plan is drawn as it arrives, so the
 * list fills in a step at a time the first time. A job starts where `startsAPlan` says.
 */
export function latestPlanPerTurn(
  items: readonly VisibleChatItem[],
  /**
   * The last job is not over: its turn is running, or it was stopped. Only a job that is over, and
   * ended on the Bot's answer, has its open steps shown done (`tickedOnAnswer`).
   */
  lastJobOpen = true,
): VisibleChatItem[] {
  return tickedOnAnswer(onePlanPerJob(items), lastJobOpen);
}

/** Whether a step is still open: pending or in progress. */
const isOpen = (status: string) =>
  status === "pending" || status === "in_progress";

/**
 * The steps of a plan with every one still open (pending or in progress) shown done. A step the Bot
 * cancelled, or marked failed in a plan sent before failed was taken out, stays as it was sent.
 */
function allTicked(args: string): string | null {
  const steps = readPlan(args);
  if (!steps || steps.length === 0) return null;
  if (!steps.some((step) => isOpen(step.status))) return null;
  return JSON.stringify({
    steps: steps.map((step) => ({
      step: step.step,
      status: isOpen(step.status) ? "completed" : step.status,
    })),
  });
}

/** What may close a sentence after its mark: Markdown emphasis and code, brackets and quotes. */
const CLOSERS = /[\s*_`)\]"'”’»]+$/u;

/**
 * Whether the Bot's last words end on a question to the person, put in plain words rather than on a
 * question card: their last sentence ends with a question mark, past any Markdown, bracket or quote
 * that closes it. A turn that ends this way waits for the person's reply, so its job is not over.
 * Read the safe way round: a final answer that happens to end on a question keeps its plan as the
 * Bot left it, which is how every plan was drawn before the tick on the answer.
 */
export function asksInWords(text: string): boolean {
  const end = text.replace(CLOSERS, "");
  return end.endsWith("?") || end.endsWith("？");
}

/**
 * A JOB THAT ENDED ON THE BOT'S ANSWER SHOWS ITS PLAN DONE, WITHOUT THE BOT SPENDING A STEP ON IT.
 *
 * FOUND IN THE PARITY RUNS AGAINST CHATGPT (11 Dec 2026, GPT-6.1 Sol): 72 of the main thread's 511
 * model calls did nothing but update the plan, and 16 of them were the last tick, sent on its own
 * just before the answer. A step is a model call of its own, about two seconds before the model
 * writes a word, and the answer already says the job is done. So the checklist is ticked here, by
 * code, once the job is over and its last word is the Bot's: every step still pending or in progress
 * is drawn done, and a step the Bot cancelled (or marked failed, in an older plan) stays as it was.
 *
 * HERE, AND NOT AS A CALL THE SERVER ADDS AFTER THE ANSWER: a conversation that ends on a call and
 * its result reads as a turn not yet answered (`turnAnswered`, `endsOnStep` in
 * lib/copilot/carried-turn.ts), so a page would follow a run that is over or say the Bot stopped.
 * The plan is the calls' arguments and only this app draws it, so drawing it done is the tick, for
 * every Bot alike, on a reload and a replay too. A job stopped, failed or still running keeps the plan
 * as the Bot left it, and so does one waiting on the person: asked on a question card (the job ends on
 * that step) or in plain words (`asksInWords`).
 */
function tickedOnAnswer(
  items: VisibleChatItem[],
  lastJobOpen: boolean,
): VisibleChatItem[] {
  const out = [...items];
  /** The job's plan row, and whether its job is the last one (still open, maybe). */
  let planAt = -1;
  const close = (end: number, last: boolean) => {
    if (planAt === -1 || (last && lastJobOpen)) return;
    const ending = out[end - 1];
    if (end - 1 <= planAt || !ending) return;
    if (ending.kind !== "text" || ending.role !== "assistant") return;
    // A job waiting on the person's reply is not over, however its question was put.
    if (asksInWords(ending.text)) return;
    const plan = out[planAt] as ToolItem;
    const ticked = allTicked(plan.toolCall.function.arguments);
    if (!ticked) return;
    out[planAt] = {
      ...plan,
      toolCall: {
        ...plan.toolCall,
        function: { ...plan.toolCall.function, arguments: ticked },
      },
    };
  };
  for (const [index, item] of out.entries()) {
    if (startsAPlan(item)) {
      close(index, false);
      planAt = -1;
      continue;
    }
    if (planAt === -1 && item.kind === "tool" && isPlanStep(item))
      planAt = index;
  }
  close(out.length, true);
  return out;
}

function onePlanPerJob(items: readonly VisibleChatItem[]): VisibleChatItem[] {
  const out: VisibleChatItem[] = [];
  let firstAt = -1;
  for (const item of items) {
    if (startsAPlan(item)) {
      firstAt = -1;
      out.push(item);
      continue;
    }
    if (item.kind !== "tool" || !isPlanStep(item)) {
      out.push(item);
      continue;
    }
    if (firstAt === -1) {
      firstAt = out.length;
      out.push(item);
      continue;
    }
    if (item.result !== undefined && !item.result.includes(PLAN_SAVED))
      continue;
    if (!isWholePlan(item.toolCall.function.arguments)) continue;
    const { result: _earlier, ...first } = out[firstAt] as ToolItem;
    out[firstAt] = {
      ...first,
      toolCall: {
        ...first.toolCall,
        function: {
          ...first.toolCall.function,
          arguments: item.toolCall.function.arguments,
        },
      },
      ...(item.result === undefined ? {} : { result: item.result }),
    };
  }
  return out;
}
