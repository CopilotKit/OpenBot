import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { AccountRow } from "@/components/app-sidebar/account-label";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import {
  IconChevronRight,
  IconLogout,
  IconSettings,
  IconShieldLock,
} from "@/components/icons";
import { OrganizationAvatar } from "@/components/organizations/organization-avatar";
import { organizationLabel } from "@/components/organizations/organization-menu";
import {
  callIsLive,
  SWITCH_REFUSED,
  useSwitchRefusal,
} from "@/components/organizations/switch-guard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { embedConfig } from "@/lib/embed/config";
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
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  const [open, setOpen] = useState(false);
  const business = useNavigationItems().find(
    (item) => item.id === "team-features",
  );
  const embedded = embedConfig() !== undefined;
  /*
   * Settings is a page of its own, and opening it ends a call. So during one, the organization row
   * stays on the page and says the switch's words for a call, as the design's Switch organization
   * page would; the rule is switch-guard.ts's. Drawn again as a call starts or ends.
   */
  useSwitchRefusal();
  const holdForCall = !embedded && callIsLive();
  const [callSaid, setCallSaid] = useState(false);
  const openChange = (next: boolean) => {
    setOpen(next);
    if (!next) setCallSaid(false);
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
        // The design's account panel: 264px, never wider than the screen less 16px.
        className="rail-account-menu w-66 max-w-[calc(100vw-16px)]"
        side="right"
        sideOffset={14}
      >
        <DropdownMenuItem className="p-0" render={<Link to="/settings" />}>
          <span className="sr-only">Edit profile </span>
          <AccountRow />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/*
         * The organization the person works in, over "Switch organization", opening Settings' Switch
         * organization page, as the design's account panel does (`prefs:organizations`). The list,
         * New organization, Your invitations and the switch's warning are there. Embedded, the
         * organization is the host's and never switches: the row opens its settings.
         */}
        {choices && organization ? (
          <>
            <DropdownMenuItem
              className="gap-2 px-2 py-1.5"
              data-slot="organization-switcher"
              {...(holdForCall
                ? {
                    // Opening Settings would end the call: the rule's words are said here instead.
                    closeOnClick: false,
                    onClick: () => setCallSaid(true),
                  }
                : {
                    nativeButton: false,
                    render: (
                      <Link
                        to={
                          embedded
                            ? "/settings/organization"
                            : "/settings/organizations"
                        }
                      />
                    ),
                  })}
            >
              <OrganizationAvatar organization={organization} />
              {/* The menu is as wide as its rows: a long name is cut at 224px, never the menu. */}
              <span className="flex flex-1 flex-col">
                <span className="max-w-56 truncate">{where}</span>
                <span className="whitespace-nowrap text-muted-foreground text-xs">
                  {embedded ? "Organization settings" : "Switch organization"}
                </span>
              </span>
              {invitationsWaiting ? (
                <span
                  className="pl-3 text-muted-foreground text-xs tabular-nums"
                  data-slot="invitations-waiting"
                >
                  <span aria-hidden="true">{invitationsWaiting}</span>
                  <span className="sr-only">
                    , {invitationsWaiting} invitations waiting
                  </span>
                </span>
              ) : null}
              <IconChevronRight className="text-muted-foreground" />
            </DropdownMenuItem>
            {/* The design's switch warning, in its words (switch-guard.ts), read at once. */}
            <p
              className="max-w-64 px-2 pt-1.5 pb-1 text-13 text-muted-foreground leading-[1.55] tracking-[-0.011em]"
              data-slot="organization-switch-refused"
              hidden={!(callSaid && holdForCall)}
              role="alert"
            >
              {SWITCH_REFUSED.call}
            </p>
            <DropdownMenuSeparator />
          </>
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
