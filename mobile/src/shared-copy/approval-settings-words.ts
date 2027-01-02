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

/** The heading over a conversation's approval choices: they hold for this conversation alone. */
export const CONVERSATION_APPROVALS_TITLE = "Approvals in this conversation";

/** What each mode does, in one short line, under its name among a conversation's choices. */
export const MODE_SAYS_SHORT = {
  manual: "Ask before taking an action.",
  auto: "Check routine actions automatically.",
} as const;

/*
 * Skip approvals in one short line, among a conversation's choices. The new design's words say
 * "Simulate actions without asking", but nothing is simulated: the Bot really sends, posts and changes
 * things. Its own note says "Do not promise bypass of access or approval policy", so the line says
 * what happens, and keeps the design's promise of what still asks (SKIP_APPROVALS_STILL_ASKS).
 */
export const SKIP_APPROVALS_SAYS_SHORT =
  "Act without asking in this conversation. Sensitive changes still require approval.";

/** Why Skip approvals can't be on in a conversation, said in its place. */
export const SKIP_APPROVALS_OFF =
  "Your organization has Skip approvals turned off, so your Bots ask you. An admin can turn it on.";
export const SKIP_APPROVALS_NOT_SHARED =
  "Skip approvals isn't available in a shared conversation.";
export const SKIP_APPROVALS_NOT_TASK =
  "Skip approvals isn't available in a task started from a check-in.";
export const SKIP_APPROVALS_NOT_HERE =
  "Skip approvals isn't available on this OpenBot yet.";

/** A conversation's Skip approvals as the server reads it out (the API's ConversationSkipApprovals). */
export type ConversationSkipRead = {
  on: boolean;
  available: boolean;
  setBy?: string | null;
  unavailableReason?: string | null;
};

/**
 * A conversation's Skip approvals as every app offers it: the one rule the web's approvals menu, the
 * phone's message box and a Bot's settings read, so none offers what the server won't do.
 *
 * - `choose`: it can be turned on or off here; `on` is what the server last said, `forBot` when it is
 *   on through the person's setting for the Bot rather than the conversation's own.
 * - `unavailable`: it can't be on here; `why` says so in words. An OpenBot without it (no read) is
 *   said as such, and a reason an app doesn't know reads as the organization's (the API's own rule).
 */
export type ConversationSkipChoice =
  | { kind: "choose"; on: boolean; forBot: boolean }
  | { kind: "unavailable"; why: string };

export function conversationSkipChoice(
  read: ConversationSkipRead | null | undefined,
): ConversationSkipChoice {
  if (!read) return { kind: "unavailable", why: SKIP_APPROVALS_NOT_HERE };
  if (read.available)
    return { kind: "choose", on: read.on, forBot: read.setBy === "bot" };
  switch (read.unavailableReason) {
    case "shared":
      return { kind: "unavailable", why: SKIP_APPROVALS_NOT_SHARED };
    case "task":
      return { kind: "unavailable", why: SKIP_APPROVALS_NOT_TASK };
    default:
      return { kind: "unavailable", why: SKIP_APPROVALS_OFF };
  }
}

/**
 * Whether a Bot's own setting has it skip approvals, as a Bot's settings show its approvals: only
 * where the person may have it on for that Bot (the API's BotApprovalMode), so a Bot whose
 * organization turned it off never reads as skipping.
 */
export function botSkipsApprovals(
  read: { skipApprovals: boolean; available: boolean } | null | undefined,
): boolean {
  return read?.skipApprovals === true && read.available;
}
