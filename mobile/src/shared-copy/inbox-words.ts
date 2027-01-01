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

/** The schedule and coverage words for the design that is on. */
export function checksWords(newDesign: boolean): ChecksWords {
  return newDesign ? CHECKS_WORDS : OLD_CHECKS_WORDS;
}
