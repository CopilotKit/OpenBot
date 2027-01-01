import { OLD_CHECKS_WORDS } from "./old-design-words";
import { CHECKS_WORDS } from "./shared-copy/inbox-words";

/**
 * What the Chief of Staff did across Bots is Checks across Bots in the new design (Settings → Notifications → Checks
 * across Bots), and the Inbox is the one list of what Bots bring the person. The API, its routes and the tool
 * (`manage_chief_of_staff`) keep their names; only what a person reads changed.
 *
 * One place for every word of it that differs between the designs: a screen asks `checksWords(on)`, with `on` from
 * `useRedesign()`, and never writes either name itself. The new design's words are the web app's where it says them
 * (Settings → Notifications → Checks across Bots).
 */
export type ChecksWords = {
  /** Its page's title, its row in Notifications and the row on its Bot's page. */
  title: string;
  /** What it is, at the top of its page, and under its row in Notifications while there is none yet. */
  whatItIs: string;
  /** How it works, under what it is. */
  whatItDoes: string;
  /** Its row in Notifications while there is none yet. */
  setUp: string;
  /** Where a covered Bot's findings go, as the route's choice says it. */
  reportsTo: string;
  /** A covered Bot's Proactivity, looking on the shared schedule: as a row's title. */
  onSchedule: string;
  /** The same, inside a sentence. */
  onScheduleInLine: string;
  /** A covered Bot's Proactivity status, while it is on and looks on the shared schedule. */
  looksOnSchedule: string;
  /** Who closed a Bot's finding, before when and how. */
  closedBy: string;
  /** Under "Your admin turned off proactivity for you." */
  adminOff: string;
  /** Under "You turned off proactivity." */
  personOff: string;
  /** With no account connected to read from. */
  readsFrom: string;
  /** The first line of its instructions. */
  decides: string;
  /** Its instructions' row, before they are read. */
  instructionsRow: string;
};

export const CHECKS_ACROSS_BOTS = "Checks across Bots";

export const NEW_CHECKS_WORDS: ChecksWords = {
  title: CHECKS_ACROSS_BOTS,
  // The web app's Checks across Bots page: its description, and the line at its foot.
  whatItIs: "Choose when your Bots are checked together and what is included.",
  whatItDoes: "Checks can read and suggest. You decide whether to act.",
  setUp: "Set up checks across Bots",
  // Where it reports and whose schedule it looks on: the web app's words, from the one source both apps read.
  reportsTo: CHECKS_WORDS.reportsTo,
  onSchedule: CHECKS_WORDS.onSchedule,
  onScheduleInLine: CHECKS_WORDS.onScheduleInLine,
  looksOnSchedule: CHECKS_WORDS.looksOnSchedule,
  closedBy: CHECKS_ACROSS_BOTS,
  adminOff: "Checks across Bots can't run until they turn it back on.",
  personOff: "Turn it back on in Notifications for checks across Bots to run.",
  // The web app's Connectors to read says "Connect an account to let these checks read from it."
  readsFrom:
    "Connect an account under Connectors in Account to let these checks read from it.",
  // The web app's What matters to you.
  decides:
    "For private checks across your Bots. These instructions don't change how individual Bots reply. Every save is kept as a version.",
  instructionsRow: "How it decides what's for review",
};

/**
 * The parts of Checks across Bots in the new design, in the order the handoff's phone draws them
 * (check-settings-phone): the schedule, what is checked, then what the checks did. No part picks which Bot runs them.
 */
export const CHECKS_PARTS = {
  schedule: "Schedule",
  frequency: "Check frequency",
  whatToCheck: "What to check",
  bots: "Bots to include",
  connections: "Connections to read",
  instructions: "What matters to you",
  instructionsLine: "Private instructions and previous versions.",
  recent: "Recent checks",
  heldBack: "Held back",
} as const;

/** The parts of Checks across Bots that open on a screen of their own, from its summary rows (`?part=`). */
export type ChecksPart = "bots" | "connections" | "recent" | "held";

export const CHECKS_PART_TITLES: Record<ChecksPart, string> = {
  bots: CHECKS_PARTS.bots,
  connections: CHECKS_PARTS.connections,
  recent: CHECKS_PARTS.recent,
  held: CHECKS_PARTS.heldBack,
};

/** The part a link asks for, or null for the summary: anything else opens the summary. */
export function checksPart(asked: string | undefined): ChecksPart | null {
  return asked && Object.hasOwn(CHECKS_PART_TITLES, asked)
    ? (asked as ChecksPart)
    : null;
}

/** The words for the design the person is offered: the new design's with the switch on, today's with it off. */
export function checksWords(on: boolean): ChecksWords {
  return on ? NEW_CHECKS_WORDS : OLD_CHECKS_WORDS;
}
