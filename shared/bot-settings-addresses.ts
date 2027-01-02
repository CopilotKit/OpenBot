/**
 * EVERY PAGE OF BOT SETTINGS HAS AN ADDRESS A LINK CAN OPEN.
 *
 * In the new design a Bot's settings are a side panel beside its chat, which has no address of its
 * own. Emails, cards in a conversation, a Bot's answers and its tools, and people's bookmarks all
 * named today's pages (`/bots/<id>/memory`), so each page of the panel gets one here:
 * `/bots/<id>?settings=<page>`. Followed, it opens the Bot's chat with Bot settings on that page
 * (app/src/routes/_authed/_app/bots.$agentId.index.tsx); in today's design it opens the matching
 * page as before.
 *
 * The leaders keep a side panel in its page's address as a query parameter: GitHub Projects opens an
 * item in its side panel from one shared link ("deep link to a specific issue in the project to open
 * it in the item side-panel", github.blog changelog 2023-01-05), and a Slack thread's link is its
 * channel's with `?thread_ts=`, opening the thread beside the channel (docs.slack.dev,
 * chat.getPermalink). Read 31 Dec 2026. As theirs does, the new design's panel then stays in the
 * address (`panel=bot-settings&panelView=<page>`, app/src/lib/sidebar-layout/panel-address.ts), so a
 * reload, Back and Forward, and a copied link open the same page.
 *
 * ONE LIST, READ BY BOTH SIDES. The app opens each page from it, and redirects today's addresses to
 * it; the server writes every link to a Bot's page through it (the server's bot-page-links.ts). A page
 * of the panel without an entry here fails the app's build (a check in
 * app/src/components/bot-settings/from-address.tsx), so a new page is one line here.
 */

/** The query parameter that names the page of Bot settings an address opens. */
export const BOT_SETTINGS_PARAM = "settings";

/**
 * The query parameter that names the one thing a page of Bot settings shows, where it shows one: a
 * run's Agent trace names its run (`/bots/<id>?settings=trace&item=<run>`).
 */
export const BOT_SETTINGS_ITEM_PARAM = "item";

type PageEntry = {
  /** The page the panel opens first, so Back from this one leads there. Null: Bot settings itself. */
  parent: string | null;
  /** Today's page for it, after `/bots/<id>`, where an address opens in today's design. */
  today: string;
  /**
   * Set where today's page isn't the Bot's own, so `today` is a whole path: Explore Bots is today's
   * Bots list, a Bot's Artifacts today's Artifacts.
   */
  outside?: true;
  /** Set where today's page is the Bot's in Bot Admin, so `today` follows `/bot-admin/<id>`. */
  botAdmin?: true;
  /**
   * Where the page shows one thing (`item`): the query parameter today's page names it with. A
   * run's trace is today's Bot Admin Activity with `?trace=<run>`.
   */
  todayItem?: string;
};

/**
 * Every page of Bot settings: the panel's own (`profile`), each page its rows open (bot-pages.tsx,
 * Setup's pages, Computer settings, Explore Bots, Sharing's People and teams, Memory's Add fact, and
 * Artifacts, which today's design has only across every Bot, at `/artifacts`), and the Bot's plan
 * panel's Routines and Proactivity, which Bot settings opens with Back to it, and Bot Admin's
 * Routines & triggers under Routines (`adminRoutines`, where today's Bot Admin tab lands in the new
 * design).
 */
export const BOT_SETTINGS_PAGES = {
  profile: { parent: null, today: "" },
  setup: { parent: "profile", today: "/setup" },
  identity: { parent: "setup", today: "/setup" },
  model: { parent: "setup", today: "/setup" },
  agent: { parent: "setup", today: "/setup" },
  allowedModels: { parent: "model", today: "/setup" },
  agentUrl: { parent: "agent", today: "/setup/agent-url" },
  key: { parent: "agent", today: "/setup/key" },
  // Remove key asks on a page of its own, opened from Key.
  removeKey: { parent: "key", today: "/setup/key" },
  // Bots it can ask is on today's Setup; Reset and Delete on today's Bot page, under Manage.
  handoffs: { parent: "setup", today: "/setup" },
  reset: { parent: "setup", today: "" },
  delete: { parent: "setup", today: "" },
  instructionsFile: { parent: "setup", today: "/instructions" },
  computer: { parent: "profile", today: "/computer" },
  connectors: { parent: "profile", today: "/apps" },
  memory: { parent: "profile", today: "/memory" },
  fact: { parent: "memory", today: "/memory" },
  skills: { parent: "profile", today: "/skills" },
  activity: { parent: "profile", today: "/activity" },
  approvals: { parent: "profile", today: "/approvals" },
  sharing: { parent: "profile", today: "/sharing" },
  grants: { parent: "sharing", today: "/sharing" },
  usage: { parent: "activity", today: "/activity" },
  // A run's Agent trace, opened from a conversation in Activity's Changes.
  trace: {
    parent: "activity",
    today: "/activity",
    botAdmin: true,
    todayItem: "trace",
  },
  reach: { parent: "profile", today: "/reach" },
  library: { parent: "profile", today: "/artifacts", outside: true },
  bots: { parent: "profile", today: "/bots", outside: true },
  routines: { parent: "profile", today: "/routines" },
  adminRoutines: { parent: "routines", today: "/routines" },
  proactivity: { parent: "profile", today: "/proactivity" },
  // Each of Proactivity's rows opens a page of its own, with Back to Proactivity, as today's do.
  proactivityReportsTo: {
    parent: "proactivity",
    today: "/proactivity/reports-to",
  },
  proactivitySchedule: {
    parent: "proactivity",
    today: "/proactivity/schedule",
  },
  proactivityAddFocus: {
    parent: "proactivity",
    today: "/proactivity/focuses/new",
  },
  proactivityAddEvent: {
    parent: "proactivity",
    today: "/proactivity/events/new",
  },
  proactivityLearned: { parent: "proactivity", today: "/proactivity/learned" },
} as const satisfies Record<string, PageEntry>;

export type BotSettingsPage = keyof typeof BOT_SETTINGS_PAGES;

export function isBotSettingsPage(value: unknown): value is BotSettingsPage {
  return typeof value === "string" && Object.hasOwn(BOT_SETTINGS_PAGES, value);
}

/** The pages to open in turn to reach `page`, Bot settings first, so each one's Back is the one before. */
export function botSettingsTrail(page: BotSettingsPage): BotSettingsPage[] {
  const trail: BotSettingsPage[] = [];
  for (
    let at: BotSettingsPage | null = page;
    at !== null;
    at = BOT_SETTINGS_PAGES[at].parent as BotSettingsPage | null
  )
    trail.unshift(at);
  return trail;
}

/**
 * The address of a page of a Bot's settings: `/bots/<id>?settings=<page>`, the one thing it shows
 * where it shows one (`&item=<run>`), and the organization the Bot is in when it is known
 * (shared/bot-link.ts: a link names where its page is).
 */
export function botSettingsPath(
  botId: string,
  page: BotSettingsPage,
  organizationId?: string,
  item?: string,
): string {
  const query = new URLSearchParams({ [BOT_SETTINGS_PARAM]: page });
  if (item) query.set(BOT_SETTINGS_ITEM_PARAM, item);
  if (organizationId) query.set("organization", organizationId);
  return `/bots/${encodeURIComponent(botId)}?${query.toString()}`;
}

/**
 * ONE OF A BOT'S FILES HAS AN ADDRESS TOO. Its INSTRUCTIONS.md and each file of the skills its Bot
 * admins wrote are pages of Bot settings under Setup. `?file=` names one by its path in Bot admin's
 * Instructions & skills tree, the same path that tab's own `?file=` takes, so a link to the tab's file
 * lands on the same file: `determined/INSTRUCTIONS.md`, `determined/skills/<skill>/<file>`.
 */
export const BOT_FILE_PARAM = "file";

/** INSTRUCTIONS.md's path in Bot admin's tree: the files page itself. */
export const INSTRUCTIONS_FILE = "determined/INSTRUCTIONS.md";

/**
 * The address of one of a Bot's files: INSTRUCTIONS.md's page of Bot settings, with `?file=` for a
 * skill's file.
 */
export function botFilePath(
  botId: string,
  file: string,
  organizationId?: string,
): string {
  const path = botSettingsPath(botId, "instructionsFile", organizationId);
  if (file === INSTRUCTIONS_FILE) return path;
  return `${path}&${new URLSearchParams({ [BOT_FILE_PARAM]: file }).toString()}`;
}

/** The skill and its file a path of Bot admin's tree names, or null for any other path. */
export function skillFileOf(
  file: string,
): { slug: string; path: string } | null {
  const match = /^determined\/skills\/([^/]+)\/(.+)$/.exec(file);
  return match?.[1] && match[2] ? { slug: match[1], path: match[2] } : null;
}

/**
 * Today's page for a page of Bot settings: where its address opens in today's design, with the one
 * thing it shows (a run's trace is today's Bot Admin Activity with `?trace=<run>`).
 */
export function todaysBotPagePath(
  botId: string,
  page: BotSettingsPage,
  item?: string,
): string {
  const entry: PageEntry = BOT_SETTINGS_PAGES[page];
  const id = encodeURIComponent(botId);
  const path = entry.outside
    ? entry.today
    : `${entry.botAdmin ? `/bot-admin/${id}` : `/bots/${id}`}${entry.today}`;
  return item && entry.todayItem
    ? `${path}?${new URLSearchParams({ [entry.todayItem]: item }).toString()}`
    : path;
}

/**
 * Today's pages of a Bot, after `/bots/<id>`, and the page of Bot settings each one is in the new
 * design. Today's redirects (`/access`, `/agents`, `/responsibilities`) are here too, so an old link
 * lands in one step. `/setup/<field>` is `setupFieldPage`'s.
 */
export const TODAYS_BOT_PAGES = {
  "": "profile",
  "/settings": "profile",
  "/agents": "profile",
  "/setup": "setup",
  "/instructions": "setup",
  "/setup/key": "key",
  "/computer": "computer",
  "/apps": "connectors",
  "/access": "connectors",
  "/connectors": "connectors",
  "/memory": "memory",
  "/skills": "skills",
  "/activity": "activity",
  "/approvals": "approvals",
  "/sharing": "sharing",
  "/reach": "reach",
  "/routines": "routines",
  "/responsibilities": "routines",
  "/proactivity": "proactivity",
  "/proactivity/learned": "proactivityLearned",
  "/proactivity/reports-to": "proactivityReportsTo",
  "/proactivity/schedule": "proactivitySchedule",
  "/proactivity/focuses/new": "proactivityAddFocus",
  "/proactivity/events/new": "proactivityAddEvent",
} as const satisfies Record<string, BotSettingsPage>;

/**
 * The page of Bot settings one of today's Setup fields (`/bots/<id>/setup/<field>`) is edited on: the
 * agent's address on its own page, Agent URL, the rest (name, title, what it does, instructions) on
 * Edit setup.
 */
export function setupFieldPage(field: string): BotSettingsPage {
  return field === "agent-url" ? "agentUrl" : "identity";
}

/**
 * The page of Bot settings an address of one of today's Bot pages is in the new design, or null for
 * an address that isn't one (`/bots`, `/bots/templates`, another screen).
 */
export function botSettingsPageOf(
  path: string,
): { botId: string; page: BotSettingsPage } | null {
  const match = /^\/bots\/([^/?#]+)((?:\/[^/?#]+)*)\/?(?:[?#].*)?$/.exec(path);
  if (!match) return null;
  const [, id = "", rest = ""] = match;
  if (id === "templates" || id === "$agentId") return null;
  const botId = decodeURIComponent(id);
  if (Object.hasOwn(TODAYS_BOT_PAGES, rest))
    return {
      botId,
      page: TODAYS_BOT_PAGES[rest as keyof typeof TODAYS_BOT_PAGES],
    };
  const field = /^\/setup\/([^/]+)$/.exec(rest)?.[1];
  return field ? { botId, page: setupFieldPage(field) } : null;
}
