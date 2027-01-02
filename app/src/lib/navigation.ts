import { useQuery } from "@tanstack/react-query";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import {
  type Icon,
  IconBolt,
  IconCompass,
  IconInbox,
  IconLayoutCollage,
  IconPlug,
  IconPlugins,
  IconSettings,
  IconShieldLock,
} from "@/components/icons";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
  useRedesign,
} from "@/lib/deployment/queries";
import { primitive } from "@/lib/primitives";

/**
 * Where a person can go in OpenBot, in one list.
 *
 * OpenBot's own sidebar draws it, and so does every skin that replaces the sidebar, so a destination
 * added here reaches every frame at once. One left out of a frame's own copy would simply be
 * missing from that skin, with nothing failing to say so.
 *
 * The rail shows primary destinations above its utility links. Account actions live in the avatar
 * menu. Skins can place those same entries in their own navigation.
 *
 * The Chief of Staff comes first, above Bots: the person's front door to what needs them, one click
 * from anywhere, as the leaders put proactive work on a page of its own in the sidebar (Claude
 * Duet's Chat, Tasks and Make; Grok Bot's primary Bot). It used to be four clicks deep under
 * Settings, Notifications, and people who looked for it didn't find it.
 *
 * The primary entries are what a person makes and comes back to. The sidebar groups Connectors and
 * Skills under Plugins, which opens Connectors: nobody looks for connectors behind Skills. The
 * command palette can open either page directly. Settings holds shared defaults, and an individual
 * Bot's settings are on its own page (`docs/how-openbot-works.md`).
 */
export type NavigationItem =
  | {
      kind?: undefined;
      id:
        | "chief-of-staff"
        | "inbox"
        | "artifacts"
        | "bots"
        | "routines"
        | "memory"
        | "skills"
        | "plugins"
        | "connections"
        | "admin"
        | "settings";
      label: string;
      searchAliases?: readonly string[];
      to:
        | "/chief-of-staff"
        | "/inbox"
        | "/artifacts"
        | "/bots"
        | "/routines"
        | "/memory"
        | "/skills"
        | "/connections"
        | "/admin"
        | "/settings";
      icon: Icon;
      section: "primary" | "utility";
      /** Admin routes are guarded on the server; the entry is hidden from people who cannot open them. */
      adminOnly?: boolean;
      /** Shown only where OpenBot offers memory (see `offersMemory`). */
      memoryOnly?: boolean;
      /**
       * Not an icon on OpenBot's strip: a fixed row at the top of the Conversations panel
       * (`ChiefOfStaffRow`), and its pages keep Conversations open (`sectionForPath`). The command
       * menu and the skins still list it as a destination.
       */
      inConversations?: boolean;
    }
  | {
      /**
       * Not a page: OpenBot for Business, opened as a dialog before Settings, in the personal
       * edition and on OpenBot Cloud. See `components/edition/team-features-dialog.tsx`, which every
       * frame draws it through.
       */
      kind: "dialog";
      id: "team-features";
      label: string;
      icon: Icon;
      section: "account";
    };

const PLUGINS: NavigationLink = {
  id: "plugins",
  label: "Plugins",
  to: "/connections",
  icon: IconPlugins,
  section: "primary",
};

/** Show the shared destination in the sidebar while keeping both pages in the command palette. */
export function sidebarNavigation(
  items: readonly NavigationItem[],
): NavigationItem[] {
  return items.flatMap((item) => {
    if (item.id === "skills") return [PLUGINS];
    if (item.id === "connections") return [];
    return [item];
  });
}

/**
 * Whether OpenBot's own strip draws the entry as an icon: a primary destination that doesn't live in
 * the Conversations panel instead.
 */
export function onTheStrip(item: NavigationItem): item is NavigationLink {
  return (
    item.kind !== "dialog" &&
    item.section === "primary" &&
    !item.inConversations
  );
}

/** An entry that is a page. All but the team features list are. */
export type NavigationLink = Extract<NavigationItem, { to: string }>;

export function isNavigationLink(item: NavigationItem): item is NavigationLink {
  return item.kind !== "dialog";
}

const TEAM_FEATURES_ITEM: NavigationItem = {
  kind: "dialog",
  id: "team-features",
  label: "OpenBot for Business",
  icon: OpenBotLogo,
  section: "account",
};

export const NAVIGATION: readonly NavigationItem[] = [
  {
    id: "chief-of-staff",
    label: "Chief of Staff",
    to: "/chief-of-staff",
    icon: IconCompass,
    section: "primary",
    inConversations: true,
  },
  {
    id: "bots",
    label: "Bots",
    to: "/bots",
    icon: IconBolt,
    section: "primary",
  },
  {
    id: "routines",
    label: primitive("routines").label,
    to: "/routines",
    icon: primitive("routines").icon,
    section: "primary",
  },
  {
    id: "memory",
    label: primitive("memory").label,
    to: "/memory",
    icon: primitive("memory").icon,
    section: "primary",
    memoryOnly: true,
  },
  {
    id: "skills",
    label: primitive("skills").label,
    to: "/skills",
    icon: primitive("skills").icon,
    section: "primary",
  },
  {
    id: "artifacts",
    label: "Artifacts",
    searchAliases: ["saved answers"],
    to: "/artifacts",
    icon: IconLayoutCollage,
    section: "primary",
  },
  {
    id: "connections",
    label: primitive("apps").label,
    searchAliases: ["apps", "connections"],
    to: "/connections",
    icon: IconPlug,
    section: "primary",
  },
  {
    id: "admin",
    label: "Admin",
    to: "/admin",
    icon: IconShieldLock,
    section: "utility",
    adminOnly: true,
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: IconSettings,
    section: "utility",
  },
];

/**
 * The destinations this person may open, in order. Admin is in every edition, for an admin: in the
 * personal edition that is the one person, whom single-user mode makes the admin. The personal
 * edition also lists what the team edition adds, right after Admin, and has no Memory (see
 * `offersMemory`).
 *
 * `cloud` is OpenBot Cloud (`hostedSignIn`): the team edition, run by OpenBot by CopilotKit, which
 * offers OpenBot for Business in the same place. An OpenBot a company runs itself already is
 * OpenBot for Business, so it never does.
 */
export function navigationFor(
  role: string | undefined,
  edition: "team" | "personal" = "team",
  cloud = false,
): readonly NavigationItem[] {
  const offered = NAVIGATION.filter(
    (item) =>
      item.kind === "dialog" || !item.memoryOnly || offersMemory({ edition }),
  ).filter(
    (item) =>
      item.kind === "dialog" || !item.adminOnly || isOrganizationAdmin(role),
  );
  if (edition !== "personal" && !cloud) return offered;
  const settings = offered.findIndex((item) => item.id === "settings");
  return [
    ...offered.slice(0, settings),
    TEAM_FEATURES_ITEM,
    ...offered.slice(settings),
  ];
}

/**
 * `navigationFor` the signed-in person, on this deployment's edition. Memory waits for the
 * edition, so the personal edition never shows it for a moment.
 */
export function useNavigationItems(): readonly NavigationItem[] {
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const redesign = useRedesign();
  const items = newDesignNavigation(
    navigationFor(
      user?.role,
      capabilities?.edition ?? "team",
      capabilities?.hostedSignIn === true,
    ),
    redesign,
  );
  return capabilities ? items : beforeCapabilities(items);
}

/**
 * In the new design the Chief of Staff became the Inbox (docs/proactivity.md, "Where the Chief of
 * Staff went"): no destination is named for it, and its place in the list opens the Inbox.
 */
export function newDesignNavigation(
  items: readonly NavigationItem[],
  redesign: boolean,
): readonly NavigationItem[] {
  if (!redesign) return items;
  return items.map((item) =>
    item.id === "chief-of-staff" ? INBOX_ITEM : item,
  );
}

const INBOX_ITEM: NavigationLink = {
  id: "inbox",
  label: "Inbox",
  to: "/inbox",
  icon: IconInbox,
  section: "primary",
  inConversations: true,
};

/**
 * What the main menu lists before the edition is known: without the destinations that wait for it
 * (Memory). The frame drawn during the sign-in checks lists the same, so its strip has the
 * rows the real one starts with.
 */
export function beforeCapabilities(
  items: readonly NavigationItem[],
): readonly NavigationItem[] {
  return items.filter((item) => item.kind === "dialog" || !item.memoryOnly);
}
