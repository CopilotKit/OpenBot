/**
 * The rule a Bot keeps after a move, until the move is confirmed, reads on the phone's Custom rules as on the web app's
 * rule rows (../src/move-hold-rule.ts against app/src/components/approvals/rules.tsx): only where the server marks it
 * (`moveHold`), and in the web app's sentence.
 */
import { expect, test } from "bun:test";
import {
  isMoveHoldRule as webIsMoveHoldRule,
  MOVE_HOLD_RULE_TEXT as WEB_MOVE_HOLD_RULE_TEXT,
} from "../../app/src/components/approvals/rules";
import {
  isMoveHoldRule,
  MOVE_HOLD_RULE_TEXT,
  ruleDescription,
  ruleLabel,
} from "../src/move-hold-rule";

/** Rules as listApprovalRules sends them: the move rule, one the server doesn't mark, one from an older server. */
const MOVE = {
  id: "rule_move",
  botId: "bot_research",
  scope: "*",
  effect: "ask",
  moveHold: true,
};
const GMAIL = {
  id: "rule_gmail",
  botId: "bot_research",
  scope: "composio-gmail/*",
  effect: "ask",
  moveHold: false,
};
const OLDER: { id: string; moveHold?: boolean } = { id: "rule_older" };
const RULES = [MOVE, GMAIL, OLDER];

test("the move rule is told apart only where the server marks it", () => {
  for (const rule of RULES)
    expect(isMoveHoldRule(rule)).toBe(webIsMoveHoldRule(rule));
  expect(RULES.filter(isMoveHoldRule).map((rule) => rule.id)).toEqual([
    "rule_move",
  ]);
});

test("the move rule says the web app's sentence, in its row and to a screen reader", () => {
  expect(MOVE_HOLD_RULE_TEXT).toBe(WEB_MOVE_HOLD_RULE_TEXT);
  expect(ruleDescription(MOVE, "Ask before acting")).toBe(
    WEB_MOVE_HOLD_RULE_TEXT,
  );
  expect(ruleDescription(GMAIL, "Ask before acting")).toBe("Ask before acting");
  expect(ruleLabel(MOVE, "Any action", "Ask before acting")).toBe(
    `Any action, ${WEB_MOVE_HOLD_RULE_TEXT}`,
  );
});
