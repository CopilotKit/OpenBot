import type { ProactivitySubpage } from "./in-panel";

/**
 * The title and the line under it of each page a Bot's Proactivity opens, in both designs: today's
 * pages (`routes/_authed/_app/bots.$agentId.proactivity_.*.tsx`) and the side panel's
 * (components/planning/proactivity-pages.tsx). A focus's page is titled with what it watches.
 */
export const PROACTIVITY_PAGE_WORDS: Record<
  Exclude<ProactivitySubpage, "focus">,
  { title: string; description: string }
> = {
  reportsTo: {
    title: "Reports to",
    description: "Choose who this Bot tells when something needs you.",
  },
  schedule: {
    title: "Schedule",
    description:
      "Choose how often this Bot looks. Events in When it looks wake it in between.",
  },
  addFocus: {
    title: "Add focus",
    description:
      "Tell this Bot one more thing to watch. It tells you when something there needs you.",
  },
  addEvent: {
    title: "Add event",
    description:
      "Choose an event from a connector to wake this Bot between its scheduled checks.",
  },
  learned: {
    title: "What it has learned",
    description:
      "It reads this every time it looks. Change anything that's wrong, one point a line.",
  },
};

/** A focus's page in the side panel, as the design titles it. */
export const FOCUS_PAGE_TITLE = "Proactive check";
