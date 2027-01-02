import type { LinkOptions } from "@tanstack/react-router";

/**
 * WHERE SETTINGS' PAGES SIT, in the new design: the sections its navigation lists, and the page each
 * other page goes back to. One list, so the navigation, a page's Back and the Settings search agree.
 *
 * A section names the addresses it may be drawn at, first one that exists wins: the new design's
 * own address where a group has built it, else today's page for the same thing. A section with no
 * page yet is left out of the navigation rather than linked to nowhere.
 */

export type SettingsSection = {
  id:
    | "general"
    | "notifications"
    | "every-bot"
    | "connectors"
    | "organization"
    | "billing"
    | "usage"
    | "admin"
    | "bot-admin";
  title: string;
  /** The addresses, best first. */
  to: readonly string[];
  /** In the organization's half of the navigation, under its name. */
  organization?: boolean;
  /** Only for an admin of the organization. */
  admin?: boolean;
  /** Only for somebody who may open Bot admin (`SectionFacts.botAdmin`). */
  botAdmin?: boolean;
  /**
   * What the section's page needs, or it sends you back to General (`sectionShown`): an organization
   * the person is in (none in the personal edition).
   */
  needs?: "organization";
};

/** What decides whether a section is there for this person, as today's Settings sidebar decides it. */
export type SectionFacts = {
  admin: boolean;
  /** The person is in at least one organization OpenBot lists (never in the personal edition). */
  inOrganization: boolean;
  /**
   * The person may open Bot admin here: the organization has it (getDeployment's `botAdmin`), it
   * isn't their Personal organization, and they are an admin of it or look after a Bot in it (its
   * owner or one of its Bot admins, the server's list in getBotAdminSummary), the same people Bot
   * admin's own pages open for (`administers`).
   */
  botAdmin: boolean;
};

/**
 * Whether the navigation and General's list show a section: only where its page would open rather
 * than send the person back to General. Organization and Billing need an organization, Admin settings
 * an admin, Bot admin somebody it opens for: the same checks as those pages' own. Usage is
 * everywhere, as every OpenBot counts runs; only its Tokens page needs the server's token counts, and
 * its row says so.
 */
export function sectionShown(
  section: SettingsSection,
  facts: SectionFacts,
): boolean {
  if (section.admin && !facts.admin) return false;
  if (section.botAdmin && !facts.botAdmin) return false;
  if (section.needs === "organization") return facts.inOrganization;
  return true;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "general", title: "General", to: ["/settings"] },
  {
    id: "notifications",
    title: "Notifications",
    to: ["/settings/notifications"],
  },
  { id: "every-bot", title: "Every Bot", to: ["/settings/every-bot"] },
  {
    id: "connectors",
    title: "Connectors",
    to: ["/settings/connectors", "/connections"],
  },
  {
    id: "organization",
    title: "Organization",
    to: ["/settings/organization"],
    organization: true,
    needs: "organization",
  },
  {
    id: "billing",
    title: "Billing",
    to: ["/settings/billing"],
    organization: true,
    needs: "organization",
  },
  {
    id: "usage",
    title: "Usage",
    to: ["/settings/usage", "/admin/usage"],
    organization: true,
  },
  {
    id: "admin",
    title: "Admin settings",
    to: ["/admin"],
    organization: true,
    admin: true,
  },
  /*
   * Bot admin, the design's "Settings → Bot Admin": its own section, for an admin and for anybody
   * who looks after a Bot without being one (a Bot's owner, or one of its Bot admins), who has no
   * Admin settings to open it from and was left only its address to type. Admin settings' Bots row
   * opens it too. It isn't a parent for Bot admin's Back: a Bot's page closes with its X.
   */
  {
    id: "bot-admin",
    title: "Bot admin",
    to: ["/bot-admin"],
    organization: true,
    botAdmin: true,
  },
];

/** The section's address that this app has a page for, or none. */
export function sectionAddress(
  section: SettingsSection,
  exists: (path: string) => boolean,
): string | undefined {
  return section.to.find(exists);
}

/**
 * The section a page belongs to, as the design lights it (`activeSection` in its prototype: follow
 * the page's parents up to a section). A section's own address is that section. Any other page is
 * its parent's section (below), so Invoices, at /settings/organization/invoices but opened from
 * Billing, lights Billing. A page with no parent listed is the section whose address is the longest
 * prefix of its own, so a Bot in Bot admin is Bot admin's. General's /settings is a prefix of
 * every Settings page, so it counts only for itself.
 */
export function sectionOf(
  pathname: string,
  exists: (path: string) => boolean,
): SettingsSection | undefined {
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  const own = SETTINGS_SECTIONS.find((section) =>
    section.to.some((to) => to === path && exists(to)),
  );
  if (own) return own;
  const parent = settingsParent(path)?.linkProps.to;
  if (typeof parent === "string" && parent !== path)
    return sectionOf(parent, exists);
  let best: { section: SettingsSection; length: number } | undefined;
  for (const section of SETTINGS_SECTIONS) {
    for (const to of section.to) {
      if (to === "/settings" || !exists(to)) continue;
      if (path.startsWith(`${to}/`) && (!best || to.length > best.length))
        best = { section, length: to.length };
    }
  }
  return best?.section;
}

/**
 * A page's parent, for its Back, where the page gives none of its own (`PageShell`'s
 * `backButton` wins): the page it is opened from in Settings. Longest prefix first. A section's own
 * page has none: its Back leaves Settings ("‹ Home").
 */
const PARENTS: readonly { under: string; back: Back }[] = [
  // One Bot's spend limit, opened from Monthly spend (the design's `setBudget` under `limits`).
  {
    under: "/admin/spend/",
    back: { label: "Monthly spend", linkProps: { to: "/admin/spend" } },
  },
  {
    under: "/admin/",
    back: { label: "Admin settings", linkProps: { to: "/admin" } },
  },
  {
    under: "/settings/profile",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  {
    under: "/settings/help",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  {
    under: "/settings/import",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  // One import made, and its projects: listed on Import.
  {
    under: "/settings/imports",
    back: { label: "Import", linkProps: { to: "/settings/import" } },
  },
  {
    under: "/settings/account-access",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  // Switch organization, the end of General's list on a phone.
  {
    under: "/settings/organizations",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  // Setup: General's row for somebody running OpenBot alone; Admin settings' row for an admin.
  {
    under: "/settings/setup",
    back: { label: "General", linkProps: { to: "/settings" } },
  },
  // What a Bot can draw, opened from Help.
  {
    under: "/settings/components-gallery",
    back: { label: "Help", linkProps: { to: "/settings/help" } },
  },
  // Account access's pages.
  ...each(["/settings/vault", "/settings/sessions", "/settings/api-keys"], {
    label: "Account access",
    linkProps: { to: "/settings/account-access" },
  }),
  // A kind of update's channels, under Notifications.
  ...each(["/settings/notifications/"], {
    label: "Notifications",
    linkProps: { to: "/settings/notifications" },
  }),
  // Coding agents before Computer, which its address starts with.
  ...each(["/settings/computer/coding-agents"], {
    label: "Computer",
    linkProps: { to: "/settings/computer" },
  }),
  // The plan's pages, opened from Billing, before the organization's other pages.
  ...each(
    [
      "/settings/billing/",
      "/settings/organization/invoices",
      "/settings/organization/cancel-plan",
    ],
    { label: "Billing", linkProps: { to: "/settings/billing" } },
  ),
  // Usage's tokens, opened from Usage.
  ...each(["/settings/usage/"], {
    label: "Usage",
    linkProps: { to: "/settings/usage" },
  }),
  // The organization's pages: Invite a member, a member's page, Teams, and Your invitations.
  ...each(["/settings/organization/", "/settings/teams", "/invitations"], {
    label: "Organization",
    linkProps: { to: "/settings/organization" },
  }),
  // A connector's pages, and adding one, opened from Connectors.
  ...each(["/connections/"], {
    label: "Connectors",
    linkProps: { to: "/connections" },
  }),
  // Memory's and Skills' own pages (Import facts, a skill, New skill), before the two themselves.
  ...each(["/memory/"], { label: "Memory", linkProps: { to: "/memory" } }),
  ...each(["/skills/"], { label: "Skills", linkProps: { to: "/skills" } }),
  // Every Bot's pages. Memory and Skills live outside /settings but are Every Bot's in Settings.
  ...each(
    [
      "/settings/providers",
      "/settings/computer",
      "/settings/approvals",
      "/settings/activity",
      "/memory",
      "/skills",
    ],
    { label: "Every Bot", linkProps: { to: "/settings/every-bot" } },
  ),
];

/** Several pages with one parent. */
function each(unders: readonly string[], back: Back) {
  return unders.map((under) => ({ under, back }));
}

type Back = { label: string; linkProps: LinkOptions };

export function settingsParent(pathname: string): Back | undefined {
  return parentEntry(pathname)?.back;
}

/** The first entry the page sits under, and whether it names the page itself rather than a group. */
function parentEntry(
  pathname: string,
): { under: string; back: Back } | undefined {
  return PARENTS.find(({ under }) =>
    under.endsWith("/")
      ? pathname.startsWith(under)
      : pathname === under || pathname.startsWith(`${under}/`),
  );
}

/**
 * The parent Settings names for this page itself (an entry that is the page's own address, not a
 * group's `/…/`), which wins over the Back a page gives of its own: that one was written for today's
 * design, where the page may sit elsewhere (Invoices goes back to Organization there, to Billing in
 * Settings, as the design has it). A page under a group entry keeps its own Back, which may name
 * something nearer (a connector, a Bot) than the group.
 */
export function settingsOwnParent(pathname: string): Back | undefined {
  const entry = parentEntry(pathname);
  return entry && !entry.under.endsWith("/") && entry.under === pathname
    ? entry.back
    : undefined;
}

/**
 * Every place Settings claims: each section's addresses and each page this file gives a parent.
 * One list, so a page outside /settings that Settings lists (the connector pages at /connections,
 * Bot admin) is in Settings by the same entry that puts it in the navigation
 * or gives it its Back, and is never added to a second list by hand.
 */
const SETTINGS_PLACES: readonly string[] = [
  ...SETTINGS_SECTIONS.flatMap((section) => section.to),
  ...PARENTS.map(({ under }) => under),
];

/**
 * The pages the new design draws in Settings' frame: every place Settings claims, and the pages
 * under it. However such a page is opened (Settings' row, a Bot's page, a card in a conversation,
 * the screen guide, a link typed in), it opens in Settings with its navigation and a Back, the
 * phone's Account tab lit.
 */
export function inSettings(pathname: string): boolean {
  return SETTINGS_PLACES.some((place) => {
    const base = place.endsWith("/") ? place.slice(0, -1) : place;
    return pathname === base || pathname.startsWith(`${base}/`);
  });
}

/**
 * Admin settings' search: what each row is also found by, beyond its section and its words. The
 * design's list, by the row's address under /admin.
 */
export const ADMIN_SYNONYMS: Readonly<Record<string, string>> = {
  plugins: "mcp custom app integration arcade composio",
  approvals: "ask every time policy what would happen rules guidance",
  "identity-providers": "saml oidc scim sso sign in",
  computers: "computer browser restore",
  spend: "budget costs limits",
  enterprise: "import sync",
  "history-sync": "import sync",
  skills: "slash commands library",
  permissions: "custom roles",
  boundaries: "block rules actions",
  providers: "model ai provider",
  components: "generative ui",
  credentials: "credentials keys tokens",
  management: "updates deployment",
  people: "people invitation",
  usage: "budget spending",
  setup: "checklist onboarding",
  billing: "plan invoices payment card",
};

/**
 * Whether a row matches a search, as the design matches it: every word typed is somewhere in the
 * section's name, the row's words or the row's synonyms, case aside.
 */
export function matchesSearch(query: string, haystack: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = haystack.toLowerCase();
  return words.every((word) => text.includes(word));
}
