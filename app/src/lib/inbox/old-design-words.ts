/**
 * The old design's words, for a screen or card both designs share that shows them only while the
 * redesign switch is off. They go with the switch, in 1.5. The new design's are in ./words.ts and
 * ./design-words.ts. Exempt from tests/no-needs-you-in-user-copy.test.ts for that reason.
 */
export const OLD_TASKS_WORDS = {
  needsYou: "Needs you",
  beingHandled: "Being handled",
  neededYou: "Needed you",
  openNeedsYou: "Open Needs you",
} as const;

/** The Chief of Staff, as a Bot's proactivity named it before 1.5. */
export const OLD_COORDINATOR_WORDS = {
  reportsTitle: "Your Chief of Staff",
  reportsMeans:
    "It tells your Chief of Staff, which brings you what needs you with everything else. It looks on your Chief of Staff's schedule.",
  directMeans:
    "It tells you itself, on its own schedule, and your Chief of Staff doesn't hear from it.",
  reportsLine: "Your Chief of Staff decides what to bring you.",
  directNoneLine: "It tells you itself. You have no Chief of Staff yet.",
  setUp: "Set up a Chief of Staff",
  noneBody:
    "You have no Chief of Staff yet. Set one up to have your Bots report to it.",
  raisedBy: "Raised to you by your Chief of Staff",
  heldBy: "Held back by your Chief of Staff",
  heldLook: "Your Chief of Staff held back what it found.",
  heldFrom: "held back by your Chief of Staff",
  raiseTitle: "Raise what your Chief of Staff held back",
  raiseGoes:
    "It goes on your Needs you list, and your Chief of Staff learns you wanted it.",
  badge: "Chief of Staff",
  roundCounts:
    "A Chief of Staff's round counts once, with every Bot that looks in it.",
  openLabel: "Open Chief of Staff",
  openPath: "/settings/chief-of-staff",
  reportsTo: "Reports to your Chief of Staff",
  notIn: "Your Chief of Staff doesn't hear from it",
  onSchedule: "On your Chief of Staff's schedule",
  checksOnSchedule: "Checks on your Chief of Staff's schedule",
  looksOnSchedule:
    "Looks on your Chief of Staff's schedule and tells you when something needs you.",
} as const;
