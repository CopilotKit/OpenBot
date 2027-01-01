import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  FirstVisitActions,
  GateCard,
  GateHeading,
} from "@/components/onboarding/first-visit";
import { Button, buttonVariants } from "@/components/ui/button";
import { useGateRedesign } from "@/lib/deployment/gate-redesign";
import { useRedesign } from "@/lib/deployment/queries";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  linkedOrganizationOf,
  linkHeldOrganization,
  linkNamesOtherOrganization,
} from "@/lib/organizations/link-organization";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { OrganizationAvatar } from "./organization-avatar";
import { SwitchHeldPage } from "./switch-by-link";
import { useSwitchOrganization } from "./use-switch-organization";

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

/** What the page says, in either design. */
const TITLE = "You're not in that organization";
const LINE =
  "This link is to an organization you're not a member of. Ask whoever sent it to invite you.";

/**
 * The page for a link into an organization the person isn't in, in the layout of the app's other
 * page about organizations (`NoOrganizationPage`). Being sent a link isn't joining its organization,
 * as on Slack and Teams, so it says who can let them in.
 *
 * In the new design it is the access-lost state the design asks for: switch, or go back (Sign-in,
 * first run & deep links: "Keep a readable access-lost state without cached protected content.
 * Offer switch, request or return"). Asking to be let in is still the sentence; OpenBot has no
 * request to join an organization yet.
 */
export function OtherOrganizationPage() {
  if (useGateRedesign()) return <AccessLostCard />;
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center"
      data-slot="other-organization"
    >
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
          {TITLE}
        </h1>
        <p className="mt-3 text-pretty text-center text-muted-foreground text-sm">
          {LINE}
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

/**
 * ACCESS LOST, IN THE NEW DESIGN: the first visit's card, never the signed-in rails (`GateCard`).
 *
 * It says only what the person already knows: the link is to an organization they aren't in. The
 * organization the link names is never shown, and nothing of what it points to was read (the
 * signed-in gate stopped at the address, and the server answers nobody outside an organization for
 * its items), so the card can't leak what's behind it. Notion, Google Docs and ChatGPT do the same:
 * a page you can't open says so, with a way to another account or back, and nothing of the page.
 *
 * The ways on: each of the person's own organizations (when they have more than one), where choosing
 * one works in it and goes home, as the account menu's switch does (`useSwitchOrganization`); Go
 * back, when there is somewhere to go back to; and Go home, as today.
 */
function AccessLostCard() {
  const own = useQuery(ownOrganizationsQueryOptions()).data;
  const here = useCurrentOrganizationId();
  const switching = useSwitchOrganization();
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const mine = own?.organizations ?? [];
  return (
    <GateCard name="access-lost">
      <GateHeading lead={LINE} title={TITLE} />
      {mine.length > 1 ? (
        <nav aria-label="Your organizations" className="fv-choices">
          {mine.map((organization) => {
            const current = organization.id === here;
            return (
              <button
                aria-current={current ? "true" : undefined}
                data-organization-choice={organization.id}
                disabled={switching.pending}
                key={organization.id}
                onClick={() =>
                  current
                    ? void navigate({ to: "/" })
                    : switching.run(organization.id)
                }
                type="button"
              >
                <OrganizationAvatar organization={organization} />
                <span>{organization.name}</span>
                {current ? <small>Current</small> : null}
              </button>
            );
          })}
        </nav>
      ) : null}
      <FirstVisitActions>
        {canGoBack ? (
          <Button
            onClick={() => router.history.back()}
            type="button"
            variant="outline"
          >
            Go back
          </Button>
        ) : null}
        <Link
          className={buttonVariants()}
          data-first-next=""
          data-slot="button"
          to="/"
        >
          Go home
        </Link>
      </FirstVisitActions>
    </GateCard>
  );
}
