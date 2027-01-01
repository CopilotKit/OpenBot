import type { ChecksWords } from "./checks-words";
import { OLD_CHECKS_WORDS as SHARED_OLD_CHECKS_WORDS } from "./shared-copy/old-design-words";
import { CHIEF_OF_STAFF_WHAT_IT_IS } from "./shared-copy/tool-name";

/**
 * THE OLD DESIGN'S OWN NAMES, kept word for word while the new design's switch exists (./redesign.ts), and deleted
 * with it. In the old design the Chief of Staff is a place of its own, with its own page and its own row, so it keeps
 * its name there. Nothing outside ./checks-words.ts reads this file: a screen asks `checksWords(on)` and gets these
 * only with the switch off. mobile/tests/inbox-words.test.ts lets this file alone say what the new design no longer
 * does.
 */
export const OLD_CHECKS_WORDS: ChecksWords = {
  title: "Chief of Staff",
  // With its default timing, from the one place every surface reads it (shared/chief-of-staff-schedule.ts).
  whatItIs: CHIEF_OF_STAFF_WHAT_IT_IS,
  // The web app's Chief of Staff page's own sentence (app/src/components/chief-of-staff/page-frame.tsx).
  whatItDoes:
    "On its schedule it has the Bots it covers look, drops what doesn't need you, and raises the rest in one place. The Bots that report to it look on its schedule, not their own. A Bot that reaches you directly keeps its own schedule and still tells you itself. It never acts for you: anything it suggests asks you first.",
  setUp: "Set up a Chief of Staff",
  // Where it reports and whose schedule it looks on: the web app's old words, from the one source both apps read.
  reportsTo: SHARED_OLD_CHECKS_WORDS.reportsTo,
  onSchedule: SHARED_OLD_CHECKS_WORDS.onSchedule,
  onScheduleInLine: SHARED_OLD_CHECKS_WORDS.onScheduleInLine,
  looksOnSchedule: SHARED_OLD_CHECKS_WORDS.looksOnSchedule,
  closedBy: "Your Chief of Staff",
  adminOff: "Your Chief of Staff can't run until they turn it back on.",
  personOff: "Turn it back on in Notifications for your Chief of Staff to run.",
  readsFrom:
    "Connect an account under Connectors in Account so your Chief of Staff can read from it.",
  decides:
    "How your Chief of Staff decides what needs you, and how it tells you. Every save is kept as a version.",
  instructionsRow: "How it decides what needs you",
};
