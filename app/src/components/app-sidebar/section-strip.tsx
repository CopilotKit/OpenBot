import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { BrandName } from "@/components/edition/brand-name";
import {
  type Icon,
  IconArrowsExchange,
  IconBrainFilled,
  IconCompassFilled,
  IconLayoutCollageFilled,
  IconLogout,
} from "@/components/icons";
import {
  IconStripApps,
  IconStripAppsOpen,
  IconStripBots,
  IconStripBotsOpen,
  IconStripConversations,
  IconStripConversationsOpen,
  IconStripRoutines,
  IconStripRoutinesOpen,
  IconStripSkills,
  IconStripSkillsOpen,
} from "@/components/icons/strip";
import { Strip, StripItem } from "@/components/layout/strip";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import { OrganizationMenuItems } from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { useSidebar } from "@/components/ui/sidebar";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { formatHotkey, getHotkey, hotkeyCombos } from "@/lib/hotkeys/hotkeys";
import {
  isNavigationLink,
  type NavigationLink,
  useNavigationItems,
} from "@/lib/navigation";
import {
  useOrganizationChoices,
  useWaitingInvitationCount,
} from "@/lib/organizations/queries";
import {
  CONVERSATIONS,
  type SectionId,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { BotsNavBadge } from "../bot-profile/attention";
import { RecordingDot, useLiveRecording } from "../browser/browser-nav-item";
import { ChiefOfStaffNavBadge } from "../chief-of-staff/needs-you-count";
import { navigationRender } from "../edition/team-features-dialog";
import {
  AccountMenu,
  AccountRow,
  accountMenuClassName,
  accountMenuItemClassName,
  StripVersion,
} from "./account-label";
import { HelpMenu } from "./help-menu";
import { useSignOut } from "./use-sign-out";

/**
 * Each section's faces on the strip. Five are the design's own drawings, an outline and a filled
 * face for the open one (components/icons/strip.tsx). The Chief of Staff, Memory and Artifacts keep
 * the icon the menu gives them, and fill it the same way while open. Every section has a filled face to open to
 * (tests/strip-faces.test.tsx).
 */
export const STRIP_FACES: Partial<
  Record<SectionId, { icon?: Icon; openIcon: Icon }>
> = {
  [CONVERSATIONS]: {
    icon: IconStripConversations,
    openIcon: IconStripConversationsOpen,
  },
  "chief-of-staff": { openIcon: IconCompassFilled },
  bots: { icon: IconStripBots, openIcon: IconStripBotsOpen },
  routines: { icon: IconStripRoutines, openIcon: IconStripRoutinesOpen },
  memory: { openIcon: IconBrainFilled },
  skills: { icon: IconStripSkills, openIcon: IconStripSkillsOpen },
  artifacts: { openIcon: IconLayoutCollageFilled },
  connections: { icon: IconStripApps, openIcon: IconStripAppsOpen },
};

/** OpenBot's orb at the top of the strip. It goes home, as the product's name did. */
function HomeOrb() {
  return (
    <Link
      aria-label={appConfig.brand.productName}
      className="flex size-10 items-center justify-center rounded-full outline-hidden ring-sidebar-ring focus-visible:ring-2"
      to="/"
    >
      <div aria-hidden="true">
        <AgentOrb size="28px" />
      </div>
    </Link>
  );
}

/**
 * A section with a panel (Conversations, Bots). Conversations' icon opens its panel without leaving
 * the page. A section with a page of its own (Bots, `to`) opens that page with its panel beside it,
 * as Claude's Projects and ChatGPT's GPTs open their full page while the sidebar keeps the short
 * list: the Bots page is the one place that says which Bots are yours, shared with you or included
 * with OpenBot, and the strip was the main menu's only way there that was missing. On the section
 * that is already open, on its own page, with its panel showing, the icon hides the panel, and
 * shows it again.
 *
 * In a narrow window the sheet holds the strip and the panel together: Conversations switches the
 * panel and the sheet stays; Bots is a link, so the sheet closes on the page it opens, as it does for
 * every page, and opens again on the Bots panel.
 */
function PanelItem({
  id,
  label,
  icon,
  end,
  to,
}: {
  id: SectionId;
  label: string;
  icon: Icon;
  end?: ReactNode;
  to?: string;
}) {
  const { section, page, show } = useOpenSection();
  const { open, setOpen, isMobile } = useSidebar();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const current = section === id;
  // Away from its page, the press goes there, and the panel opens beside it however it was left.
  const away = to !== undefined && pathname !== to;
  return (
    <StripItem
      active={current}
      // Kept open over a page no section owns, or opened over another's, it is not that page.
      aria-current={to !== undefined && page === id ? "page" : undefined}
      end={end}
      icon={STRIP_FACES[id]?.icon ?? icon}
      label={label}
      openIcon={STRIP_FACES[id]?.openIcon}
      onClick={() => {
        // A narrow window's sheet shows the strip and the panel together: nothing to fold.
        if (!isMobile) setOpen(current && !away ? !open : true);
        /*
         * After opening the panel, not before: on a page whose section has none (Routines), opening
         * it asks the frame for a section that has one, which is Conversations. The last section
         * asked for is the one that opens, and it is this one. Going to the section's page opens it
         * too, as arriving on any page does.
         */
        show(id);
      }}
      render={to === undefined ? undefined : <Link to={to} />}
    />
  );
}

/** One of the main menu's destinations with no panel, as a section whose pages it opens. */
function PageItem({ item }: { item: NavigationLink }) {
  const { section, page, show } = useOpenSection();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const recording = useLiveRecording();
  // Skills says when a recording is live: teaching a Bot a task is how a skill is recorded.
  const recordingHere = item.id === "skills" ? recording : null;
  return (
    <StripItem
      active={section === item.id}
      // Kept open for a page no section owns, it is not that page: shown open, not said current.
      aria-current={page === item.id ? "page" : undefined}
      end={
        // The Chief of Staff carries the count of what is under its Needs you, as Bots does.
        item.id === "chief-of-staff" ? (
          <ChiefOfStaffNavBadge onIcon />
        ) : recordingHere ? (
          <RecordingDot {...recordingHere} />
        ) : null
      }
      icon={STRIP_FACES[item.id]?.icon ?? item.icon}
      label={item.label}
      openIcon={STRIP_FACES[item.id]?.openIcon}
      /*
       * Already on its page, the link goes nowhere, so the page cannot hand the strip back: a
       * panel opened over it (Bots on Routines) kept its icon lit and Routines could not be chosen.
       * Opening the section here does what arriving on the page would have.
       */
      onClick={() => {
        if (pathname === item.to) show(item.id);
      }}
      render={<Link to={item.to} />}
      tooltip={recordingHere?.label}
    />
  );
}

/**
 * OpenBot Desktop with OpenBot on this computer, in a desktop app that can connect elsewhere: the
 * way to an OpenBot that runs somewhere else, OpenBot Cloud or a company's own, where Sign out sits
 * when there is a sign-in. Nobody signed in here, so there is no Sign out to look for. It opens
 * Settings → Computer at Connection, whose rows say what each choice does before anything happens.
 */
function ConnectInsteadItem() {
  const connection = useQuery({
    ...desktopConnectionQueryOptions(),
    enabled: desktopShell() !== null,
  }).data;
  if (connection?.mode !== "local" || !connection.canConnect) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className={accountMenuItemClassName}
        render={
          <Link hash={COMPUTER_SECTION.connection} to="/settings/computer" />
        }
      >
        <IconArrowsExchange />
        Connect to an OpenBot
      </DropdownMenuItem>
    </>
  );
}

/**
 * The account at the strip's foot, and the menu it opens. Whose account it is (name and email),
 * then a short list: the organization being worked in, which opens the switcher; Settings; Help,
 * which holds Get the desktop app, Get troubleshooting logs and the version; and Sign out. With
 * OpenBot on this computer, there is no sign-in to end: the row says where OpenBot runs, and
 * Connect to an OpenBot takes Sign out's place.
 *
 * Settings is the one entry for an admin too, and Admin is not listed beside it: Settings opens on
 * Personal, and the switch at the top of its sidebar goes to Admin in one press
 * (`SettingsAreaSwitch`), as Notion and Linear put a workspace's admin pages inside their one
 * Settings (Atai, #openbot-dogfooding, 2026-12-09). Admin stays in the shared list, so the switch,
 * the command menu and its own addresses still find it.
 *
 * OpenBot for Business is offered only outside a shared organization: somebody working in one
 * already has what it describes.
 */
function StripAccount() {
  const navigation = useNavigationItems();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  // Where OpenBot lists no organizations, the menu has none at all.
  const organizationChoices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  const switchOrganization = useSwitchOrganization();
  const { setOpenMobile } = useSidebar();
  const settingsHotkey = getHotkey("settings");
  const settingsCombo = hotkeyCombos(settingsHotkey)[0];
  const settingsKeys = settingsCombo ? formatHotkey(settingsCombo) : null;
  const macShortcut = settingsKeys?.[0] === "⌘";
  const settingsShortcut = settingsKeys?.join(macShortcut ? "" : "+");
  const settingsAriaShortcut = settingsKeys
    ? `${macShortcut ? "Meta" : "Control"}+${settingsKeys.at(-1)}`
    : undefined;
  const inSharedOrganization =
    organizationChoices?.organizations.some(
      (organization) =>
        organization.id === organizationChoices.currentId &&
        !organization.personal,
    ) ?? false;
  return (
    <AccountMenu>
      <DropdownMenuContent
        align="end"
        className={accountMenuClassName}
        side="right"
        sideOffset={8}
      >
        <AccountRow />
        <DropdownMenuSeparator />
        {organizationChoices ? (
          <OrganizationMenuItems
            choices={organizationChoices}
            invitationsWaiting={invitationsWaiting}
            itemClassName={accountMenuItemClassName}
            onNew={() => {
              // A narrow window's sheet would wait behind the dialog.
              setOpenMobile(false);
              openNewOrganization();
            }}
            switching={switchOrganization}
          />
        ) : null}
        {navigation
          .filter((item) => item.section === "account")
          .filter((item) => item.id !== "admin")
          .filter((item) => item.kind !== "dialog" || !inSharedOrganization)
          .map((item) => (
            <DropdownMenuItem
              aria-keyshortcuts={
                item.id === "settings" ? settingsAriaShortcut : undefined
              }
              className={accountMenuItemClassName}
              key={item.id}
              nativeButton={item.kind === "dialog"}
              // A link closes a narrow window's sheet as it is followed; a dialog has to close it
              // itself, or the sheet waits behind the dialog.
              render={navigationRender(
                item,
                item.kind === "dialog"
                  ? { onClick: () => setOpenMobile(false) }
                  : {},
              )}
            >
              <item.icon />
              <BrandName>{item.label}</BrandName>
              {item.id === "settings" && settingsShortcut ? (
                <DropdownMenuShortcut
                  aria-hidden="true"
                  className="whitespace-nowrap tracking-normal"
                >
                  {settingsShortcut}
                </DropdownMenuShortcut>
              ) : null}
            </DropdownMenuItem>
          ))}
        <HelpMenu itemClassName={accountMenuItemClassName} />
        {signOutOffered ? null : <ConnectInsteadItem />}
        {signOutOffered ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={accountMenuItemClassName}
              disabled={signOut.pending}
              onClick={signOut.run}
            >
              <IconLogout />
              Sign out
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </AccountMenu>
  );
}

/**
 * The app's strip: the orb, Conversations, the main menu's destinations in the shared list's order
 * (`lib/navigation.ts`), and the account at the foot, with the release the server runs under it on
 * OpenBot Cloud. Conversations switches the panel and leaves the page alone; Bots opens its page with
 * its panel beside it; any other opens its page.
 */
export function SectionStrip() {
  const navigation = useNavigationItems();
  return (
    <Strip
      footer={
        <>
          <StripAccount />
          <StripVersion />
        </>
      }
      header={<HomeOrb />}
    >
      <PanelItem
        icon={IconStripConversations}
        id={CONVERSATIONS}
        label="Conversations"
      />
      {navigation
        .filter(isNavigationLink)
        .filter((item) => item.section === "primary")
        .map((item) =>
          sectionHasPanel(item.id) ? (
            <PanelItem
              // What waits on you across every Bot; the Bots panel puts a dot on each.
              end={item.id === "bots" ? <BotsNavBadge onIcon /> : undefined}
              icon={item.icon}
              id={item.id}
              key={item.id}
              label={item.label}
              to={item.to}
            />
          ) : (
            <PageItem item={item} key={item.id} />
          ),
        )}
    </Strip>
  );
}
