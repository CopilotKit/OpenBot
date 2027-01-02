/**
 * Written by scripts/generate-mobile-shared.ts from shared/approval-rule-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What an approval rule does, in the words every app says it in: the web app's Approvals screen and its chat card, and
 * OpenBot Mobile's rules screen (through its generated copy, scripts/generate-mobile-shared.ts). One list, so no app
 * keeps a second copy of its own that drifts from this one.
 */

/** How a rule lets a Bot act on what it covers. */
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";

/** Each way a rule behaves, as a person reads it. */
export const BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: "Take action without asking",
  pre_approved: "Take action if pre-approved",
  ask: "Ask before taking action",
  hand_off: "Hand off to you",
};
