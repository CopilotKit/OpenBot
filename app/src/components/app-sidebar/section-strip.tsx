import {
  type Icon,
  IconArrowsExchange,
  IconLogout,
  IconMessages,
} from "@/components/icons";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { BrandName } from "@/components/edition/brand-name";
import {
  Strip,
  StripItem,
  stripItemClassName,
} from "@/components/layout/strip";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import { OrganizationMenuItems } from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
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
  HOME,
  type SectionId,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { BotsNavBadge } from "../bot-profile/attention";
import { RecordingDot, useLiveRecording } from "../browser/browser-nav-item";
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
 * The strip's own short names, where a section's name is too long to sit under its icon in a narrow
 * strip. Only the strip says them: the panel or page each opens keeps its full name.
 */
const STRIP_NAMES: Partial<Record<string, string>> = {
  [CONVERSATIONS]: "Chats",
};

/**
 * OpenBot's orb at the top of the strip. It goes home, as the product's name did, and home is a
 * section like the others: on it the orb is drawn open, as a section's icon is, and Home's panel is
 * beside the strip. Pressed on home, it opens that panel again if it was hidden or another section's
 * was showing.
 */
function HomeOrb() {
  const { section, page, show } = useOpenSection();
  const { setOpen, isMobile } = useSidebar();
  const open = section === HOME;
  return (
    <Link
      aria-current={page === HOME ? "page" : undefined}
      aria-label={appConfig.brand.productName}
      // The open bar at the strip's left edge, level with the sections' bars: 10px left of the
      // centered square, where the account's is 6px.
      className={cn(stripItemClassName, "data-active:before:-left-2.5")}
      data-active={open ? "" : undefined}
      onClick={() => {
        // A narrow window's sheet shows the strip and the panel together: nothing to open.
        if (!isMobile) setOpen(true);
        show(HOME);
      }}
      to="/"
    >
      <div aria-hidden="true">
        <AgentOrb size="28px" />
      </div>
    </Link>
  );
}

/**
 * A section with a panel (Conversations, Bots): its icon opens the panel without leaving the page; on
 * the section that is already open with its panel showing, it hides the panel, and shows it again.
 */
function PanelItem({
  id,
  label,
  icon,
  end,
}: {
  id: SectionId;
  label: string;
  icon: Icon;
  end?: ReactNode;
}) {
  const { section, show } = useOpenSection();
  const { open, setOpen, isMobile } = useSidebar();
  const current = section === id;
  return (
    <StripItem
      active={current}
      end={end}
      icon={icon}
      label={label}
      onClick={() => {
        // A narrow window's sheet shows the strip and the panel together: nothing to fold.
        if (!isMobile) setOpen(current ? !open : true);
        /*
         * After opening the panel, not before: on a page whose section has none (Routines), opening
         * it asks the frame for a section that has one, which is Conversations. The last section
         * asked for is the one that opens, and it is this one.
         */
        show(id);
      }}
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
      end={recordingHere ? <RecordingDot {...recordingHere} /> : null}
      icon={item.icon}
      label={STRIP_NAMES[item.id] ?? item.label}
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
 * then a short list: the organization being worked in, which opens the switcher; the account's
 * pages (Admin for an admin, Settings); Help, which holds Get the desktop app, Get troubleshooting
 * logs and the version; and Sign out. With OpenBot on this computer, there is no sign-in to end:
 * the row says where OpenBot runs, and Connect to an OpenBot takes Sign out's place.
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
          .filter((item) => item.kind !== "dialog" || !inSharedOrganization)
          .map((item) => (
            <DropdownMenuItem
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
              variant="destructive"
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
 * OpenBot Cloud. A section with a panel switches the panel and leaves the page alone; any other
 * opens its page.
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
        icon={IconMessages}
        id={CONVERSATIONS}
        label={STRIP_NAMES[CONVERSATIONS] ?? "Conversations"}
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
              label={STRIP_NAMES[item.id] ?? item.label}
            />
          ) : (
            <PageItem item={item} key={item.id} />
          ),
        )}
    </Strip>
  );
}
