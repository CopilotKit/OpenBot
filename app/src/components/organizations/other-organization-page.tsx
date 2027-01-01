import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { buttonVariants } from "@/components/ui/button";
import { useRedesign } from "@/lib/deployment/queries";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  linkedOrganizationOf,
  linkHeldOrganization,
  linkNamesOtherOrganization,
} from "@/lib/organizations/link-organization";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { SwitchHeldPage } from "./switch-by-link";

/**
 * Pages that say an organization the person isn't in in their own words: a Bot's link
 * (`/channel/new?agent=`) says how to be let in.
 */
const SAYS_IT_ITSELF = new Set(["/channel/new"]);

/**
 * In place of any signed-in page whose address names an organization the person isn't in
 * (`?organization=`, which the server puts on every notification and link): a plain page that says
 * so, with the way home, never a page of the organization they work in that can't find what the link
 * points to. The signed-in gate has already moved them to one of theirs that a link names
 * (lib/organizations/link-organization.ts), so a name still in the address is one it couldn't follow.
 */
export function OtherOrganizationGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const linked = linkedOrganizationOf(location.search ?? {});
  /*
   * The address the page stands at, not one still on its way: while the signed-in gate follows a
   * link into another of the person's organizations, the link's address is already the location,
   * and the organization not yet changed over.
   */
  const arrived = useRouterState({
    select: (state) =>
      linkedOrganizationOf(state.resolvedLocation?.search ?? {}),
  });
  const own = useQuery({
    ...ownOrganizationsQueryOptions(),
    enabled: linked !== undefined || arrived !== undefined,
  }).data;
  const here = useCurrentOrganizationId();
  const redesign = useRedesign();
  if (
    !SAYS_IT_ITSELF.has(location.pathname) &&
    linkNamesOtherOrganization(linked, own, here)
  )
    return <OtherOrganizationPage />;
  // One of theirs the app didn't move to, in the new design: the switch's rule held it, or the server refused it.
  const held = linkHeldOrganization(arrived, own, here);
  if (redesign && held && arrived === linked)
    return <SwitchHeldPage organization={held} />;
  return children;
}

/**
 * The page for a link into an organization the person isn't in, in the layout of the app's other
 * page about organizations (`NoOrganizationPage`). Being sent a link isn't joining its organization,
 * as on Slack and Teams, so it says who can let them in.
 */
export function OtherOrganizationPage() {
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center"
      data-slot="other-organization"
    >
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
          You're not in that organization
        </h1>
        <p className="mt-3 text-pretty text-center text-muted-foreground text-sm">
          This link is to an organization you're not a member of. Ask whoever
          sent it to invite you.
        </p>
        <div className="mt-8 flex w-full flex-col gap-2">
          {/* A link that looks like a button: it goes somewhere, so it is a link to assistive technology too. */}
          <Link
            className={cn(
              buttonVariants({ size: "lg", variant: "outline" }),
              "h-10 w-full tracking-tight",
            )}
            to="/"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}
