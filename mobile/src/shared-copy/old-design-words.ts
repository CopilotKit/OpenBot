/**
 * Written by scripts/generate-mobile-shared.ts from shared/old-design-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE OLD DESIGN'S WORDS, for a screen both designs share that shows them only while the redesign switch is off.
 * The web app and OpenBot Mobile read them from here (the phone through mobile/src/shared-copy/, written by
 * scripts/generate-mobile-shared.ts). They go with the switch, in 1.5. The new design's are in ./inbox-words.ts.
 * Exempt from tests/no-needs-you-in-user-copy.test.ts for that reason. Imports nothing, so the phone's copy is this
 * file word for word.
 */

/** The Tasks list's words: where something stands, before 1.5. */
export const OLD_INBOX_WORDS = {
  needsYou: "Needs you",
  beingHandled: "Being handled",
  done: "Done",
  neededYou: "Needed you",
  openNeedsYou: "Open Needs you",
  /** The chip on a card that waits on the person's answer. */
  waitingOnYou: "Waiting on you",
} as const;

/** What a Bot that reports to the Chief of Staff said of its schedule and of where it reports, before 1.5. */
export const OLD_CHECKS_WORDS = {
  reportsTo: "Reports to your Chief of Staff",
  notIn: "Your Chief of Staff doesn't hear from it",
  onSchedule: "On your Chief of Staff's schedule",
  onScheduleInLine: "on your Chief of Staff's schedule",
  checksOnSchedule: "Checks on your Chief of Staff's schedule",
  looksOnSchedule:
    "Looks on your Chief of Staff's schedule and tells you when something needs you.",
} as const;
