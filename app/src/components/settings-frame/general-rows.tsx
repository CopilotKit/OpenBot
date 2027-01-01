import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import {
  type Icon,
  IconAdjustments,
  IconAnalytics,
  IconBell,
  IconCanvas,
  IconChevronRight,
  IconCreditCard,
  IconDownload,
  IconHelpCircle,
  IconLayoutGrid,
  IconListCheck,
  IconOrganization,
  IconPlug,
  IconShield,
  IconShieldKey,
  IconStack2,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { routeExists } from "@/components/layout/redesign-page";
import { ThemeRow } from "@/components/settings/theme-row";
import { SkinPicker } from "@/skins/skin-picker";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useCurrentOrganizationName } from "@/lib/organizations/queries";
import { initialsOf } from "@/lib/organizations/words";
import { InvitationCount } from "./invitation-count";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionAddress,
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
  const user = useQuery(currentUserQueryOptions()).data;
  const organizationName = useCurrentOrganizationName();
  const admin = isOrganizationAdmin(user?.role);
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
  ];
  const yourBots: Row[] = [fromSection("every-bot"), fromSection("connectors")];
  const organization: Row[] = [
    { ...fromSection("organization"), after: <InvitationCount /> },
    fromSection("billing"),
    fromSection("usage"),
    ...(admin ? [fromSection("admin")] : []),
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
    </>
  );
}
