import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { OpenBotUpdateDot } from "@/components/admin/openbot-update-notice";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { BrandName } from "@/components/edition/brand-name";
import {
  type Icon,
  IconArrowsExchange,
  IconLogout,
  IconMessages,
} from "@/components/icons";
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
import { useOptionalSidebar, useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { useBackToApp } from "@/lib/history-trail";
import { formatHotkey, getHotkey, hotkeyCombos } from "@/lib/hotkeys/hotkeys";
import { isPlainClick } from "@/lib/link-clicks";
import {
  type NavigationLink,
  onTheStrip,
  sidebarNavigation,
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
  useLastConversation,
  useOpenSection,
} from "@/lib/sections";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { AttentionNotices } from "../bot-profile/attention";
import { RecordingDot, useLiveRecording } from "../browser/browser-nav-item";
import { navigationRender } from "../edition/team-features-dialog";
import {
  AccountMenu,
  AccountRow,
  accountMenuClassName,
  accountMenuItemClassName,
  largeAccountMenuItemClassName,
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

/** OpenBot's orb at the top of the strip. It goes home, as the product's name did. */
function HomeOrb() {
  return (
    <Link
      aria-label={appConfig.brand.productName}
      className="flex size-9 items-center justify-center rounded-full outline-hidden ring-sidebar-ring focus-visible:ring-2"
      to="/"
    >
      <div aria-hidden="true">
        <OpenBotOrb size="28px" />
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
      icon={icon}
      label={label}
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
  // Keep the recording indicator with Skills under Plugins.
  const recordingHere = item.id === "plugins" ? recording : null;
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
 * The account menu holds organization switching, help, and signing out.
 *
 * Also at the top right of the phone app's tab pages, where there is no sidebar
 * (`layout/native-shell-account.tsx`): opening below the avatar there, and named "Account". The
 * strip's Settings link has no strip to sit on there, so the menu lists Settings itself
 * (`withSettings`), and Settings lists Admin (`SettingsPageRows`).
 */
export function StripAccount({
  label,
  large = false,
  side = "right",
  withSettings = false,
}: {
  /** The button's name, in place of the person's (see `AccountMenu`). */
  label?: string;
  /** The button and the menu's rows at a thumb's size, for the phone app (see `AccountMenu`). */
  large?: boolean;
  /** Beside the strip, or below a page's header. */
  side?: "right" | "bottom";
  /** Settings as a row of the menu, where no strip beside it holds the link. */
  withSettings?: boolean;
} = {}) {
  const navigation = useNavigationItems();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  // Where OpenBot lists no organizations, the menu has none at all.
  const organizationChoices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  const switchOrganization = useSwitchOrganization();
  // No sidebar in the native shell, so no sheet to close.
  const setOpenMobile = useOptionalSidebar()?.setOpenMobile ?? (() => {});
  const itemClassName = large
    ? largeAccountMenuItemClassName
    : accountMenuItemClassName;
  const inSharedOrganization =
    organizationChoices?.organizations.some(
      (organization) =>
        organization.id === organizationChoices.currentId &&
        !organization.personal,
    ) ?? false;
  return (
    <AccountMenu label={label} large={large} side={side}>
      <DropdownMenuContent
        align="end"
        className={accountMenuClassName}
        side={side}
        sideOffset={8}
      >
        <AccountRow />
        <DropdownMenuSeparator />
        {organizationChoices ? (
          <OrganizationMenuItems
            choices={organizationChoices}
            invitationsWaiting={invitationsWaiting}
            itemClassName={itemClassName}
            onNew={() => {
              // A narrow window's sheet would wait behind the dialog.
              setOpenMobile(false);
              openNewOrganization();
            }}
            switching={switchOrganization}
          />
        ) : null}
        {navigation
          .filter(
            (item) =>
              item.section === "account" ||
              (withSettings && item.id === "settings"),
          )
          .filter((item) => item.kind !== "dialog" || !inSharedOrganization)
          .map((item) => (
            <DropdownMenuItem
              className={itemClassName}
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
        <HelpMenu itemClassName={itemClassName} />
        {signOutOffered ? null : <ConnectInsteadItem />}
        {signOutOffered ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={itemClassName}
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

export type SettingsArea = "settings" | "admin";

function SettingsRailLink({
  item,
  area,
}: {
  item: NavigationLink;
  area?: SettingsArea;
}) {
  const { open, setOpen, isMobile } = useSidebar();
  const descriptionId = useId();
  const admin = item.id === "admin";
  const label = admin ? "Admin settings" : item.label;
  const current = area === item.id;
  const settingsHotkey = getHotkey("settings");
  const settingsCombo = hotkeyCombos(settingsHotkey)[0];
  const settingsKeys = settingsCombo ? formatHotkey(settingsCombo) : null;
  const macShortcut = settingsKeys?.[0] === "⌘";
  const settingsAriaShortcut = settingsKeys
    ? `${macShortcut ? "Meta" : "Control"}+${settingsKeys.at(-1)}`
    : undefined;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            aria-current={current ? "page" : undefined}
            aria-describedby={admin ? descriptionId : undefined}
            aria-keyshortcuts={admin ? undefined : settingsAriaShortcut}
            aria-label={label}
            className={stripItemClassName}
            data-active={current ? "" : undefined}
            onClick={(event) => {
              if (current && !isMobile && !open && isPlainClick(event)) {
                event.preventDefault();
                setOpen(true);
              }
            }}
            to={item.to}
          />
        }
      >
        <item.icon aria-hidden="true" />
        {admin ? (
          <span className="absolute top-1 right-1 flex" id={descriptionId}>
            <OpenBotUpdateDot />
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipContent align="center" side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function ConfigurationLinks({ items }: { items: NavigationLink[] }) {
  const lastConversation = useLastConversation();
  const backToConversation = useBackToApp(lastConversation);
  const { setOpenMobile } = useSidebar();
  return (
    <>
      <StripItem
        icon={IconMessages}
        label="Chats"
        onClick={(event) => {
          if (lastConversation === "/") return;
          backToConversation(event);
          if (event.defaultPrevented) setOpenMobile(false);
        }}
        render={<Link to={lastConversation} />}
      />
      {items.map((item) => (
        <StripItem
          icon={item.icon}
          key={item.id}
          label={STRIP_NAMES[item.id] ?? item.label}
          render={<Link to={item.to} />}
        />
      ))}
    </>
  );
}

/** The shared rail. Settings areas link back to the app instead of toggling its panels. */
export function SectionStrip({ area }: { area?: SettingsArea }) {
  const navigation = useNavigationItems();
  const primary = sidebarNavigation(navigation).filter(onTheStrip);
  return (
    <Strip
      footer={
        <>
          <div className="flex w-full flex-col items-center gap-2">
            {navigation.map((item) =>
              item.section === "utility" ? (
                <SettingsRailLink area={area} item={item} key={item.id} />
              ) : null,
            )}
            <StripAccount />
          </div>
          <StripVersion />
        </>
      }
      header={<HomeOrb />}
    >
      {area ? (
        <ConfigurationLinks items={primary} />
      ) : (
        <>
          <AttentionNotices />
          <PanelItem icon={IconMessages} id={CONVERSATIONS} label="Chats" />
          {primary.map((item) =>
            sectionHasPanel(item.id) ? (
              <PanelItem
                icon={item.icon}
                id={item.id}
                key={item.id}
                label={STRIP_NAMES[item.id] ?? item.label}
                to={item.to}
              />
            ) : (
              <PageItem item={item} key={item.id} />
            ),
          )}
        </>
      )}
    </Strip>
  );
}
