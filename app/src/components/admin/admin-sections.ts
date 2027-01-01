import { useQuery } from "@tanstack/react-query";
import type { LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import {
  IconBolt,
  IconBrain,
  IconBuildingBank,
  IconBulb,
  IconChartBar,
  IconChartPie,
  IconCloudCog,
  IconFileText,
  IconHistory,
  IconKey,
  IconLayoutGrid,
  IconLifebuoy,
  IconLockAccess,
  IconNotes,
  IconRadar,
  IconShieldCheck,
  IconUsers,
  IconUsersGroup,
  IconZoomQuestion,
} from "@/components/icons";
import { AI_PROVIDERS_TITLE } from "@/lib/ai-connection/paths";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  HISTORY_SYNC_SENTENCE,
  HISTORY_SYNC_TITLE,
} from "@/lib/import-sync/format";
import { useLearningOffered } from "@/lib/learning/queries";
import { asksForLicence } from "@/lib/licence/queries";
import {
  LICENSE_PATH,
  LICENSE_SENTENCE,
  LICENSE_TITLE,
} from "@/lib/licence/words";
import { managePaths } from "@/lib/manage-paths";
import { MANAGEMENT_SENTENCE } from "@/lib/management/format";
import {
  asksForManagement,
  managementQueryOptions,
} from "@/lib/management/queries";
import { primitive, VAULT } from "@/lib/primitives";
import {
  SUPPORT_ACCESS_SENTENCE,
  SUPPORT_ACCESS_TITLE,
} from "@/lib/support-access/words";

export type AdminEntry = {
  title: string;
  /** What the Admin overview says the page is for. The sidebar shows the title alone. */
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  linkOptions: LinkOptions;
};

export type AdminSection = { title: string; items: AdminEntry[] };

const team = managePaths("team");

/** The Admin page where an organization sets up its own company sign-in. */
export const IDENTITY_PROVIDERS_PATH = "/admin/identity-providers";

/** Admin's Automatic learning, there only where the organization has Learning (`learning` on the deployment). */
export const LEARNING_PATH = "/admin/learning";

/** Where an entry goes, as a path. */
const pathOf = (item: AdminEntry) => (item.linkOptions as { to?: string }).to;

/**
 * Admin's pages, grouped by the thing a Bot has that each one sets for everybody, in the fixed order
 * of `lib/primitives.ts`, then Vault, then the organization itself: its people and the teams they are
 * in, what they may do, and how they sign in. The sidebar and the overview both draw
 * this list, so the two can never disagree about where a page is.
 *
 * Conversations has no group: it is where work happens, not something to set. Memory has none
 * either, because there is nothing about it for an admin to set. Pages keep their addresses.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    title: primitive("routines").label,
    items: [
      {
        /*
         * Named for what it sets. Routines and goals are each person's own, so the one page under
         * Routines is Proactivity, and an entry titled "Routines" here opened a page with no routine
         * on it. The address is the one it always had.
         */
        title: "Proactivity",
        description:
          "Turn proactivity on or off, limit it, and see how often people start what Bots raise.",
        icon: IconRadar,
        linkOptions: { to: "/admin/proactive" },
      },
    ],
  },
  {
    title: primitive("skills").label,
    items: [
      {
        title: primitive("skills").label,
        description: "Create reusable instructions people can run with /.",
        icon: primitive("skills").icon,
        linkOptions: team.skills(),
      },
      {
        title: "Automatic learning",
        description:
          "Learn from finished conversations, review the skills it proposes, and choose whether people may share theirs.",
        icon: IconBulb,
        linkOptions: { to: LEARNING_PATH },
      },
    ],
  },
  {
    title: primitive("apps").label,
    items: [
      {
        title: team.pluginsLabel,
        description:
          "Connect services, choose which Bots can use them, and approve connectors.",
        icon: primitive("apps").icon,
        linkOptions: team.plugins(),
      },
    ],
  },
  {
    title: primitive("computer").label,
    items: [
      {
        title: "Computers",
        description:
          "Manage the computers that run Bot tools, when idle ones stop, and where they can connect.",
        icon: primitive("computer").icon,
        linkOptions: team.computers(),
      },
    ],
  },
  {
    title: primitive("approvals").label,
    items: [
      {
        title: primitive("approvals").label,
        description: "Choose which actions require approval for members’ Bots.",
        icon: primitive("approvals").icon,
        linkOptions: { to: "/admin/approvals" },
      },
      {
        title: "Boundaries",
        description: "Define actions that no Bot may take.",
        icon: IconShieldCheck,
        linkOptions: { to: "/admin/boundaries" },
      },
      {
        /* Which of the two above, or Permissions, decides an action: they are what it asks about. */
        title: "What would happen",
        description:
          "Ask what OpenBot would do if a Bot took an action, and see which control decides.",
        icon: IconZoomQuestion,
        linkOptions: { to: "/admin/what-if" },
      },
    ],
  },
  {
    title: primitive("activity").label,
    items: [
      {
        title: team.auditLabel,
        description:
          "Review actions taken in OpenBot and who took them, and record Bots' commands.",
        icon: primitive("activity").icon,
        linkOptions: team.audit(),
      },
    ],
  },
  {
    title: VAULT.label,
    items: [
      {
        title: team.credentialsLabel,
        description: "Manage this organization’s keys and tokens.",
        icon: VAULT.icon,
        linkOptions: team.credentials(),
      },
    ],
  },
  {
    title: "Organization",
    items: [
      {
        title: "People",
        description: "Review members, manage admin roles, and remove access.",
        icon: IconUsers,
        linkOptions: { to: "/admin/people" },
      },
      {
        title: "Teams",
        description: "Put people in teams, and give a team its own Bots.",
        icon: IconUsersGroup,
        /*
         * The page everybody opens at /teams, drawn here in Admin's frame so Admin stays open. An
         * admin does on it what the server lets an admin do, in either place.
         */
        linkOptions: { to: "/admin/teams" },
      },
      {
        title: "Permissions",
        description:
          "Choose what people may do with Bots, for everybody and per role or group.",
        icon: IconLockAccess,
        linkOptions: { to: "/admin/permissions" },
      },
      {
        title: "Artifacts",
        description:
          "Choose whether artifacts can have public links or be shared outside the organization, and how long versions are kept.",
        icon: IconFileText,
        linkOptions: { to: "/admin/artifacts" },
      },
      {
        /* Beside Artifacts: both are what Bots put in front of people. */
        title: "UI components",
        description:
          "Manage custom components that Bots can display in conversations.",
        icon: IconLayoutGrid,
        linkOptions: { to: "/admin/components" },
      },
      {
        title: HISTORY_SYNC_TITLE,
        description: HISTORY_SYNC_SENTENCE,
        icon: IconHistory,
        linkOptions: { to: "/admin/history-sync" },
      },
      {
        title: "Identity providers",
        description:
          "Configure your company’s sign-in provider for each email domain, and require SSO.",
        icon: IconBuildingBank,
        linkOptions: { to: IDENTITY_PROVIDERS_PATH },
      },
      {
        title: AI_PROVIDERS_TITLE,
        description:
          "See which provider serves your Bots' models, and choose which models they may use.",
        icon: IconBrain,
        linkOptions: { to: "/admin/providers" },
      },
    ],
  },
];

/**
^ * Managed updates: connecting a self-hosted OpenBot to CopilotKit's management service. Not in
 * {@link ADMIN_SECTIONS}, because it applies only where the server says so (the team edition a
 * company runs itself, in the organization `default`); {@link adminSections} adds it there.
 */
export const MANAGEMENT_ENTRY: AdminEntry = {
  title: "Managed updates",
  description: MANAGEMENT_SENTENCE,
  icon: IconCloudCog,
  linkOptions: { to: "/admin/management" },
};

/**
 * License: when the license of an OpenBot a company runs itself ends. Not in {@link ADMIN_SECTIONS},
 * because only an OpenBot with one to read has it (`licenceStatus` on the deployment);
 * {@link adminSections} puts it at the end of the organization's there, before Managed updates.
 */
export const LICENSE_ENTRY: AdminEntry = {
  title: LICENSE_TITLE,
  description: LICENSE_SENTENCE,
  icon: IconKey,
  linkOptions: { to: LICENSE_PATH },
};

/**
 * Usage: how many tokens the organization's model calls used. Not in {@link ADMIN_SECTIONS},
 * because only an OpenBot that keeps the counts answers it (`tokenUsage` on the deployment);
 * {@link adminSections} adds it to Activity there, after the trail: both are the record of what
 * Bots did.
 */
export const USAGE_ENTRY: AdminEntry = {
  title: "Usage",
  description:
    "See how many tokens people, teams, Bots and models used, by day, week or month.",
  icon: IconChartBar,
  linkOptions: { to: "/admin/usage" },
};

/** Admin's screen for the instructions every Bot in the organization follows. */
export const ORGANIZATION_INSTRUCTIONS_PATH = "/admin/instructions";

/**
 * Instructions for every Bot: what the organization tells every Bot, above each Bot's role and each
 * person's own instructions. Not in {@link ADMIN_SECTIONS}, because only an OpenBot that keeps them
 * serves them (`organizationInstructions` on the deployment); {@link adminSections} puts it under
 * the organization there, after Permissions: what people may do, then what every Bot is told.
 */
export const ORGANIZATION_INSTRUCTIONS_ENTRY: AdminEntry = {
  title: "Instructions for every Bot",
  description:
    "Tell every Bot in the organization how to work, in every conversation.",
  icon: IconNotes,
  linkOptions: { to: ORGANIZATION_INSTRUCTIONS_PATH },
};

/**
 * Admin's pages, with Managed updates at the end of the organization's when it applies, without
 * Identity providers on OpenBot by CopilotKit (`hostedSignIn`): people sign in there with their
 * CopilotKit account, so an organization has no identity provider of its own to set up. And with
 * Usage under Activity where the server keeps token counts. Without Automatic learning where the
 * organization has no Learning (`learning`), as if Admin had never had it: a group it leaves empty
 * goes too, so no heading stands over nothing. And with Instructions for every Bot after Permissions
 * where the server keeps them, and License before Managed updates where there is one to read.
 */
export function adminSections(
  management: boolean,
  hosted = false,
  tokenUsage = false,
  learning = true,
  organizationInstructions = false,
  license = false,
): readonly AdminSection[] {
  if (
    !management &&
    !hosted &&
    !tokenUsage &&
    learning &&
    !organizationInstructions &&
    !license
  )
    return ADMIN_SECTIONS;
  return ADMIN_SECTIONS.map((section): AdminSection => {
    const kept = learning
      ? section
      : {
          ...section,
          items: section.items.filter((item) => pathOf(item) !== LEARNING_PATH),
        };
    if (kept.title === primitive("activity").label)
      return tokenUsage
        ? { ...kept, items: [...kept.items, USAGE_ENTRY] }
        : kept;
    if (kept.title !== "Organization") return kept;
    const shown = hosted
      ? kept.items.filter((item) => pathOf(item) !== IDENTITY_PROVIDERS_PATH)
      : kept.items;
    const items = organizationInstructions
      ? shown.flatMap((item) =>
          item.title === "Permissions"
            ? [item, ORGANIZATION_INSTRUCTIONS_ENTRY]
            : [item],
        )
      : shown;
    return {
      ...kept,
      items: [
        ...items,
        ...(license ? [LICENSE_ENTRY] : []),
        ...(management ? [MANAGEMENT_ENTRY] : []),
      ],
    };
  }).filter((section) => section.items.length > 0);
}

/**
 * Support access: letting OpenBot by CopilotKit support into the organization for a set time. Not in
 * {@link ADMIN_SECTIONS}, because it is part of Bot admin and shows only where Bot admin is offered
 * (`useBotAdmin`); {@link withSupportAccess} adds it at the end of the organization's there.
 */
export const SUPPORT_ACCESS_ENTRY: AdminEntry = {
  title: SUPPORT_ACCESS_TITLE,
  description: SUPPORT_ACCESS_SENTENCE,
  icon: IconLifebuoy,
  linkOptions: { to: "/admin/support-access" },
};

/** The sections, with Support access at the end of the organization's where Bot admin is offered. */
export function withSupportAccess(
  sections: readonly AdminSection[],
  offered: boolean,
): readonly AdminSection[] {
  if (!offered) return sections;
  return sections.map((section) =>
    section.title === "Organization"
      ? { ...section, items: [...section.items, SUPPORT_ACCESS_ENTRY] }
      : section,
  );
}

/**
 * Monthly spend: every Bot's spend this month against its limit, in the new design's Admin settings
 * (its `limits`, under Controls). Part of Bot admin, so only where Bot admin is offered; with the new
 * design off each Bot's limit stays on its own Overview, and Admin's sidebar is as it was.
 */
export const MONTHLY_SPEND_ENTRY: AdminEntry = {
  title: "Monthly spend",
  description: "See what each Bot spent this month against its limit.",
  icon: IconChartPie,
  linkOptions: { to: "/admin/spend" },
};

/** The sections, with Monthly spend at the end of the organization's where Bot admin is offered. */
export function withMonthlySpend(
  sections: readonly AdminSection[],
  offered: boolean,
): readonly AdminSection[] {
  if (!offered) return sections;
  return sections.map((section) =>
    section.title === "Organization"
      ? { ...section, items: [...section.items, MONTHLY_SPEND_ENTRY] }
      : section,
  );
}

const BOTS_ENTRY: AdminEntry = {
  title: "Bots",
  description: "Manage the Bots in this organization.",
  icon: IconBolt,
  linkOptions: { to: "/bot-admin" },
};

/**
 * The sections, with Bots first where Bot admin is offered: a group of its own above Routines, the
 * page an admin opens most there (asked for in dogfooding, Dec 28; it sat under Organization, near
 * the bottom). Where it isn't offered, the sections are as they were.
 */
export function withBotAdministration(
  sections: readonly AdminSection[],
  offered: boolean,
): readonly AdminSection[] {
  if (!offered) return sections;
  return [{ title: "Bots", items: [BOTS_ENTRY] }, ...sections];
}

/**
 * The sections the rail and the overview draw. Management is left out while its answer is loading
 * or failed, and wherever the server answers that it doesn't apply. Identity providers is left out
 * where the server says people sign in through OpenBot by CopilotKit; Admin's route has read that
 * answer before any of its pages draws (`admin/route.tsx`). Usage is there only where the server says
 * it keeps token counts. Automatic learning goes only once the server says the organization has no
 * Learning; Admin's route warms that answer before its pages draw, so it doesn't come and go.
 */
export function useAdminSections(): readonly AdminSection[] {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const asks = asksForManagement(capabilities);
  const management = useQuery({ ...managementQueryOptions(), enabled: asks });
  const learning = useLearningOffered();
  const botAdmin = useBotAdmin();
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const sections = adminSections(
    asks && management.data?.applies === true,
    capabilities.data?.hostedSignIn === true,
    capabilities.data?.tokenUsage === true,
    learning,
    capabilities.data?.organizationInstructions === true,
    asksForLicence(capabilities.data, role),
  );
  return withBotAdministration(withSupportAccess(sections, botAdmin), botAdmin);
}
