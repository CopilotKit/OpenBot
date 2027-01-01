/**
 * The rule a Bot keeps after a move until the move is confirmed, as Custom rules shows it: what it
 * says, and who may remove it. The same rules as the web app's rule rows
 * (app/src/components/approvals/rules.tsx). It imports nothing that needs a phone, so it can be tested.
 */
import type { Bot } from "./api/generated/model";

/** What the move rule's row says it does, in place of its behaviour. */
export const MOVE_HOLD_RULE_TEXT =
  "This Bot asks before every change and can't reach the web or apps until its move is confirmed or you remove this rule.";

/** Whether a rule is the move rule: only where the server says so (`moveHold`). */
export function isMoveHoldRule(rule: { moveHold?: boolean }): boolean {
  return rule.moveHold === true;
}

/** A rule row's description: the move rule's sentence, or the line any other rule shows. */
export function ruleDescription(
  rule: { moveHold?: boolean },
  line: string,
): string {
  return isMoveHoldRule(rule) ? MOVE_HOLD_RULE_TEXT : line;
}

/** A rule row's spoken label: its title, then the move rule's sentence or the rule's behaviour. */
export function ruleLabel(
  rule: { moveHold?: boolean },
  title: string,
  behaviour: string,
): string {
  return `${title}, ${ruleDescription(rule, behaviour)}`;
}

/**
 * Whether the person may change a Bot: Bot Admin's `viewerAccess.canEdit` where the server sends it,
 * else `canManage`, as the web app reads it (`canEditBot`). False until the Bot has loaded.
 */
export function mayChangeBot(
  bot: Pick<Bot, "canManage" | "viewerAccess"> | undefined,
): boolean {
  if (!bot) return false;
  return bot.viewerAccess ? bot.viewerAccess.canEdit : bot.canManage;
}

/**
 * What a rule's row offers: its behaviour and Remove (`all`), Remove alone (`remove`), or nothing
 * (`none`). With custom rules off a rule offers nothing. The move rule never offers its behaviour:
 * whoever may change the Bot can remove it, with custom rules on or off.
 */
export function ruleChoices(
  rule: { moveHold?: boolean },
  { editable, mayChange }: { editable: boolean; mayChange: boolean },
): "all" | "remove" | "none" {
  if (isMoveHoldRule(rule)) return mayChange ? "remove" : "none";
  return editable ? "all" : "none";
}
