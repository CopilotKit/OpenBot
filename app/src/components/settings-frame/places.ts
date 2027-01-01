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
    | "admin";
  title: string;
  /** The addresses, best first. */
  to: readonly string[];
  /** In the organization's half of the navigation, under its name. */
  organization?: boolean;
  /** Only for an admin of the organization. */
  admin?: boolean;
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
};

/**
 * Whether the navigation and General's list show a section: only where its page would open rather
 * than send the person back to General. Organization and Billing need an organization, Admin settings
 * an admin: the same checks as those pages' own. Usage is everywhere, as every OpenBot counts runs;
 * only its Tokens page needs the server's token counts, and its row says so.
 */
export function sectionShown(
  section: SettingsSection,
  facts: SectionFacts,
): boolean {
  if (section.admin && !facts.admin) return false;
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
];

/** The section's address that this app has a page for, or none. */
export function sectionAddress(
  section: SettingsSection,
  exists: (path: string) => boolean,
): string | undefined {
  return section.to.find(exists);
}

/**
 * The section a page belongs to, by its address: the one whose address is the longest prefix, so
 * an Admin settings page is Admin settings' and /admin/usage is Usage's. General's /settings is a
 * prefix of every Settings page, so it counts only for itself and for the pages opened from it
 * (Your profile, Help, Import, Account access: their parent, below).
 */
export function sectionOf(
  pathname: string,
  exists: (path: string) => boolean,
): SettingsSection | undefined {
  let best: { section: SettingsSection; length: number } | undefined;
  for (const section of SETTINGS_SECTIONS) {
    for (const to of section.to) {
      if (!exists(to)) continue;
      const inside =
        to === "/settings"
          ? pathname === "/settings" || pathname === "/settings/"
          : pathname === to || pathname.startsWith(`${to}/`);
      if (inside && (!best || to.length > best.length))
        best = { section, length: to.length };
    }
  }
  if (best) return best.section;
  const elsewhere = settingsElsewhere(pathname);
  if (elsewhere)
    return SETTINGS_SECTIONS.find((section) => section.id === elsewhere);
  const parent = settingsParent(pathname)?.linkProps.to;
  return typeof parent === "string" && parent !== pathname
    ? sectionOf(parent, exists)
    : undefined;
}

/**
 * A page's parent, for its Back, where the page gives none of its own (`PageShell`'s
 * `backButton` wins): the page it is opened from in Settings. Longest prefix first. A section's own
 * page has none: its Back leaves Settings ("‹ Home").
 */
const PARENTS: readonly { under: string; back: Back }[] = [
  {
    under: "/admin/",
    back: { label: "Admin settings", linkProps: { to: "/admin" } },
  },
  // Bot admin, opened from Admin settings' Bots row: the navigation marks Admin settings.
  {
    under: "/bot-admin",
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
  // The organization's pages: Invite a member, a member's page, and Teams.
  ...each(["/settings/organization/", "/settings/teams"], {
    label: "Organization",
    linkProps: { to: "/settings/organization" },
  }),
  // Every Bot's pages.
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
  // One invitation, opened from the list of them; the list, from the organization's row.
  ...each(["/invitations/"], {
    label: "Invitations",
    linkProps: { to: "/invitations" },
  }),
  ...each(["/invitations"], {
    label: "Organization",
    linkProps: { to: "/settings/organization" },
  }),
];

/** Several pages with one parent. */
function each(unders: readonly string[], back: Back) {
  return unders.map((under) => ({ under, back }));
}

type Back = { label: string; linkProps: LinkOptions };

export function settingsParent(pathname: string): Back | undefined {
  return PARENTS.find(({ under }) =>
    under.endsWith("/")
      ? pathname.startsWith(under)
      : pathname === under || pathname.startsWith(`${under}/`),
  )?.back;
}

/**
 * SETTINGS' PAGES AT OTHER ADDRESSES: pages that live outside /settings and /admin but are Settings'
 * in the new design, with the entry each sits under. Connectors' own page (/connections, its
 * fallback address above) and its pages, Memory and Skills under Every Bot, and the person's
 * invitations under Organization (the design's `parent.invitations = 'members'`). Each route says the
 * same in its static data (`settings`, page-arrival.tsx), and a test holds the two to each other.
 */
export const SETTINGS_ELSEWHERE: readonly {
  under: string;
  section: SettingsSection["id"];
}[] = [
  { under: "/connections", section: "connectors" },
  { under: "/memory", section: "every-bot" },
  { under: "/skills", section: "every-bot" },
  { under: "/invitations", section: "organization" },
];

/** The entry a page at another address sits under, or none. */
export function settingsElsewhere(
  pathname: string,
): SettingsSection["id"] | undefined {
  return SETTINGS_ELSEWHERE.find(
    ({ under }) => pathname === under || pathname.startsWith(`${under}/`),
  )?.section;
}

/**
 * Settings and Admin, and Settings' pages at other addresses (`SETTINGS_ELSEWHERE`): the pages the
 * new design draws in Settings' frame, with Settings' navigation beside them and the search in their
 * bar, wherever the router keeps them.
 */
export function inSettings(pathname: string): boolean {
  return (
    /^\/(?:settings|admin)(?:\/|$)/.test(pathname) ||
    settingsElsewhere(pathname) !== undefined
  );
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
