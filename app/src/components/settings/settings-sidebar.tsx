import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import {
  IconArrowLeft,
  IconBell,
  IconBrain,
  IconBuilding,
  IconChartBar,
  IconDevices,
  IconDownload,
  IconKey,
  IconLayoutGrid,
  IconListCheck,
  IconSettings,
  IconUsersGroup,
} from "@/components/icons";
import { CARD_BESIDE_PAGE } from "@/components/layout/section-panel";
import { SettingsAreaSwitch } from "@/components/settings/settings-area-switch";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { AI_PROVIDERS_TITLE } from "@/lib/ai-connection/paths";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useBackToApp } from "@/lib/history-trail";
import { managePaths } from "@/lib/manage-paths";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { primitive, VAULT } from "@/lib/primitives";
import { SESSIONS_PATH, SESSIONS_TITLE } from "@/lib/sessions/paths";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

export type SettingsGroup = "you" | "every-bot" | "openbot";

/** The sidebar's three groups, in order, and what each is called. */
export const SETTINGS_GROUPS: readonly { id: SettingsGroup; label: string }[] =
  [
    { id: "you", label: "You" },
    { id: "every-bot", label: "Every Bot" },
    { id: "openbot", label: "OpenBot" },
  ];

type SettingsSidebarItem = {
  group: SettingsGroup;
  /**
   * Whether this entry lights only on its own route.
   *
   * On for an entry whose path is a prefix of another's, which is the only reason to want it. Off
   * everywhere else, so an entry stays lit on the pages beneath it.
   */
  exact?: boolean;
  /** Shown only in the personal edition. */
  personalOnly?: boolean;
  /** Shown only where OpenBot signs people in, which is never the personal edition. */
  signIn?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  linkOptions: LinkOptions;
  title: string;
  setup?: boolean;
  /** Shown only where OpenBot lists the person's organizations, which is never the personal edition. */
  organization?: boolean;
  /** Shown only where the server keeps token counts (`tokenUsage` on the deployment). */
  tokenUsage?: boolean;
};

/**
 * Settings, for every Bot at once (`docs/how-openbot-works.md`), in three groups:
 *
 * - You: your account, where updates reach you, your Vault, the organization you work in and its
 *   teams, how many tokens your Bots used for you, what you import from other assistants, and your
 *   API keys.
 * - Every Bot: the AI they run on (AI providers), then what is set once for all of them, in the fixed
 *   order of `lib/primitives.ts`.
 *   Conversations is not here: it is where work happens, not something to set. Routines, Memory,
 *   Skills and Apps (Connections) are things you make and come back to, so they are in the main
 *   menu (`lib/navigation.ts`).
 * - OpenBot: what OpenBot itself has and needs, and the gallery of what a Bot can draw.
 *
 * An entry with nothing to set in this edition is left out: Activity in the team edition, where the
 * trail is an admin's (Admin → Activity).
 */
export const SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  {
    group: "you",
    title: "General",
    icon: IconSettings,
    /* `/settings` prefixes every other route here, and would otherwise light up on all of them. */
    exact: true,
    linkOptions: { to: "/settings" },
  },
  {
    /* Where updates go for every Bot at once; how much each Bot sends is on that Bot's page. */
    group: "you",
    title: "Notifications",
    icon: IconBell,
    linkOptions: { to: "/settings/notifications" },
  },
  {
    /* Your saved logins and, in the personal edition, your keys. No Bot sees what is in it. */
    group: "you",
    title: VAULT.label,
    icon: VAULT.icon,
    linkOptions: { to: "/settings/vault" },
  },
  {
    /* The organization the person is working in: its name, its members and its invitations. */
    group: "you",
    title: "Organization",
    icon: IconBuilding,
    organization: true,
    linkOptions: { to: "/settings/organization" },
  },
  {
    /*
     * The organization's teams, for everybody in it, right after the organization they are part of.
     * Not inside Admin only: a team's members and maintainers are mostly not admins. Admin draws the
     * same pages in its own frame at /admin/teams.
     */
    group: "you",
    title: "Teams",
    icon: IconUsersGroup,
    organization: true,
    linkOptions: { to: "/settings/teams" },
  },
  {
    /*
     * How many tokens your Bots used for you. Only where the server keeps token counts; an admin
     * sees everybody's in Admin → Usage. Before API keys, which stays last of You.
     */
    group: "you",
    title: "Usage",
    icon: IconChartBar,
    tokenUsage: true,
    linkOptions: { to: "/settings/usage" },
  },
  {
    /* Your conversations and setup from another assistant (ChatGPT, Claude, Grok), and again later. */
    group: "you",
    title: "Import",
    icon: IconDownload,
    linkOptions: { to: "/settings/import" },
  },
  {
    /*
     * Every browser and device signed in to your account, and signing the others out. Where
     * GitHub, Linear and ChatGPT keep it: with the account's sign-in and keys, so just before API
     * keys. Not in the personal edition, which signs nobody in.
     */
    group: "you",
    title: SESSIONS_TITLE,
    icon: IconDevices,
    signIn: true,
    linkOptions: { to: SESSIONS_PATH },
  },
  {
    /* The keys you make for your own scripts and programs, which use OpenBot as you. */
    group: "you",
    title: "API keys",
    icon: IconKey,
    linkOptions: { to: "/settings/api-keys" },
  },
  {
    /*
     * The AI every Bot runs on: each provider connected, with a page of its own. The same mark as
     * Admin → AI providers, which shows the organization's from the admin's side.
     */
    group: "every-bot",
    title: AI_PROVIDERS_TITLE,
    icon: IconBrain,
    linkOptions: { to: "/settings/providers" },
  },
  {
    /* The computer Bots work on, folders, what OpenBot runs here, and your Recorder browsers. */
    group: "every-bot",
    title: primitive("computer").label,
    icon: primitive("computer").icon,
    linkOptions: { to: "/settings/computer" },
  },
  {
    /* Whether Bots ask first, and rules for every Bot. Team settings are an admin's. */
    group: "every-bot",
    title: primitive("approvals").label,
    icon: primitive("approvals").icon,
    linkOptions: { to: "/settings/approvals" },
  },
  {
    group: "every-bot",
    title: managePaths("personal").auditLabel,
    icon: primitive("activity").icon,
    personalOnly: true,
    linkOptions: { to: "/settings/activity" },
  },
  {
    /* What the deployment has and still needs: onboarding's checklist, to come back to. */
    group: "openbot",
    title: "Setup",
    icon: IconListCheck,
    linkOptions: { to: "/settings/setup" },
    setup: true,
  },
  {
    /* The same mark Admin gives UI Components. It is the same subject seen from the other side. */
    group: "openbot",
    title: "Components gallery",
    icon: IconLayoutGrid,
    linkOptions: { to: "/settings/components-gallery" },
  },
];

/** The entries this edition has, in order. Setup is narrowed further by who may open it. */
export function settingsSidebarItems(
  edition: "team" | "personal",
): SettingsSidebarItem[] {
  return SETTINGS_SIDEBAR_ITEMS.filter(
    (item) =>
      (!item.personalOnly || edition === "personal") &&
      (!item.organization || edition === "team") &&
      (!item.signIn || edition === "team"),
  );
}

/**
 * The entries this person sees, and how many setup rows wait on them (counted beside Setup). The
 * sidebar draws them, and General lists them inside the phone app's native shell, which has no
 * sidebar (`settings-pages.tsx`).
 */
export function useSettingsItems(): {
  items: SettingsSidebarItem[];
  toFix: number;
} {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const canSetUp = mayOpenSetup(user, capabilities);
  /*
   * What an admin can act on, counted beside Setup: rows that need setup and say how. Onboarding
   * leaves the checklist out, so this is where an admin learns something is waiting on them. Never
   * asked for anybody else, who could not fix any of it.
   */
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: canSetUp,
  }).data;
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) => row.status === "needs_setup" && row.fix !== null,
        ).length
      : 0;
  const hasOrganization =
    (useOrganizationChoices()?.organizations.length ?? 0) > 0;
  const items = settingsSidebarItems(capabilities?.edition ?? "team").filter(
    (option) =>
      (!option.setup || canSetUp) &&
      (!option.organization || hasOrganization) &&
      (!option.tokenUsage || capabilities?.tokenUsage === true),
  );
  return { items, toFix };
}

export function SettingsSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const { items, toFix } = useSettingsItems();
  // Back to the page Settings was opened from, the conversation included; Home without one.
  const backToApp = useBackToApp();
  return (
    <Sidebar variant="inset" {...props}>
      {/*
       * The list is the left half of the page's card, as a section's panel is in the app
       * (`CARD_BESIDE_PAGE`): only the window's edge is on the sidebar's tint.
       */}
      <div className={cn("flex min-h-0 flex-1 flex-col", CARD_BESIDE_PAGE)}>
        {/* Matched to the app sidebar's header, as Admin's is. See admin-sidebar.tsx. */}
        <SidebarHeader className="h-12 p-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                render={(props) => (
                  <Link
                    {...appLinkOptions}
                    {...props}
                    onClick={(event) => {
                      backToApp(event);
                      props.onClick?.(event);
                    }}
                  >
                    <IconArrowLeft className="mr-2 h-4 w-4" />
                    Back to app
                  </Link>
                )}
              />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SettingsAreaSwitch area="personal" />
          {/*
           * Group outside menu, as Admin has it. The other way round nests a list item inside a div
           * inside the `ul`, which is not markup a list is allowed to be made of.
           */}
          {SETTINGS_GROUPS.map((group) => {
            const entries = items.filter((option) => option.group === group.id);
            if (entries.length === 0) return null;
            return (
              <SidebarGroup key={group.id}>
                <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                <SidebarMenu className="gap-px">
                  {entries.map((option) => (
                    <SidebarMenuItem key={option.title}>
                      <SidebarMenuButton
                        size="page"
                        render={(props) => (
                          <Link
                            {...option.linkOptions}
                            activeOptions={{ exact: option.exact ?? false }}
                            activeProps={{ className: "bg-foreground/5" }}
                            {...props}
                          >
                            <option.icon className="mr-2 h-4 w-4" />
                            {/* Cut short on one line in a narrow sidebar, never wrapped out of the row. */}
                            <span className="min-w-0 truncate">
                              {option.title}
                            </span>
                            {option.setup && toFix > 0 ? (
                              <span className="sr-only">
                                , {toFix} {toFix === 1 ? "needs" : "need"} setup
                              </span>
                            ) : null}
                          </Link>
                        )}
                      />
                      {option.setup && toFix > 0 ? (
                        <SidebarMenuBadge aria-hidden="true">
                          {toFix}
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            );
          })}
        </SidebarContent>
      </div>
      <SidebarRail />
    </Sidebar>
  );
}
