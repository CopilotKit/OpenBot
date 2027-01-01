/*
 * The words for what always asks and for the Ask before setting, shared by
 * onboarding and Settings → Approvals so the two never say different things.
 *
 * Each sentence is what the server does:
 * - Deleting, sending, sharing, posting and paying in an app or on a website ask with the switch
 *   off. Open by default: the person can allow each once, for a conversation, or always, unless the
 *   admin set that kind to ask every time.
 * - A password or other sign-in detail changed on a website is a hand-off: only the person has it.
 * - Ask before at Every change asks before every change that isn't a read, a Bot's own workspace
 *   included, unless a rule allows it.
 * - A Bot's own workspace (`computer_write_file`, `computer_run_command`) is left out of the safety
 *   asks, so deleting a file there asks only when Ask before, Auto-review or a rule says so.
 */

export const ALWAYS_ASKS =
  "Bots ask for your approval before deleting, sending, sharing, posting, or paying through your connectors or on websites. You can allow each one once, for a conversation, or always.";

/**
 * What asks with the switch off, said once on onboarding's Welcome, where the switch is offered: the
 * same rule as ALWAYS_ASKS in fewer words. Not "always": the person can allow each kind once, for a
 * conversation, or always. "In your apps or on websites" stays, because a Bot deleting a file in its
 * own workspace does not ask.
 */
export const ALWAYS_ASKS_SHORT =
  "Bots ask before they delete, send, share, post, or pay through your connectors or on websites.";

export const HANDED_TO_YOU =
  "Bots leave changing a password on a website for you to do yourself.";

/*
 * Which changes a Bot asks before, as Settings → Approvals, onboarding's preferences and the card a
 * Bot draws all name it: "Ask before: Risky changes / Every change" (AskBeforeRow). It was once a
 * switch called "Extra vigilant" on onboarding, and a person met one setting under two names.
 */
export {
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
  MODE_LABELS,
  MODE_TITLE,
  SKIP_APPROVALS_MEANS,
  SKIP_APPROVALS_STILL_ASKS,
  SKIP_APPROVALS_TITLE,
} from "@openbot/shared/approval-settings-words";

/*
 * Ask before sets what would ask; the approval mode decides who answers (the server,
 * approvals/auto-mode.ts `liftable`). FOUND IN TESTING (16 Dec 2026): "Choose Every change to
 * approve routine edits" read as if the person answers them, and with Auto on the safety check
 * does, so a tester read Auto as a way round Every change. So the row says who answers in each mode,
 * as Cowork's own table does ("Needs approval": asks in Manual; in Auto "runs without asking you,
 * unless an automated check flags the action", https://claude.com/docs/cowork/safety.md).
 */
export const ASK_BEFORE_DESCRIPTION =
  "Choose which changes need a go-ahead. Risky changes means deleting, sending, sharing, posting, and paying. Every change also asks about routine edits through connectors and on websites or files. Your approval mode decides who answers: you in Manual, OpenBot's safety check in Auto.";

/*
 * Onboarding's preferences offer Ask before as one switch, on for Every change: a setup step is no
 * place for the whole row's four sentences and a choice beside them (Guido, 22 Dec 2026). It keeps
 * the setting's own name, so it never comes back as a second name for it. It says "ask", not
 * "approve": with Auto on, the safety check answers (above).
 */
export const ASK_EVERY_CHANGE_TITLE = "Ask before every change";
export const ASK_EVERY_CHANGE_DESCRIPTION =
  "Bots ask before deleting, sending, sharing, posting and paying. Turn this on to have them ask before routine edits through connectors and on websites or files too.";

/*
 * Approval mode, as Claude Cowork and Claude Code name theirs: Manual asks on a card, Auto has a
 * safety check decide instead. What auto may decide is what the server lets it lift
 * (approvals/auto-mode.ts `liftable`): sending and posting, and the ordinary changes Ask before or
 * Auto-review would ask about. Deleting, sharing, paying, sign-in details, security settings, a
 * rule that asks and a tool set to Always ask come to the person in every mode.
 */
export const MODE_DESCRIPTION =
  "In Manual, Bots ask you. In Auto, OpenBot's safety check answers instead, for sending, posting, and routine edits. Deleting, sharing, paying, sign-in details, rules that ask, and tools set to Always ask still come to you.";

export const MODE_OFF = "An admin has turned off Auto, so your Bots ask you.";

/** Where to find it, on the screen where a person looks for a way to be asked less. */
export const SKIP_APPROVALS_WHERE =
  "To run without asking, choose Skip approvals in a conversation's message box, or on a Bot's Approvals page.";

export const SKIP_APPROVALS_OFF =
  "Your organization has Skip approvals turned off, so your Bots ask you. An admin can turn it on.";

/** In the message box's approvals menu, in Skip approvals' place where it can't be on. */
export const SKIP_APPROVALS_NOT_SHARED =
  "Skip approvals isn't available in a shared conversation.";
export const SKIP_APPROVALS_NOT_TASK =
  "Skip approvals isn't available in a task started from a check-in.";
export const SKIP_APPROVALS_NOT_HERE =
  "Skip approvals isn't available on this OpenBot yet.";
