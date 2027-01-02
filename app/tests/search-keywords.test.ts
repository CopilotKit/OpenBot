import { expect, test } from "bun:test";
import { SEARCH_KEYWORDS } from "@/components/navigation/search-keywords";
import { isNavigationLink, NAVIGATION } from "@/lib/navigation";
import { actionMatches } from "@/lib/search/match";

/**
 * Every search entry the app has answers to every word the design's search gives it (the design's
 * `commandLinks`: each entry's name, then its other words, matched as the menu matches them).
 *
 * FOUND ON STAGING (1.5): "brief" and "morning brief" found nothing, where the design opens Inbox,
 * because the app's Inbox entry had dropped the design's last words. Each row here is the design's
 * words as it writes them, so a word dropped from an entry goes red.
 *
 * The design entries the app has no search entry for are left out, not added (Proactive checks, OpenBot
 * home, Projects, Billing, Notifications, Approvals and the rest of Settings' pages); so are Skills and
 * Memory, which the design gives no other words.
 */

const page = (id: string) => {
  const item = NAVIGATION.filter(isNavigationLink).find((one) => one.id === id);
  if (!item) throw new Error(`no page ${id} in the navigation`);
  return { label: item.label, aliases: item.searchAliases };
};

/** [the app's entry, the design's words for it as the design writes them, split into its phrases]. */
const DESIGN: [
  string,
  { label: string; aliases?: readonly string[] },
  string,
  string[],
][] = [
  [
    "chat",
    { label: "Chat with Helper", aliases: SEARCH_KEYWORDS.chat },
    "conversation coordinator main",
    ["conversation", "coordinator", "main"],
  ],
  [
    "new",
    { label: "New Subthread", aliases: SEARCH_KEYWORDS.new },
    "new chat new thread subthread",
    ["new chat", "new thread", "subthread"],
  ],
  [
    "inbox",
    { label: "Inbox", aliases: SEARCH_KEYWORDS.inbox },
    "needs you approvals all tasks todo to-do to-dos todos morning brief",
    [
      "needs you",
      "approvals",
      "all tasks",
      "todo",
      "to-do",
      "to-dos",
      "todos",
      "morning brief",
    ],
  ],
  [
    "routines",
    { label: "All routines", aliases: SEARCH_KEYWORDS.routines },
    "schedule scheduled jobs",
    ["schedule", "scheduled jobs"],
  ],
  [
    "bots",
    { label: "Explore Bots", aliases: SEARCH_KEYWORDS.bots },
    "bot list",
    ["bot list"],
  ],
  [
    "settings",
    { label: "Global settings", aliases: SEARCH_KEYWORDS.settings },
    "account preferences",
    ["account", "preferences"],
  ],
  [
    "tasks",
    { label: "Helper tasks", aliases: SEARCH_KEYWORDS.tasks },
    "to-dos todo",
    ["to-dos", "todo"],
  ],
  [
    "bot-routines",
    { label: "Helper routines", aliases: SEARCH_KEYWORDS["bot-routines"] },
    "schedule",
    ["schedule"],
  ],
  [
    "goals",
    { label: "Goals", aliases: SEARCH_KEYWORDS.goals },
    "outcome",
    ["outcome"],
  ],
  [
    "report-a-bug",
    { label: "Report a bug", aliases: SEARCH_KEYWORDS["report-a-bug"] },
    "feedback help problem",
    ["feedback", "help", "problem"],
  ],
  ["artifacts", page("artifacts"), "saved answers", ["saved answers"]],
  [
    "connections",
    page("connections"),
    "connections apps",
    ["connections", "apps"],
  ],
];

test.each(DESIGN)(
  "the %s entry answers to every word the design gives it",
  (_id, entry, design, phrases) => {
    // The phrases are the design's own words, in its order: none left out, none made up.
    expect(phrases.join(" ")).toBe(design);
    const missing = [
      ...phrases,
      ...phrases.flatMap((phrase) => phrase.split(" ")),
    ].filter((words) => !actionMatches(entry, words));
    expect(missing).toEqual([]);
  },
);
