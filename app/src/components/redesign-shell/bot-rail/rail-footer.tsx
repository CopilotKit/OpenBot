import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useAccountRowWords } from "@/components/app-sidebar/account-label";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import {
  IconArrowsExchange,
  IconBuilding,
  IconChevronRight,
  IconLogout,
  IconPencil,
  IconSettings,
  IconShieldLock,
} from "@/components/icons";
import { useSwitchDepartureRefusal } from "@/components/organizations/switch-guard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { useConnectElsewhereOffered } from "@/lib/desktop/queries";
import { embedConfig } from "@/lib/embed/config";
import { formatHotkey } from "@/lib/hotkeys/hotkeys";
import { useNavigationItems } from "@/lib/navigation";
import {
  useCurrentOrganizationName,
  useOrganizationChoices,
  useWaitingInvitationCount,
} from "@/lib/organizations/queries";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { BillingEntry, BillingHint } from "../settings-openers";
import { RailHint } from "./rail-hint";

/**
 * THE RAIL'S FOOT, pinned under the list however long it grows: usage, Settings, and the person's
 * account, whose menu opens beside the rail (profile, organization, account access, Settings, Sign
 * out, or in OpenBot Desktop with nobody signed in, Connect to an OpenBot). Each keeps its place when names are shown, the words appearing beside the same icons.
 */
export function RailFooter() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const settingsKeys = formatHotkey({ key: ",", mod: true }).join("");
  return (
    <div className="rail-bottom">
      {/*
       * The plan entry opens Settings at Billing, as the design's does (data-do="billing"); on the
       * free runs its ring says how many are used, and so does its hover card.
       */}
      <RailHint label={<BillingHint />}>
        <BillingEntry
          className="rail-usage"
          count
          labelClassName="rail-label"
        />
      </RailHint>
      <RailHint label={`Global settings  ${settingsKeys}`}>
        <Link
          aria-current={pathname === "/settings" ? "page" : undefined}
          aria-keyshortcuts="Meta+, Control+,"
          aria-label="Global settings"
          className="rail-gear"
          to="/settings"
        >
          <IconSettings aria-hidden="true" />
          <span className="rail-label">Settings</span>
        </Link>
      </RailHint>
      <RailAccount />
    </div>
  );
}

function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function RailAccount() {
  const person = useQuery(currentUserQueryOptions()).data;
  const row = useAccountRowWords();
  const choices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  const connectElsewhere = useConnectElsewhereOffered(signOutOffered);
  const [open, setOpen] = useState(false);
  const [triedSwitch, setTriedSwitch] = useState(false);
  const departure = useSwitchDepartureRefusal();
  const embedded = embedConfig() !== undefined;
  const warning = embedded ? undefined : departure;
  const business = useNavigationItems().find(
    (item) => item.id === "team-features",
  );
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const who = person?.name || person?.email || "";
  // The one name Settings shows too (lib/organizations/label.ts).
  const where = useCurrentOrganizationName();
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTriedSwitch(false);
      }}
      open={open}
    >
      <RailHint label={where ? `${who}, ${where}` : who}>
        <DropdownMenuTrigger
          aria-label={where ? `${who}, ${where}` : who}
          className="rail-account"
          id="railAccount"
        >
          {/* As in OrganizationAvatar, initials are decoration, outside the button's label. */}
          <i
            aria-hidden="true"
            className="rail-initials"
            data-initials={initialsOf(who)}
          />
          <span aria-hidden="true" className="rail-who">
            <bdi>{who}</bdi> {where ? <small>{where}</small> : null}
          </span>
        </DropdownMenuTrigger>
      </RailHint>
      {/*
       * The design's account panel (`accountPanel`): 264px, the profile, the organization with
       * Switch organization under its name, Account access, Settings, then Sign out. Its rows and
       * type are in rail.css (`.rail-account-menu`).
       */}
      <DropdownMenuContent
        align="end"
        // The design's panel width, not the trigger's or its longest row's; never past the window.
        className="rail-account-menu w-[min(264px,calc(100vw-16px))]"
        side="right"
        sideOffset={14}
      >
        <DropdownMenuItem
          data-row="profile"
          render={<Link to="/settings/profile" />}
        >
          <i aria-hidden="true" className="rail-account-initials">
            {row.initials}
          </i>
          <span className="rail-account-words">
            <b>
              <span className="sr-only">Edit profile </span>
              <bdi>{row.person}</bdi>
            </b>
            {row.under ? <em>{row.under}</em> : null}
          </span>
          <IconPencil aria-hidden="true" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {choices && organization ? (
          <DropdownMenuItem
            closeOnClick={!warning}
            data-row="organization"
            onClick={warning ? () => setTriedSwitch(true) : undefined}
            // Embedded, the sign-in is pinned to one organization: its settings, no switching.
            render={
              warning ? undefined : (
                <Link
                  to={
                    embedded
                      ? "/settings/organization"
                      : "/settings/organizations"
                  }
                />
              )
            }
          >
            <IconBuilding aria-hidden="true" />
            <span className="rail-account-words">
              <b>{where}</b>
              {!embedded ? <em>Switch organization</em> : null}
            </span>
            {invitationsWaiting ? (
              <span className="rail-account-count">
                <span aria-hidden="true">{invitationsWaiting}</span>
                <span className="sr-only">
                  , {invitationsWaiting} invitations waiting
                </span>
              </span>
            ) : null}
            <IconChevronRight aria-hidden="true" />
          </DropdownMenuItem>
        ) : null}
        {triedSwitch && warning ? (
          <p
            className="px-2 py-1 text-13 text-muted-foreground leading-normal"
            data-slot="organization-switch-refused"
            role="alert"
          >
            {warning}
          </p>
        ) : null}
        <DropdownMenuItem
          data-row="account-access"
          render={<Link to="/settings/account-access" />}
        >
          <IconShieldLock aria-hidden="true" />
          Account access
        </DropdownMenuItem>
        {/*
         * OpenBot for Business, where today's account menu offers it: the personal edition and OpenBot
         * Cloud (`navigationFor`). In the new design it is here, not on Home.
         */}
        {business ? (
          <DropdownMenuItem
            data-row="business"
            onClick={() => openTeamFeatures("account_menu")}
          >
            <OpenBotLogo />
            {business.label}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem data-row="settings" render={<Link to="/settings" />}>
          <IconSettings aria-hidden="true" />
          Settings
        </DropdownMenuItem>
        {signOutOffered ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-row="sign-out"
              disabled={signOut.pending}
              onClick={signOut.run}
            >
              <IconLogout aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </>
        ) : connectElsewhere ? (
          /*
           * OpenBot Desktop with the OpenBot on this computer: the way to one that runs elsewhere,
           * OpenBot Cloud or a company's own, in Sign out's place, since nobody signed in here. It
           * opens Settings, This computer, at Connection, whose rows say what each choice does.
           */
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-row="connect-elsewhere"
              render={
                <Link
                  hash={COMPUTER_SECTION.connection}
                  to="/settings/computer"
                />
              }
            >
              <IconArrowsExchange aria-hidden="true" />
              Connect to an OpenBot
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
