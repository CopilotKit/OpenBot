import { PLAN_SAVED, UPDATE_PLAN_TOOL } from "@openbot/shared/plan";
import type { VisibleChatItem } from "./chat-messages";
import { isPersonSentMessage } from "./transcript-turns";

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
 * One plan per turn: the first plan call keeps its place and shows the steps of the latest one.
 *
 * A Bot sends its whole plan on every update, so a long job holds five or six calls. Drawn each in
 * its place, the checklist moved down the conversation with every update and the old ones stayed
 * behind it. Drawn once, where the plan first appeared, it fills in where the person is already
 * looking, under the same row key, so nothing is torn down and drawn again.
 *
 * An update the server refused (its answer is not `PLAN_SAVED`) is passed over: the checklist keeps
 * the last plan that was taken. An update still arriving counts, so the list fills in as it is
 * written. A turn starts at what the person sent, as the rest of the transcript reads turns.
 */
export function latestPlanPerTurn(
  items: readonly VisibleChatItem[],
): VisibleChatItem[] {
  const out: VisibleChatItem[] = [];
  let firstAt = -1;
  for (const item of items) {
    if (
      item.kind === "attachments" ||
      (item.kind === "text" && isPersonSentMessage(item.role, item.text))
    ) {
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
