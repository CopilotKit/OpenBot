import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { stripItemClassName } from "@/components/layout/strip";
import { organizationLabel } from "@/components/organizations/organization-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { OpenBotVersion } from "../layout/openbot-version";

/** The version's type under the strip's avatar: small and quiet. */
const versionClassName = "text-xs text-muted-foreground";

/** What the account row says under the name where OpenBot runs on this computer. */
const ON_THIS_COMPUTER_LINE = "OpenBot runs on this computer";

/**
 * Whether OpenBot runs on this computer for one person, with nobody signed in (`localEvaluation`):
 * OpenBot Desktop on this computer, or `OPENBOT_SINGLE_USER`. There the person's email is a stand-in
 * the server makes up (`dev@openbot.local`), not an account anybody signed in with, so it is never
 * shown as one.
 */
function useOnThisComputer(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.localEvaluation ===
    true
  );
}

/** The first letters of a name's first two words. */
function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function UserAvatar({ large = false }: { large?: boolean }) {
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const { person } = useAccountNames();
  // On this computer the email is the stand-in, so its letters are never drawn either.
  const initials = useOnThisComputer()
    ? person && initialsOf(person)
    : currentUser?.name != null
      ? initialsOf(currentUser.name)
      : currentUser?.email.slice(0, 2).toUpperCase();

  return (
    <div
      aria-hidden="true"
      className={cn(
        "size-7 shrink-0 bg-muted-foreground/10 text-foreground/80 rounded-full flex items-center justify-center text-xs overflow-hidden",
        large && "size-9 text-sm",
      )}
    >
      {initials}
    </div>
  );
}

/** The person's name, and the organization they are working in where OpenBot lists them. */
function useAccountNames() {
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const onThisComputer = useOnThisComputer();
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  if (onThisComputer) {
    // Until they give a name, the server's stand-in for it is the stand-in email.
    const named =
      currentUser?.name &&
      !currentUser.needsName &&
      currentUser.name !== currentUser.email
        ? currentUser.name
        : undefined;
    return {
      person: currentUser ? (named ?? "You") : undefined,
      email: undefined,
      organization: organization ? organizationLabel(organization) : undefined,
    };
  }
  return {
    person: currentUser?.name || currentUser?.email,
    // Their name already says who it is; the email says which account, when there is a name.
    email: currentUser?.name ? currentUser.email : undefined,
    organization: organization ? organizationLabel(organization) : undefined,
  };
}

/**
 * The account row at the top of the account menu: avatar, the person's name and, under it, their
 * email. Not a menu item: it says whose menu this is. The organization they work in is the row
 * right under it, which is where they change it, and the release the server runs is under Help.
 *
 * Where OpenBot runs on this computer nobody signed in, so the line under the name says that in
 * place of an email (`useOnThisComputer`).
 */
export function AccountRow() {
  const { person, email } = useAccountNames();
  const onThisComputer = useOnThisComputer();
  const under = onThisComputer ? ON_THIS_COMPUTER_LINE : email;
  return (
    <div
      className="flex min-w-0 items-center gap-2 px-2 py-1.5"
      data-slot="account-row"
    >
      <UserAvatar />
      <span className="grid min-w-0 flex-1 text-left *:leading-4">
        <span className="truncate text-sm tracking-tight">{person}</span>
        {under ? (
          <span className="truncate text-muted-foreground text-xs">
            {under}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * The account menu's popup: at least 16rem, so it reads as a menu and not a strip beside the
 * avatar, and wider where a row's words need it, up to 24rem and never past the window's edge.
 */
export const accountMenuClassName =
  "w-max min-w-[min(16rem,var(--available-width))] max-w-[min(24rem,var(--available-width))] p-1.5";
/** The spacing of each of the account menu's rows. */
export const accountMenuItemClassName = "gap-2 px-2 py-1.5";
/** The same rows at a thumb's height, 44px, for the phone app's native shell. */
export const largeAccountMenuItemClassName = "gap-2 px-2 py-3";

/**
 * The account, as the strip draws it: the person's avatar at the strip's foot, a button that opens
 * the account menu (`children`, the menu's content). Their name, and their organization where
 * OpenBot lists them, read in a tooltip on hover and keyboard focus, never while the menu is open.
 * The menu itself starts with the account row (`AccountRow`).
 */
export function AccountMenu({
  children,
  label,
  large = false,
  side = "right",
}: {
  children: ReactNode;
  /**
   * The button's name, in place of the person's. The phone app's native shell names it "Account",
   * so its tests find it whoever is signed in.
   */
  label?: string;
  /**
   * A thumb's size: the phone app's native shell draws the button 44px square, a whole tap target,
   * round a 36px avatar.
   */
  large?: boolean;
  /** Where the tooltip opens: beside the strip, or below a page's header. */
  side?: "right" | "bottom";
}) {
  const { person, organization } = useAccountNames();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <DropdownMenu onOpenChange={setMenuOpen} open={menuOpen}>
      <Tooltip disabled={menuOpen}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              className={cn(
                stripItemClassName,
                "rounded-full",
                large && "size-11",
              )}
            />
          }
        >
          <UserAvatar large={large} />
          {/* Read out as the button's name: whose account, and the organization being worked in. */}
          <span className="sr-only">
            {organization ? `${person}, ${organization}` : person}
          </span>
        </TooltipTrigger>
        <TooltipContent align="center" side={side} sideOffset={8}>
          <span className="grid min-w-0 *:break-words">
            <span>{person}</span>
            {organization ? (
              <span className="text-background/70">{organization}</span>
            ) : null}
          </span>
        </TooltipContent>
      </Tooltip>
      {children}
    </DropdownMenu>
  );
}

/**
 * On OpenBot Cloud in a browser (`hostedSignIn`), the release the server runs, under the strip's
 * avatar: on screen on every page, so a screenshot sent with a bug report says which release it
 * was taken on. Inside OpenBot Desktop, on this computer or connected anywhere, the app's own
 * version there instead (`useShownVersion`), the version its update banner moves on from. Elsewhere
 * only the account menu says it.
 *
 * The strip is narrow, so a build's `main-20261113-9` or `internal-<commit>` wraps, centred, at its
 * hyphens and then wherever it must, and reads whole on two or three lines. A release's `v1.0.2`
 * fits on one. Its digits keep their own widths here, which is what lets the date fit on a line of
 * its own.
 *
 * As wide as the strip and never what makes the strip wider (`w-0 min-w-full`): in a phone's sheet
 * the strip is as wide as what it holds, and a version on one line pushed it from 48px to 84px and
 * the panel beside it over. `wrap-anywhere`, not `wrap-break-word`, for the same reason on a wider
 * window: with break-word the strip's foot grew to the version's longest piece (`20261113-`, wider
 * than the strip) and the date ran past the strip's edges.
 */
export function StripVersion() {
  const cloud =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true;
  if (!cloud && desktopShell() === null) return null;
  return (
    <OpenBotVersion
      className={cn(
        "w-0 min-w-full whitespace-normal px-0.5 text-center normal-nums wrap-anywhere",
        versionClassName,
      )}
    />
  );
}
