import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { AccountRow } from "@/components/app-sidebar/account-label";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import { IconLogout, IconSettings, IconShieldLock } from "@/components/icons";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import {
  OrganizationMenuItems,
  organizationLabel,
} from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { formatHotkey } from "@/lib/hotkeys/hotkeys";
import { useNavigationItems } from "@/lib/navigation";
import {
  useOrganizationChoices,
  useWaitingInvitationCount,
} from "@/lib/organizations/queries";
import { BillingEntry, BillingHint } from "../settings-openers";
import { RailHint } from "./rail-hint";

/**
 * THE RAIL'S FOOT, pinned under the list however long it grows: usage, Settings, and the person's
 * account, whose menu opens beside the rail (profile, organization, account access, Settings, Sign
 * out). Each keeps its place when names are shown, the words appearing beside the same icons.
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
  const choices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  // A refused switch is said under the menu's list of organizations (organization-menu.tsx).
  const switching = useSwitchOrganization({ saysRefusal: true });
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  const [open, setOpen] = useState(false);
  const business = useNavigationItems().find(
    (item) => item.id === "team-features",
  );
  const openChange = (next: boolean) => {
    setOpen(next);
    if (!next) switching.forgetRefusal();
  };
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const who = person?.name || person?.email || "";
  const where = organization ? organizationLabel(organization) : undefined;
  return (
    <DropdownMenu modal={false} onOpenChange={openChange} open={open}>
      <RailHint label={where ? `${who}, ${where}` : who}>
        <DropdownMenuTrigger
          aria-label={where ? `${who}, ${where}` : who}
          className="rail-account"
          id="railAccount"
        >
          <i aria-hidden="true" className="rail-initials">
            {initialsOf(person?.name || person?.email || "")}
          </i>
          <span aria-hidden="true" className="rail-who">
            <bdi>{who}</bdi>
            {where ? <small>{where}</small> : null}
          </span>
        </DropdownMenuTrigger>
      </RailHint>
      <DropdownMenuContent
        align="end"
        className="rail-account-menu"
        side="right"
        sideOffset={14}
      >
        <DropdownMenuItem className="p-0" render={<Link to="/settings" />}>
          <span className="sr-only">Edit profile </span>
          <AccountRow />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {choices ? (
          <OrganizationMenuItems
            choices={choices}
            invitationsWaiting={invitationsWaiting}
            itemClassName="gap-2 px-2 py-1.5"
            onNew={openNewOrganization}
            switching={switching}
          />
        ) : null}
        <DropdownMenuItem render={<Link to="/settings/sessions" />}>
          <IconShieldLock />
          Account access
        </DropdownMenuItem>
        {/*
         * OpenBot for Business, where today's account menu offers it: the personal edition and OpenBot
         * Cloud (`navigationFor`). In the new design it is here, not on Home.
         */}
        {business ? (
          <DropdownMenuItem onClick={() => openTeamFeatures("account_menu")}>
            <OpenBotLogo />
            {business.label}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem render={<Link to="/settings" />}>
          <IconSettings />
          Settings
        </DropdownMenuItem>
        {signOutOffered ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={signOut.pending} onClick={signOut.run}>
              <IconLogout />
              Sign out
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
