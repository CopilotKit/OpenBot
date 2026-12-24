/**
 * Written by scripts/generate-mobile-shared.ts from shared/approval-settings-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The words for the person's own approval settings, as Settings → Approvals shows them: each row's
 * title and each choice's label. One source for every place a person reads them: the screen itself,
 * the cards a Bot draws when it reads or changes them (`get_my_settings`, `update_my_settings`), and
 * the server's approval card for that change, which builds its rows from these same words.
 *
 * FOUND ON STAGING (16 Dec 2026): the screen said "Ask before: Every change / Risky changes" while
 * the approval card and the Bot said "Extra vigilant On / Off", so a person could not tell they were
 * the same setting. A setting added to the Approvals screen gets its words here, never a copy.
 */

/** Which changes a Bot asks before: the `enabled` preference (true is Every change). */
export const ASK_BEFORE_TITLE = "Ask before";

export const ASK_BEFORE_LABELS = {
  risky: "Risky changes",
  every: "Every change",
} as const;

/** The `enabled` preference as the Ask before row shows it. */
export function askBeforeLabel(enabled: boolean): string {
  return ASK_BEFORE_LABELS[enabled ? "every" : "risky"];
}

/** OpenBot checks a risky step against the person's request and rules. */
export const AUTO_REVIEW_TITLE = "Auto-review";

/** Commands a Bot runs on the person's own computer, through OpenBot Desktop. */
export const HOST_COMMANDS_TITLE = "Commands on your computer";

export const HOST_COMMANDS_LABELS = {
  ask: "Ask every time",
  allow: "Always allow",
  never: "Never",
} as const;

/** Manual asks on a card; Auto has OpenBot's safety check decide. */
export const MODE_TITLE = "Approval mode";

export const MODE_LABELS = {
  manual: "Manual",
  auto: "Auto",
} as const;

/**
 * The third choice, for one conversation or one Bot: Bots there act without asking. Named in
 * OpenBot's own word, approvals, as Claude Cowork's "Skip all approvals" is; without "all", because
 * some things still ask.
 */
export const SKIP_APPROVALS_TITLE = "Skip approvals";

/** What turning it on means, said before it is on. */
export const SKIP_APPROVALS_MEANS =
  "Bots send, post, share, and change things without asking you, and nothing checks them first.";

/** What still asks while approvals are skipped (the server's rule, in one line). */
export const SKIP_APPROVALS_STILL_ASKS =
  "Deleting, paying, sign-in details, security settings, and anything set to always ask still ask you.";
