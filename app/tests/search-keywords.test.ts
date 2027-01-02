import { expect, test } from "bun:test";
import { SEARCH_KEYWORDS } from "@/components/navigation/search-keywords";
import { SETTINGS_SECTIONS } from "@/components/settings-frame/places";
import { AI_PROVIDERS_TITLE } from "@/lib/ai-connection/paths";
import { isNavigationLink, NAVIGATION } from "@/lib/navigation";
import { actionMatches } from "@/lib/search/match";
import { SESSIONS_TITLE } from "@/lib/sessions/paths";
import { SUPPORT_ACCESS_TITLE } from "@/lib/support-access/words";

/**
 * Every search entry the app has answers to every word the design's search gives it (the design's
 * `commandLinks`: each entry's name, then its other words, matched as the menu matches them).
 *
 * FOUND ON STAGING (1.5): "brief" and "morning brief" found nothing, where the design opens Inbox,
 * because the app's Inbox entry had dropped the design's last words. Each row here is the design's
 * words as it writes them, so a word dropped from an entry goes red.
 *
 * FOUND ON STAGING (1.5) too: the design's Search reaches Settings' and Admin settings' pages, a Bot's
 * settings, Workspace, focus mode and New Bot, where the app's reached none of them. Each is here now,
 * under the words the design gives it, and under the design's own name where the app's page is headed
 * otherwise (`DESIGN_NAMES`).
 *
 * Left out, as the app has no such place: Projects, New project and a project's row (not in OpenBot;
 * HANDOFF.md keeps project destinations hidden), First sign-in, Bot orbs and Preview controls (the
 * prototype's own demo tools), and Teach a Bot (it records with the browser Recorder, out of scope).
 * Skills and Memory are the navigation's own, with no other words in the design.
 */

const page = (id: string) => {
  const item = NAVIGATION.filter(isNavigationLink).find((one) => one.id === id);
  if (!item) throw new Error(`no page ${id} in the navigation`);
  return { label: item.label, aliases: item.searchAliases };
};

/** One of the search menu's own places: its name as the menu shows it, and its words. */
const entry = (id: keyof typeof SEARCH_KEYWORDS, label: string) => ({
  label,
  aliases: SEARCH_KEYWORDS[id],
});

/** Connectors as the search menu lists it: the navigation's words and the design's name for it. */
const CONNECTORS = {
  label: page("connections").label,
  aliases: [
    ...(page("connections").aliases ?? []),
    ...SEARCH_KEYWORDS.connections,
  ],
};

/** What the search menu calls Admin in the new design: Settings' own name for the section. */
const ADMIN_SETTINGS =
  SETTINGS_SECTIONS.find((section) => section.id === "admin")?.title ?? "";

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
    CONNECTORS,
    "connections apps",
    ["connections", "apps"],
  ],
  [
    "proactivity",
    entry("proactivity", "Proactivity"),
    "proactivity focus watch triggers",
    ["proactivity", "focus", "watch", "triggers"],
  ],
  [
    "billing",
    entry("billing", "Billing"),
    "payments card",
    ["payments", "card"],
  ],
  ["usage", entry("usage", "Usage"), "quota tokens", ["quota", "tokens"]],
  [
    "add-card",
    entry("add-card", "Add a card"),
    "add card add credit card payment card",
    ["add card", "add credit card", "payment card"],
  ],
  [
    "import",
    entry("import", "Import"),
    "history chatgpt claude grok",
    ["history", "chatgpt", "claude", "grok"],
  ],
  ["help", entry("help", "Help"), "shortcuts", ["shortcuts"]],
  [
    "spend",
    entry("spend", "Monthly spend"),
    "budget costs",
    ["budget", "costs"],
  ],
  [
    "notifications",
    entry("notifications", "Notifications"),
    "push reminder routes",
    ["push", "reminder", "routes"],
  ],
  [
    "approvals",
    entry("approvals", "Approvals"),
    "safety manual auto",
    ["safety", "manual", "auto"],
  ],
  [
    "providers",
    entry("providers", AI_PROVIDERS_TITLE),
    "providers models ai keys",
    ["providers", "models", "ai keys"],
  ],
  ["sessions", entry("sessions", SESSIONS_TITLE), "sessions", ["sessions"]],
  [
    "invitations",
    entry("invitations", "Invitations"),
    "received invite join organization",
    ["received", "invite", "join organization"],
  ],
  [
    "every-bot",
    entry("every-bot", "Every Bot"),
    "instructions",
    ["instructions"],
  ],
  [
    "bot-settings",
    entry("bot-settings", "Helper settings"),
    "bot details setup",
    ["bot details", "setup"],
  ],
  [
    "bot-plugins",
    entry("bot-plugins", "Plugins"),
    "connectors plug-ins",
    ["connectors", "plug-ins"],
  ],
  [
    "computer",
    entry("computer", "Computer"),
    "browser terminal",
    ["browser", "terminal"],
  ],
  [
    "focus-mode",
    entry("focus-mode", "Enter focus mode"),
    "focus hide navigation hide panels",
    ["focus", "hide navigation", "hide panels"],
  ],
  ["new-bot", entry("new-bot", "New Bot"), "create bot", ["create bot"]],
];

/**
 * [the app's entry, the design's own name for it]: every entry the design names otherwise than the
 * page it opens is headed is found by the design's name too, and the ones named alike by their name.
 */
const DESIGN_NAMES: [
  string,
  { label: string; aliases?: readonly string[] },
  string,
][] = [
  ["proactivity", entry("proactivity", "Proactivity"), "Proactive checks"],
  ["home", entry("home", "Home"), "OpenBot home"],
  ["workspace", entry("workspace", "Workspace"), "Workspace"],
  ["billing", entry("billing", "Billing"), "Billing and payment methods"],
  ["usage", entry("usage", "Usage"), "Run usage"],
  ["connections", CONNECTORS, "Global connectors"],
  ["add-card", entry("add-card", "Add a card"), "Add a credit card"],
  ["import", entry("import", "Import"), "Import"],
  ["help", entry("help", "Help"), "Help"],
  ["spend", entry("spend", "Monthly spend"), "Monthly spend limits"],
  [
    "support-access",
    entry("support-access", SUPPORT_ACCESS_TITLE),
    "Support access",
  ],
  [
    "admin",
    { label: ADMIN_SETTINGS, aliases: page("admin").aliases },
    "Admin settings",
  ],
  ["notifications", entry("notifications", "Notifications"), "Notifications"],
  ["approvals", entry("approvals", "Approvals"), "Approvals"],
  ["providers", entry("providers", AI_PROVIDERS_TITLE), "Model connections"],
  ["sessions", entry("sessions", SESSIONS_TITLE), "Signed-in devices"],
  ["invitations", entry("invitations", "Invitations"), "Invitations"],
  ["every-bot", entry("every-bot", "Every Bot"), "Every Bot"],
  ["bot-settings", entry("bot-settings", "Helper settings"), "Helper settings"],
  ["bot-plugins", entry("bot-plugins", "Plugins"), "Bot plugins"],
  ["files", entry("files", "Files and links"), "Files and links"],
  ["computer", entry("computer", "Computer"), "Computer"],
  ["focus-mode", entry("focus-mode", "Enter focus mode"), "Enter focus mode"],
  ["shortcuts", entry("shortcuts", "Keyboard shortcuts"), "Keyboard shortcuts"],
  ["new-bot", entry("new-bot", "New Bot"), "New Bot"],
];

test.each(DESIGN_NAMES)(
  "the %s entry is found by the design's name for it",
  (_id, found, name) => {
    expect(actionMatches(found, name)).toBe(true);
  },
);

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
