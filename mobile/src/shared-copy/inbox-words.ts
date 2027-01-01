/**
 * Written by scripts/generate-mobile-shared.ts from shared/inbox-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE INBOX'S WORDS, in one place for the web app and OpenBot Mobile (the phone reads them through
 * mobile/src/shared-copy/, written by scripts/generate-mobile-shared.ts). Every screen, list, rail and card of the
 * new design that names where something stands reads them from here (handoff: "Map needs_you to For review,
 * being_handled to In progress and done to Done today"), and so does every line that says a Bot looks on the
 * schedule of the checks across Bots, or reports to them. In OpenBot 1.5 the Chief of Staff became the Inbox, and
 * what it did across the Bots is Checks across Bots (docs/proactivity.md, "Where the Chief of Staff went"); the
 * server says the same (server/src/words/inbox-words.ts).
 *
 * The API keeps its names (`needs_you`, `being_handled`, `followsChiefOfStaff`, `route: "reports"`); only what a
 * person reads changes. The old design's words are in ./old-design-words.ts, behind the redesign switch
 * (tests/no-needs-you-in-user-copy.test.ts).
 */
import { OLD_CHECKS_WORDS, OLD_INBOX_WORDS } from "./old-design-words";

export const INBOX_WORDS = {
  /** needs_you: what waits on the person. Also the chat list's section of conversations waiting. */
  review: "For review",
  /** A request the person put off (S2's Later), under For review. */
  later: "Later",
  /** being_handled: what a Bot is working on. */
  progress: "In progress",
  /** done, on today's list: the tab and its section. */
  doneToday: "Done today",
  /** done, on an entry of any day (history, a card's row), whose day is said beside it. */
  done: "Done",
  /** dismissed: taken off review by the person. */
  dismissed: "Dismissed",
  /** The one signal on a row, or a Bot in the rail, for a current approval or question. */
  input: "Needs your input",
  /** The same, once the person has answered. */
  inputAnswered: "Needed your input",
} as const;

/**
 * A Bot the person can no longer use (unshared, or deleted), as the Inbox says its items left their list. The
 * server leaves those items out and names the Bot (`unavailable` on the first For review page, with its own
 * sentence saying why and who to ask); both designs and both apps say it in these words.
 */
export function offYourList(items: number, botName: string): string {
  return items === 1
    ? `1 item from ${botName} is off your list`
    : `${items} items from ${botName} are off your list`;
}

/**
 * What an entry asks of the person (`ask` on a Tasks-list entry), as its tag says it: on the old Tasks list's
 * badge, on manage_tasks_list's card, and on an Inbox row opened. A word a newer server sends says nothing.
 */
export const ASK_WORDS: Readonly<Record<string, string>> = {
  decision: "Decision",
  action: "Action",
  information: "For information",
  approval: "Approve",
  question: "Answer",
  review: "Review",
  input: "Give input",
  retry: "Try again",
};

/**
 * What an entry its Bot is handling is on (`waitingOn`), as In progress says it in place of the time, and the
 * old Tasks list said it. A word a newer server sends says nothing.
 */
export const WAITING_WORDS: Readonly<Record<string, string>> = {
  working: "Working on it",
  app: "Waiting on a connector",
  bot: "Waiting on another Bot",
  approval: "Finishing the rest, approval set aside",
};

/**
 * What a check across Bots pressed for on Inbox found, said when it ends and kept on Check now's title ("Check
 * now · No new findings"): as the design says it, naming the Bot when everything new came from one.
 */
export function checkFound(found: number, botName?: string | null): string {
  if (found <= 0) return "No new findings";
  if (found === 1)
    return botName ? `One new finding from ${botName}` : "One new finding";
  return botName
    ? `${found} new findings from ${botName}`
    : `${found} new findings`;
}

/** What Raise anyway says once what a check held back is on the person's list: in Inbox, under For review. */
export const RAISED_ANYWAY = "Added to Inbox";

/**
 * The Inbox's history, under Done today in both apps: everything done before today and everything dismissed, a page
 * at a time, forever (listTaskListHistory). Each part folds open by its title and folds shut by "Hide" and its title.
 */
export const HISTORY_WORDS = {
  /** What the person marked done on an earlier day (view done, less today's, which are the tab itself). */
  done: "Done before today",
  /** What the person dismissed from review, on any day (view dismissed). */
  dismissed: INBOX_WORDS.dismissed,
  /** An open part's title, to fold it shut. */
  hide: (title: string) => `Hide ${title.toLowerCase()}`,
  nothingDone: "Nothing done before today",
  nothingDismissed: "Nothing dismissed",
  /** A dismissed entry's way back to For review (restoreTaskListEntry). */
  restore: "Bring back to review",
  /** The next page. */
  more: "Load more",
  loading: "Loading…",
  /** A read of it that failed. */
  failed: "Couldn't load what came before.",
  /** On a server that doesn't keep the history: only what it still holds. */
  partialDone: "This OpenBot keeps finished tasks for 7 days.",
  partialDismissed: "This OpenBot lists only what a Bot raised and you hid.",
} as const;

/** What a Bot that reports to the checks across Bots says of their schedule, and of where it reports. */
export const CHECKS_WORDS = {
  /** A covered Bot's route `reports`, as its row and its Reports to choice say it. */
  reportsTo: "Reports to Checks across Bots",
  /** A Bot the checks don't cover. */
  notIn: "Not in your checks across Bots",
  /** How often it looks, while it follows their schedule (`followsChiefOfStaff`). */
  onSchedule: "On your checks across Bots' schedule",
  /** The same, inside a sentence. */
  onScheduleInLine: "on your checks across Bots' schedule",
  /** The same, as a Routines row says how often a check looks. */
  checksOnSchedule: "On your checks across Bots' schedule",
  /** Its Proactivity status line, while it is on and follows their schedule. */
  looksOnSchedule:
    "Looks on your checks across Bots' schedule and tells you when something needs your attention.",
} as const;

/** Where things stand, as a list, card or screen both designs share names it. */
export type ListWords = {
  /** needs_you */
  review: string;
  /** being_handled */
  progress: string;
  /** done, on today's list or a card of today's. */
  doneToday: string;
  /** A row or step waiting on the person's answer. */
  input: string;
  /** The same, once the person has answered. */
  inputAnswered: string;
  /**
   * The chip on a card that waits on the person's answer (a question, an approval, a Bot or skill a
   * Bot proposes, a Bot's call for help on its computer): the same one signal as a row's.
   */
  waiting: string;
};

export type ChecksWords = { [K in keyof typeof CHECKS_WORDS]: string };

/** The list's words for the design that is on: the Inbox's in the new design, the Tasks list's in the old. */
export function listWords(newDesign: boolean): ListWords {
  return newDesign
    ? {
        review: INBOX_WORDS.review,
        progress: INBOX_WORDS.progress,
        doneToday: INBOX_WORDS.doneToday,
        input: INBOX_WORDS.input,
        inputAnswered: INBOX_WORDS.inputAnswered,
        waiting: INBOX_WORDS.input,
      }
    : {
        review: OLD_INBOX_WORDS.needsYou,
        progress: OLD_INBOX_WORDS.beingHandled,
        doneToday: OLD_INBOX_WORDS.done,
        input: OLD_INBOX_WORDS.needsYou,
        inputAnswered: OLD_INBOX_WORDS.neededYou,
        waiting: OLD_INBOX_WORDS.waitingOnYou,
      };
}

/**
 * How many more wait on the person than a card names (a morning brief's foot): "3 more for review" in the new
 * design, "3 more need you" in the old.
 */
export function moreWaiting(count: number, newDesign: boolean): string {
  if (newDesign) return `${count} more for review`;
  return count === 1 ? "1 more needs you" : `${count} more need you`;
}

/** The schedule and coverage words for the design that is on. */
export function checksWords(newDesign: boolean): ChecksWords {
  return newDesign ? CHECKS_WORDS : OLD_CHECKS_WORDS;
}
