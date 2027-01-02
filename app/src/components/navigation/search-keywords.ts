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
  /*
   * The design's other places (`commandLinks` after Goals). Where the app's page is headed otherwise
   * than the design's entry (AI providers for "Model connections"), the entry keeps the page's heading
   * and the design's name is one of its words, so both find it.
   */
  proactivity: [
    "proactive checks",
    "proactivity",
    "focus",
    "watch",
    "triggers",
  ],
  home: ["openbot home"],
  workspace: [],
  // The navigation's Connectors page, beside its own words (lib/navigation.ts), in this search only.
  connections: ["global connectors"],
  billing: ["billing and payment methods", "payments", "card"],
  usage: ["run usage", "quota", "tokens"],
  "add-card": [
    "add a credit card",
    "add card",
    "add credit card",
    "payment card",
  ],
  import: ["history", "chatgpt", "claude", "grok"],
  help: ["shortcuts"],
  spend: ["monthly spend limits", "budget", "costs"],
  "support-access": [],
  notifications: ["push", "reminder", "routes"],
  approvals: ["safety", "manual", "auto"],
  providers: ["model connections", "providers", "models", "ai keys"],
  sessions: ["signed-in devices", "sessions"],
  invitations: ["received", "invite", "join organization"],
  "every-bot": ["instructions"],
  "bot-settings": ["bot details", "setup"],
  "bot-plugins": ["bot plugins", "connectors", "plug-ins"],
  files: [],
  computer: ["browser", "terminal"],
  "focus-mode": ["focus", "hide navigation", "hide panels"],
  shortcuts: [],
  "new-bot": ["create bot"],
} as const satisfies Record<string, readonly string[]>;
