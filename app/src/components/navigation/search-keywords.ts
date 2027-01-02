/**
 * The other words each of the search menu's own actions is found by (`search-menu.tsx`), beside its
 * name: the design's `commandLinks`, word for word, plus what the app already answered to. "Brief"
 * or "morning brief" opens Inbox, where the morning brief's items are (docs/proactivity.md, "Your
 * morning brief": there is no separate morning page).
 *
 * The pages the navigation lists carry theirs in `lib/navigation.ts` (`searchAliases`).
 * `app/tests/search-keywords.test.ts` holds every entry to each word the design gives it.
 */
export const SEARCH_KEYWORDS = {
  chat: ["conversation", "coordinator", "main"],
  new: ["new chat", "new thread", "subthread", "new conversation"],
  inbox: [
    "needs you",
    "for review",
    "approvals",
    "all tasks",
    "todo",
    "to-do",
    "to-dos",
    "todos",
    "morning brief",
  ],
  routines: ["schedule", "scheduled jobs"],
  bots: ["bot list", "bots"],
  settings: ["account", "preferences", "settings"],
  tasks: ["to-dos", "todo", "tasks"],
  "bot-routines": ["schedule"],
  goals: ["outcome"],
  "report-a-bug": [
    "bug",
    "problem",
    "feedback",
    "help",
    "something went wrong",
  ],
} as const satisfies Record<string, readonly string[]>;
