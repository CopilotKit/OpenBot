import {
  type Icon,
  IconBolt,
  IconPlug,
  IconSettings,
  IconShieldLock,
  IconUsersGroup,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  offersMemory,
} from "@/lib/deployment/queries";
import { primitive } from "@/lib/primitives";

/**
 * Where a person can go in OpenBot, in one list.
 *
 * OpenBot's own sidebar draws it, and so does every skin that replaces the sidebar, so a destination
 * added here reaches every frame at once. One left out of a frame's own copy would simply be
 * missing from that skin, with nothing failing to say so.
 *
 * `section` says where OpenBot's sidebar puts each entry: `primary` destinations sit in its footer,
 * `account` ones in the menu under the person's name. A skin may group them its own way.
 *
 * The primary entries are what a person makes and comes back to: their Bots, then the every-Bot
 * pages of Routines, Memory, Skills and Apps (at /connections: the apps a Bot reaches as you), in the
 * order of `lib/primitives.ts`. Each is somebody's own, so none is inside Admin. What is set once
 * for every Bot (the computer, approvals, activity) is in Settings, and a Bot's own is on its page
 * (`docs/how-openbot-works.md`).
 */
export type NavigationItem =
  | {
      kind?: undefined;
      id:
        | "bots"
        | "routines"
        | "memory"
        | "skills"
        | "connections"
        | "teams"
        | "admin"
        | "settings";
      label: string;
      to:
        | "/bots"
        | "/routines"
        | "/memory"
        | "/skills"
        | "/connections"
        | "/teams"
        | "/admin"
        | "/settings";
      icon: Icon;
      section: "primary" | "account";
      /** Admin routes are guarded on the server; the entry is hidden from people who cannot open them. */
      adminOnly?: boolean;
      /** Shown only in the team edition: the personal edition has one person and no teams. */
      teamOnly?: boolean;
      /** Shown only where OpenBot offers memory (see `offersMemory`). */
      memoryOnly?: boolean;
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
    id: "connections",
    label: primitive("apps").label,
    to: "/connections",
    icon: IconPlug,
    section: "primary",
  },
  {
    /*
     * The organization's teams, for everybody in it: which there are, which the person is in, and
     * a team's own page, where its maintainers keep its people. Under the person's name with their
     * organizations, because a team is the organization's and not something a Bot has. Not inside
     * Admin: a team's members and maintainers are mostly not admins. Admin draws the same pages in
     * its own frame at /admin/teams, for an admin who opens them from there.
     */
    id: "teams",
    label: "Teams",
    to: "/teams",
    icon: IconUsersGroup,
    section: "account",
    teamOnly: true,
  },
  {
    id: "admin",
    label: "Admin",
    to: "/admin",
    icon: IconShieldLock,
    section: "account",
    adminOnly: true,
  },
  {
    id: "settings",
    label: "Settings",
    to: "/settings",
    icon: IconSettings,
    section: "account",
  },
];

/**
 * The destinations this person may open, in order. Admin is in every edition, for an admin: in the
 * personal edition that is the one person, whom single-user mode makes the admin. The personal
 * edition also lists what the team edition adds, right after Admin, and has no Memory (see
 * `offersMemory`) and no Teams.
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
  )
    .filter(
      (item) =>
        item.kind === "dialog" || !item.adminOnly || isOrganizationAdmin(role),
    )
    .filter(
      (item) => item.kind === "dialog" || !item.teamOnly || edition === "team",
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
 * `navigationFor` the signed-in person, on this deployment's edition. Memory and Teams wait for the
 * edition, so the personal edition never shows either for a moment.
 */
export function useNavigationItems(): readonly NavigationItem[] {
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const items = navigationFor(
    user?.role,
    capabilities?.edition ?? "team",
    capabilities?.hostedSignIn === true,
  );
  return capabilities ? items : beforeCapabilities(items);
}

/**
 * What the main menu lists before the edition is known: without the destinations that wait for it
 * (Memory, Teams). The frame drawn during the sign-in checks lists the same, so its strip has the
 * rows the real one starts with.
 */
export function beforeCapabilities(
  items: readonly NavigationItem[],
): readonly NavigationItem[] {
  return items.filter(
    (item) => item.kind === "dialog" || !(item.memoryOnly || item.teamOnly),
  );
}
