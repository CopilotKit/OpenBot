import {
  PLAN_SAVED,
  planAsHeld,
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
): VisibleChatItem[] {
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
