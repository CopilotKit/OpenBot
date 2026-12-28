/**
 * Custom rules on the phone, with the organization's custom rules off: every rule is locked, except
 * the move rule, which whoever may change the Bot can still remove, and which says what it does on
 * its row. A server that doesn't mark the move rule (`moveHold`) changes nothing.
 */
import { expect, test } from "bun:test";
import type { BotViewerAccess } from "../src/api/generated/model";
import {
  MOVE_HOLD_RULE_TEXT,
  mayChangeBot,
  ruleChoices,
  ruleDescription,
} from "../src/move-hold-rule";

const ordinary = { id: "r-1" };
const second = { id: "r-2" };
const sameIdUnmarked = { id: "move-held-to-ask:owner-1:scout" };
const marked = { id: "move-held-to-ask:owner-1:scout", moveHold: true };
const LINE = "Ask before taking action";

test("with no rule marked, every rule offers what it did before, rules on or off", () => {
  for (const rule of [ordinary, second, sameIdUnmarked])
    for (const mayChange of [true, false]) {
      expect(ruleChoices(rule, { editable: true, mayChange })).toBe("all");
      expect(ruleChoices(rule, { editable: false, mayChange })).toBe("none");
      expect(ruleDescription(rule, LINE)).toBe(LINE);
    }
});

test("with custom rules off, only the marked move rule can be removed, among ordinary rules", () => {
  const rules = [ordinary, marked, second, sameIdUnmarked];
  expect(
    rules.map((rule) =>
      ruleChoices(rule, { editable: false, mayChange: true }),
    ),
  ).toEqual(["none", "remove", "none", "none"]);
  expect(rules.map((rule) => ruleDescription(rule, LINE))).toEqual([
    LINE,
    MOVE_HOLD_RULE_TEXT,
    LINE,
    LINE,
  ]);
  // With custom rules on it offers what any rule does.
  expect(ruleChoices(marked, { editable: true, mayChange: true })).toBe("all");
});

test("someone who may not change the Bot sees what the move rule does, and nothing to remove", () => {
  for (const editable of [true, false])
    expect(ruleChoices(marked, { editable, mayChange: false })).toBe("none");
  expect(ruleDescription(marked, LINE)).toBe(MOVE_HOLD_RULE_TEXT);
});

test("who may change the Bot is the server's word, Bot Admin's first", () => {
  expect(mayChangeBot(undefined)).toBe(false);
  expect(mayChangeBot({ canManage: true })).toBe(true);
  expect(mayChangeBot({ canManage: false })).toBe(false);
  const access = (canEdit: boolean): BotViewerAccess => ({
    role: "viewer",
    canEdit,
    canDelete: false,
    canShare: false,
    canManageAccess: false,
    canTransferOwnership: false,
    canSeeAudit: false,
  });
  expect(mayChangeBot({ canManage: true, viewerAccess: access(false) })).toBe(
    false,
  );
  expect(mayChangeBot({ canManage: false, viewerAccess: access(true) })).toBe(
    true,
  );
});
