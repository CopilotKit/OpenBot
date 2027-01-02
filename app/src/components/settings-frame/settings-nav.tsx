import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import {
  type Icon,
  IconAdjustments,
  IconAnalytics,
  IconBell,
  IconBolt,
  IconCreditCard,
  IconOrganization,
  IconPlug,
  IconShield,
  IconStack2,
} from "@/components/icons";
import { routeExists } from "@/components/layout/redesign-page";
import { useCurrentOrganizationName } from "@/lib/organizations/queries";
import { useSectionFacts } from "./access";
import { InvitationCount } from "./invitation-count";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionAddress,
  sectionOf,
  sectionShown,
} from "./places";

const ICONS: Record<SettingsSection["id"], Icon> = {
  general: IconAdjustments,
  notifications: IconBell,
  "every-bot": IconStack2,
  connectors: IconPlug,
  organization: IconOrganization,
  billing: IconCreditCard,
  usage: IconAnalytics,
  admin: IconShield,
  // The same glyph as Admin settings' Bots row, which opens the same page.
  "bot-admin": IconBolt,
};

/**
 * SETTINGS' NAVIGATION, in the new design's second column: "Settings", then what is yours (General,
 * Notifications, Every Bot, Connectors), then, under the organization's name, what is the
 * organization's (Organization, Billing, Usage, Admin settings for an admin, and Bot admin for an
 * admin and anybody who looks after a Bot). A section with no
 * page in this app yet is left out, and so is one whose page would send this person back
 * (`sectionShown`: no organization in the personal edition, no Usage without token counts). Each is
 * a link, so the browser's history and a new tab work as
 * they do everywhere; the current one is `aria-current="page"`.
 */
export function SettingsNav() {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const facts = useSectionFacts();
  const organizationName = useCurrentOrganizationName();
  const exists = (path: string) => routeExists(router, path);
  const current = sectionOf(pathname, exists);

  const shown = SETTINGS_SECTIONS.flatMap((section) => {
    if (!sectionShown(section, facts)) return [];
    const to = sectionAddress(section, exists);
    return to ? [{ section, to }] : [];
  });
  const yours = shown.filter(({ section }) => !section.organization);
  const organization = shown.filter(({ section }) => section.organization);

  const entry = ({ section, to }: { section: SettingsSection; to: string }) => {
    const Glyph = ICONS[section.id];
    const here = current?.id === section.id;
    return (
      <Link
        /*
         * Which entry is current is `sectionOf`'s answer alone. The router's own would mark it too, by
         * prefix (General's /settings under every Settings page), and its mark wins over ours: held
         * to the exact address, it can only agree.
         */
        activeOptions={{ exact: true, includeSearch: false }}
        aria-current={here ? "page" : undefined}
        className="settings-nav-item"
        data-section={section.id}
        key={section.id}
        to={to}
      >
        <Glyph />
        <span>{section.title}</span>
        {section.id === "organization" ? <InvitationCount /> : null}
      </Link>
    );
  };

  return (
    <nav aria-label="Settings" className="settings-nav">
      <div className="settings-nav-brand">Settings</div>
      <div className="settings-nav-list">{yours.map(entry)}</div>
      {organization.length > 0 ? (
        <>
          <div className="settings-nav-label">
            {organizationName ?? "Organization"}
          </div>
          <div className="settings-nav-list">{organization.map(entry)}</div>
        </>
      ) : null}
    </nav>
  );
}
