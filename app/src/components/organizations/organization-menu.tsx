import { Link } from "@tanstack/react-router";
import { IconMail, IconPlus } from "@/components/icons";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAnythingCut } from "@/hooks/use-anything-cut";
import { useRedesign } from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import type {
  OrganizationSummary,
  OwnOrganizations,
} from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { OrganizationAvatar } from "./organization-avatar";
import { useSwitchRefusal } from "./switch-guard";

/**
 * The names a person's own organization is given before anybody names it: OpenBot's ("Ada’s
 * organization", "Ada Lovelace's organization", "My organization", server organizations/own.ts),
 * and the sign-up's and Clerk's person-named defaults, which read the same.
 */
const GIVEN_OWN_NAME = /^(?:my organization|.+['’]s organization)$/i;

/**
 * What OpenBot calls an organization wherever it lists one. The person's own one is "Personal": it
 * is their own space, and a given name ("Ada's organization") read like a second company next to
 * the one they work for. One that carries another name keeps it beside the word, "Personal ·
 * CopilotKit", so it reads the same here as on the CopilotKit dashboard and in its sign-in. The sign-up
 * can name somebody's own organization after their address's domain, which is their company's
 * name, and hiding it made one organization look like two.
 */
export function organizationLabel(
  organization: Pick<OrganizationSummary, "personal" | "name">,
): string {
  if (!organization.personal) return organization.name;
  const name = organization.name.trim();
  return !name || GIVEN_OWN_NAME.test(name) ? "Personal" : `Personal · ${name}`;
}

/**
 * The organization row in the account menu, under the label "Current organization" and set apart
 * from the account's pages by a divider: the one the person is working in, which opens the
 * switcher. In it, every organization they belong to with the current one checked, the invitations
 * waiting for their answer, and New organization for somebody who may create one. What there is to
 * set about an organization, and its teams, are in Settings, so none of it is here.
 *
 * Drawn only where OpenBot lists the person's organizations (`useOrganizationChoices`), so for
 * everybody else the menu has no organization row. The rows take the menu's own item spacing from
 * `itemClassName`. A waiting invitation's count is on the row too, so it is seen without opening it.
 *
 * Embedded, the row opens the organization's settings instead: the sign-in is pinned to the
 * organization the host app's assertion names, and OpenBot refuses to switch it, to create another
 * or to join one, so there is no list to switch in, no Invitations and no New organization.
 */
export function OrganizationMenuItems({
  choices,
  invitationsWaiting,
  itemClassName,
  onNew,
  switching,
}: {
  choices: OwnOrganizations;
  /**
   * How many invitations wait for the person's answer. The entry is drawn when some do, and without
   * a count when they could not be read (null), so the page that says why is still one click away.
   */
  invitationsWaiting: number | null;
  itemClassName: string;
  /** Open the New organization dialog, which lives outside the menu so it outlasts it. */
  onNew: () => void;
  /**
   * `useSwitchOrganization()` from whatever draws the menu. The menu closes on a choice and takes
   * these rows with it, so the switch is held by something that is still there when it ends.
   */
  switching: {
    pending: boolean;
    run: (organizationId: string) => void;
    /**
     * Why the last switch was refused (switch-guard.ts), said under the list as the design's
     * account panel says it, with the menu left open. Only a switcher made with `saysRefusal` has it.
     */
    refused?: string;
  };
}) {
  const current = choices.organizations.find(
    (organization) => organization.id === choices.currentId,
  );
  // A switch that would be refused keeps the menu open, so its words are read where it was pressed.
  const redesign = useRedesign();
  const refusal = useSwitchRefusal();
  const refusing = redesign && refusal !== undefined;
  const showInvitations = invitationsWaiting === null || invitationsWaiting > 0;
  const embedded = embedConfig() !== undefined;
  return (
    <>
      <DropdownMenuGroup>
        {/* Names the group, so the row is read as "Current organization" and then its name. */}
        <DropdownMenuLabel className="px-2">
          Current organization
        </DropdownMenuLabel>
        {embedded ? (
          <DropdownMenuItem
            className={itemClassName}
            data-slot="organization-switcher"
            nativeButton={false}
            render={<Link to="/settings/organization" />}
          >
            {current ? <OrganizationAvatar organization={current} /> : null}
            <span className="min-w-0 flex-1 truncate">
              {current ? organizationLabel(current) : "Organization settings"}
            </span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className={itemClassName}
              data-slot="organization-switcher"
            >
              {current ? <OrganizationAvatar organization={current} /> : null}
              <span className="min-w-0 flex-1 truncate">
                {current ? organizationLabel(current) : "Organizations"}
              </span>
              {invitationsWaiting ? (
                <InvitationsCount
                  count={invitationsWaiting}
                  said="invitations waiting"
                />
              ) : null}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className={accountSubmenuClassName}>
              <DropdownMenuRadioGroup
                onValueChange={(organizationId: string) =>
                  switching.run(organizationId)
                }
                value={choices.currentId}
              >
                {choices.organizations.map((organization) => (
                  <OrganizationRow
                    className={itemClassName}
                    closeOnClick={!refusing}
                    disabled={switching.pending}
                    key={organization.id}
                    organization={organization}
                  />
                ))}
              </DropdownMenuRadioGroup>
              {/* The design's switch warning (`railSwitchWarning`): a settings hint, read at once. */}
              <p
                className="max-w-64 px-2 pt-1.5 pb-1 text-13 text-muted-foreground leading-[1.55] tracking-[-0.011em]"
                data-slot="organization-switch-refused"
                hidden={!switching.refused || !refusing}
                role="alert"
              >
                {switching.refused}
              </p>
              {showInvitations || choices.canCreate ? (
                <DropdownMenuSeparator />
              ) : null}
              {showInvitations ? (
                <DropdownMenuItem
                  className={itemClassName}
                  nativeButton={false}
                  render={<Link to="/invitations" />}
                >
                  <IconMail />
                  Invitations
                  {invitationsWaiting === null ? null : (
                    <InvitationsCount
                      count={invitationsWaiting}
                      said="waiting"
                    />
                  )}
                </DropdownMenuItem>
              ) : null}
              {choices.canCreate ? (
                <DropdownMenuItem className={itemClassName} onClick={onNew}>
                  <IconPlus />
                  New organization
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  );
}

/** The account menu's submenus: at least 14rem, wider for their words up to 24rem, never past the window. */
export const accountSubmenuClassName =
  "w-max min-w-56 max-w-[min(24rem,var(--available-width))] p-1.5";

/** How many invitations wait, as a quiet number; `said` is what a screen reader hears after it. */
function InvitationsCount({ count, said }: { count: number; said: string }) {
  return (
    <span
      className="ml-auto pl-3 text-muted-foreground text-xs tabular-nums"
      data-slot="invitations-waiting"
    >
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">
        , {count} {said}
      </span>
    </span>
  );
}

/**
 * One organization to switch to. A name the menu still cuts short reads whole in a tooltip, on
 * hover and when the keyboard highlights the row (the menu highlights a row by focusing it), as the
 * account row's own tooltip does. Cutting is only paint: the row's name for assistive technology is
 * always the whole name.
 */
function OrganizationRow({
  className,
  closeOnClick,
  disabled,
  organization,
}: {
  className: string;
  closeOnClick: boolean;
  disabled: boolean;
  organization: OrganizationSummary;
}) {
  const { ref, cut } = useAnythingCut<HTMLDivElement>();
  return (
    <Tooltip disabled={!cut}>
      <TooltipTrigger
        // The row is the menu's radio item first, and says so, whatever the tooltip names it.
        data-slot="dropdown-menu-radio-item"
        render={
          <DropdownMenuRadioItem
            // Room on the right for the check, which the menu's item spacing would take back.
            className={cn(className, "pr-8")}
            closeOnClick={closeOnClick}
            // Which organization the row is, whatever it is called on screen: the person's own one
            // reads "Personal", not its name (organizationLabel), so a row is found by its id.
            data-organization-id={organization.id}
            disabled={disabled}
            ref={ref}
            value={organization.id}
          />
        }
      >
        {/* The person's own organization carries a person's mark; one they share, a building. */}
        <OrganizationAvatar organization={organization} />
        <span className="min-w-0 truncate">
          {organizationLabel(organization)}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={12}>
        <span className="min-w-0 break-words">
          {organizationLabel(organization)}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
