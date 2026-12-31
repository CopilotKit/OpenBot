/**
 * THE INBOX'S WORDS, in one place: every screen, list, rail and card of the new design that names
 * where something stands reads them from here (handoff: "Map needs_you to For review, being_handled
 * to In progress and done to Done today"). The API keeps its names (`needs_you`, `being_handled`,
 * `done`, `counts.needsYou`); only what a person reads changes. The old design's Needs you and Being
 * handled stay in its own files, behind the redesign switch (tests/no-needs-you-in-user-copy.test.ts).
 */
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
} as const;
