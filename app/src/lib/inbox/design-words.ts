import { useRedesign } from "@/lib/deployment/queries";
import { OLD_COORDINATOR_WORDS, OLD_TASKS_WORDS } from "./old-design-words";
import { INBOX_WORDS } from "./words";

/** Where things stand, as a card or screen both designs share names it. */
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
  /** A card's link to the list, and where it goes. */
  openLabel: string;
  openPath: string;
};

const NEW_LIST_WORDS: ListWords = {
  review: INBOX_WORDS.review,
  progress: INBOX_WORDS.progress,
  doneToday: INBOX_WORDS.doneToday,
  input: INBOX_WORDS.input,
  inputAnswered: "Needed your input",
  openLabel: "Open Inbox",
  openPath: "/inbox",
};

const OLD_LIST_WORDS: ListWords = {
  review: OLD_TASKS_WORDS.needsYou,
  progress: OLD_TASKS_WORDS.beingHandled,
  doneToday: INBOX_WORDS.done,
  input: OLD_TASKS_WORDS.needsYou,
  inputAnswered: OLD_TASKS_WORDS.neededYou,
  openLabel: OLD_TASKS_WORDS.openNeedsYou,
  openPath: "/bots",
};

/**
 * The list's words for a card or screen both designs share: the Inbox's where the new design is on
 * (For review, In progress, Needs your input), the Tasks list's where it is off.
 */
export function useListWords(): ListWords {
  return useRedesign() ? NEW_LIST_WORDS : OLD_LIST_WORDS;
}

/**
 * WHAT A BOT'S PROACTIVITY SAYS OF THE CHECKS ACROSS ITS BOTS. In OpenBot 1.5 the Chief of Staff
 * became the Inbox, and what it did across the Bots is Checks across Bots, under Settings →
 * Notifications (docs/proactivity.md, "Where the Chief of Staff went"). The API keeps its name
 * (`chiefOfStaff`, `updateChiefOfStaffCoverage`); a screen both designs share reads its words here.
 */
export const COORDINATOR_WORDS = {
  reportsTitle: "Checks across Bots",
  reportsMeans:
    "It tells your checks across Bots, which bring what's worth your review to your Inbox. It looks on their schedule.",
  directMeans:
    "It tells you itself, on its own schedule. Your checks across Bots don't include it.",
  reportsLine: "Your checks across Bots decide what to bring you.",
  directNoneLine: "It tells you itself. Checks across Bots aren't set up.",
  setUp: "Set up checks across Bots",
  noneBody:
    "Checks across Bots aren't set up. Set them up to have your Bots report to them.",
  raisedBy: "Raised to you by your checks across Bots",
  heldBy: "Held back by your checks across Bots",
  heldLook: "Your checks across Bots held back what they found.",
  heldFrom: "held back by your checks across Bots",
  raiseTitle: "Raise what your checks across Bots held back",
  raiseGoes:
    "It goes in your Inbox, under For review, and your checks across Bots learn you wanted it.",
  badge: "Runs your checks",
  roundCounts:
    "A check across your Bots counts once, with every Bot that looks in it.",
  openLabel: "Open Checks across Bots",
  openPath: "/settings/notifications/checks",
  reportsTo: "Reports to Checks across Bots",
  notIn: "Not in your checks across Bots",
  onSchedule: "On your checks across Bots' schedule",
  checksOnSchedule: "On your checks across Bots' schedule",
  looksOnSchedule:
    "Looks on your checks across Bots' schedule and tells you when something needs your attention.",
} as const;

export type CoordinatorWords = {
  [K in keyof typeof COORDINATOR_WORDS]: string;
};

/**
 * Whose schedule a Bot that reports to the checks across Bots looks on, for the plain functions that
 * say it (`scheduleLine`, `checkInWhen`, `lookingLine`): their callers pass `useCoordinatorWords()`.
 */
export type ScheduleWords = Pick<
  CoordinatorWords,
  "onSchedule" | "checksOnSchedule" | "looksOnSchedule"
>;

/** The words for the checks across Bots: the new design's where it is on, the old one's where not. */
export function useCoordinatorWords(): CoordinatorWords {
  return useRedesign() ? COORDINATOR_WORDS : OLD_COORDINATOR_WORDS;
}
