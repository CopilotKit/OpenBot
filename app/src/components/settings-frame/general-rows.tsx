import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import {
  type Icon,
  IconAdjustments,
  IconAnalytics,
  IconArrowsExchange,
  IconBell,
  IconCanvas,
  IconChevronRight,
  IconCreditCard,
  IconDownload,
  IconHelpCircle,
  IconLayoutGrid,
  IconListCheck,
  IconLogout,
  IconOrganization,
  IconPlug,
  IconShield,
  IconShieldKey,
  IconStack2,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { routeExists } from "@/components/layout/redesign-page";
import { OrganizationAvatar } from "@/components/organizations/organization-avatar";
import {
  accountSubmenuClassName,
  organizationLabel,
} from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import { ThemeRow } from "@/components/settings/theme-row";
import { SkinPicker } from "@/skins/skin-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { embedConfig } from "@/lib/embed/config";
import {
  useCurrentOrganizationName,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import { initialsOf } from "@/lib/organizations/words";
import { setupWords, useSectionFacts, useSetup } from "./access";
import { InvitationCount } from "./invitation-count";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionAddress,
  sectionShown,
} from "./places";

type Row = {
  key: string;
  title: string;
  icon: Icon;
  to: readonly string[];
  /** Only on a phone, where Settings is this one list and has no navigation beside it. */
  phone?: boolean;
  /** Drawn before the chevron: Organization's count of invitations waiting. */
  after?: ReactNode;
  /** The navigation's section this row stands for on a phone, shown only where it is (`sectionShown`). */
  section?: SettingsSection;
};

const SECTION_ICONS: Record<SettingsSection["id"], Icon> = {
  general: IconAdjustments,
  notifications: IconBell,
  "every-bot": IconStack2,
  connectors: IconPlug,
  organization: IconOrganization,
  billing: IconCreditCard,
  usage: IconAnalytics,
  admin: IconShield,
};

const fromSection = (id: SettingsSection["id"]): Row => {
  const section = SETTINGS_SECTIONS.find((one) => one.id === id);
  if (!section) throw new Error(`No settings section ${id}`);
  return {
    key: section.id,
    title: section.title,
    icon: SECTION_ICONS[section.id],
    to: section.to,
    phone: true,
    section,
  };
};

/**
 * THE PERSON'S OWN ROW, first on General: their initials, name and address, opening Your profile
 * (their name and standing instructions). Until who they are has loaded, nothing.
 */
export function ProfileRow() {
  const user = useQuery(currentUserQueryOptions()).data;
  if (!user) return null;
  const name = user.needsName ? "" : (user.name?.trim() ?? "");
  return (
    <Item
      data-pref="profile"
      render={(props) => <Link to="/settings/profile" {...props} />}
      size="sm"
    >
      <ItemMedia>
        <span aria-hidden className="profile-initials">
          {initialsOf({ name: name || null, email: user.email })}
        </span>
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name || user.email}</ItemTitle>
        {name ? <ItemDescription>{user.email}</ItemDescription> : null}
      </ItemContent>
      <IconChevronRight className="icon-chevron-right" />
    </Item>
  );
}

/**
 * GENERAL'S LISTS in the new design: the person's own row, Preferences (Appearance, Account access, Import, Help), then on a
 * phone what the navigation holds on a desktop (Notifications; Your Bots; the organization's own),
 * then, under the organization's name, Explore Bots, Artifacts and Inbox. Each row goes to the page
 * that already does it; a row whose page this app doesn't have is left out.
 */
export function GeneralRows() {
  const router = useRouter();
  const facts = useSectionFacts();
  const setup = useSetup();
  const organizationName = useCurrentOrganizationName();
  const exists = (path: string) => routeExists(router, path);

  const preferences: Row[] = [
    fromSection("notifications"),
    {
      key: "account-access",
      title: "Account access",
      icon: IconShieldKey,
      to: ["/settings/account-access", "/settings/vault"],
    },
    {
      key: "import",
      title: "Import",
      icon: IconDownload,
      to: ["/settings/import"],
    },
    {
      key: "help",
      title: "Help",
      icon: IconHelpCircle,
      to: ["/settings/help"],
    },
    /*
     * Setup, for the one person running OpenBot on their own computer who isn't an admin (an admin
     * finds it in Admin settings), with how many of its rows need something: as today's sidebar.
     */
    ...(setup.mayOpen && !facts.admin
      ? [
          {
            key: "setup",
            title: "Setup",
            icon: IconListCheck,
            to: ["/settings/setup"],
            after:
              setup.toFix > 0 ? (
                <span className="settings-suffix">
                  {setupWords(setup.toFix)}
                </span>
              ) : undefined,
          },
        ]
      : []),
  ];
  const yourBots: Row[] = [fromSection("every-bot"), fromSection("connectors")];
  const organization: Row[] = [
    { ...fromSection("organization"), after: <InvitationCount /> },
    fromSection("billing"),
    fromSection("usage"),
    fromSection("admin"),
    {
      key: "explore",
      title: "Explore Bots",
      icon: IconLayoutGrid,
      to: ["/bots"],
    },
    {
      key: "artifacts",
      title: "Artifacts",
      icon: IconCanvas,
      to: ["/artifacts"],
    },
    { key: "inbox", title: "Inbox", icon: IconListCheck, to: ["/inbox"] },
  ];

  const draw = (rows: Row[], lead?: ReactNode) => {
    const shown = rows.flatMap((row) => {
      if (row.section && !sectionShown(row.section, facts)) return [];
      const to = sectionAddress(
        { id: "general", title: row.title, to: row.to },
        exists,
      );
      return to ? [{ row, to }] : [];
    });
    if (shown.length === 0 && !lead) return null;
    return (
      <PageRows>
        {lead}
        {shown.map(({ row, to }) => (
          <Fragment key={row.key}>
            <Item
              className={row.phone ? "hidden phone:flex" : undefined}
              data-pref={row.key}
              render={(props) => <Link to={to} {...props} />}
              size="sm"
            >
              <ItemMedia variant="icon">
                <row.icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
              </ItemContent>
              {row.after}
              <IconChevronRight className="icon-chevron-right" />
            </Item>
          </Fragment>
        ))}
      </PageRows>
    );
  };

  const bots = draw(yourBots);
  return (
    <>
      <PageSection>
        <PageRows>
          <ProfileRow />
        </PageRows>
      </PageSection>
      <PageSection title="Preferences">
        {draw(
          preferences,
          <>
            <ThemeRow />
            {/* The skin beside Appearance, where the design puts how OpenBot looks. */}
            <SkinPicker />
          </>,
        )}
      </PageSection>
      {bots ? (
        <PageSection className="hidden phone:block" title="Your Bots">
          {bots}
        </PageSection>
      ) : null}
      <PageSection title={organizationName ?? "Organization"}>
        {draw(organization)}
      </PageSection>
      <AccountEnd />
    </>
  );
}

/**
 * THE LIST'S END ON A PHONE, where there is no rail and so no account menu: Switch organization and
 * Sign out, the design's last rows (`organizations` and `rail-signout`). Switch organization opens
 * the person's organizations, the current one checked, as the rail's menu lists them; it is left out
 * where there is no list to switch in (embedded, or while it loads). Sign out is left out where there
 * is no sign-in to end (`useSignOutOffered`). Nothing at all when neither is there.
 */
function AccountEnd() {
  const choices = useOrganizationChoices();
  const switching = useSwitchOrganization();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  const canSwitch = choices !== undefined && embedConfig() === undefined;
  if (!canSwitch && !signOutOffered) return null;
  return (
    <PageSection className="hidden phone:block">
      <PageRows>
        {canSwitch ? (
          <DropdownMenu modal={false}>
            <Item
              data-pref="switch-organization"
              // A row of the list, drawn as one, not the menu's own trigger slot.
              data-slot="item"
              render={<DropdownMenuTrigger />}
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconArrowsExchange />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Switch organization</ItemTitle>
              </ItemContent>
              <IconChevronRight className="icon-chevron-right" />
            </Item>
            {/* Above the row, clear of the phone's tab bar at the foot. */}
            <DropdownMenuContent
              align="end"
              className={accountSubmenuClassName}
              side="top"
            >
              <DropdownMenuRadioGroup
                onValueChange={(organizationId: string) =>
                  switching.run(organizationId)
                }
                value={choices.currentId}
              >
                {choices.organizations.map((organization) => (
                  <DropdownMenuRadioItem
                    // The rail's account menu's rows (organization-menu.tsx), room on the right for the check.
                    className="gap-2 px-2 py-1.5 pr-8"
                    closeOnClick
                    disabled={switching.pending}
                    key={organization.id}
                    value={organization.id}
                  >
                    <OrganizationAvatar organization={organization} />
                    <span className="min-w-0 truncate">
                      {organizationLabel(organization)}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {signOutOffered ? (
          <Item
            data-pref="sign-out"
            onClick={signOut.run}
            render={<button disabled={signOut.pending} type="button" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconLogout />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {signOut.pending ? "Signing out…" : "Sign out"}
              </ItemTitle>
            </ItemContent>
          </Item>
        ) : null}
      </PageRows>
    </PageSection>
  );
}
