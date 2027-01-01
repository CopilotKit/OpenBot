import { useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useRedesign } from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import { currentOrganizationId } from "@/lib/organizations/current";
import {
  linkedOrganizationOf,
  ownOrganizationNamed,
} from "@/lib/organizations/link-organization";
import {
  type OrganizationSummary,
  type OwnOrganizations,
  ownOrganizationsQueryOptions,
} from "@/lib/organizations/queries";
import { cn } from "@/lib/utils";
import { organizationLabel } from "./organization-menu";
import { SWITCH_TOAST, switchRefusal } from "./switch-guard";

/**
 * A LINK FOLLOWED INSIDE THE OPEN APP THAT WOULD SWITCH ORGANIZATION ASKS THE SWITCH'S RULE BEFORE IT
 * LEAVES THE PAGE.
 *
 * Every way a link is followed in the open app is a navigation: a link or a row pressed, a click on a
 * notification (OpenBot Desktop's and the browser's, lib/desktop/open-requests.ts and
 * lib/web-push/open-requests.ts), Back and Forward. One whose address names another of the person's
 * organizations (`?organization=`) is a switch, which the signed-in gate makes on arrival
 * (lib/organizations/link-organization.ts). In the new design, while a message box holds unsent files
 * or a call is live (switch-guard.ts), the navigation is stopped before it starts: the page, its
 * draft, its files and the call stay as they were, and the design's words say what to do first, with
 * Open to follow the same link once that is done. Asked again then, so it goes only when it can.
 *
 * Slack keeps a huddle running and saves the draft when you move to another workspace; Teams keeps
 * the call when you switch organization. OpenBot's switch draws every screen again for the other
 * organization, which would end the call and strand the files, so it waits, as the design's switch
 * does, and never drops them.
 */
export function SwitchByLinkGuard() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const redesign = useRedesign();
  useBlocker({
    disabled: !redesign || embedConfig() !== undefined,
    enableBeforeUnload: false,
    shouldBlockFn: ({ next }) => {
      const linked = linkedOrganizationOf(next.search ?? {});
      const here = currentOrganizationId();
      if (linked === undefined || here === undefined || linked === here)
        return false;
      const named = ownOrganizationNamed(
        queryClient.getQueryData<OwnOrganizations | null>(
          ownOrganizationsQueryOptions().queryKey,
        ),
        linked,
      );
      // Not one of theirs: nothing switches, and the page says so (`OtherOrganizationPage`).
      if (!named || named.id === here) return false;
      const refusal = switchRefusal();
      if (refusal === undefined) return false;
      const href = router.buildLocation({
        to: next.pathname,
        search: next.search,
      } as never).href;
      toast.add({
        // One at a time, the account menu's switch included: a second refusal replaces the first.
        id: SWITCH_TOAST,
        title: refusal,
        priority: "high",
        /*
         * Until closed: the person goes to send or remove their files, or end the call, and comes back
         * to Open. It is the only place they learn why the link didn't open (WCAG 2.2.1, as every
         * error toast here is kept, components/ui/toast.tsx).
         */
        timeout: 0,
        actionProps: {
          children: "Open",
          onClick: () => {
            // Asked again as it goes: held still, the same words come back.
            toast.close(SWITCH_TOAST);
            router.history.push(href);
          },
        },
      });
      return true;
    },
  });
  return null;
}

/**
 * In place of any signed-in page whose address names another of the person's organizations that the
 * app didn't move to: the switch's rule held it (unsent files, a live call), or the server refused it.
 * A link opened in a new tab, a notification's address that names no organization, or an old Bot
 * link lands here when its switch waits, never on a page of the organization the person works in. It
 * says which organization the link is in and why it waits, in the design's words, with the switch
 * that follows the link once it can, and the way home, where nothing changes.
 *
 * Google's Docs, opened in an account that can't see the file, say so and offer Switch account in
 * place of the file; a link never opens in the wrong account's view.
 */
export function SwitchHeldPage({
  organization,
}: {
  organization: OrganizationSummary;
}) {
  const router = useRouter();
  const redesign = useRedesign();
  const name = organizationLabel(organization);
  // The rule is asked when the page is drawn and again on every press, never cached.
  const [pressed, setPressed] = useState(0);
  const refusal = redesign ? switchRefusal() : undefined;
  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center"
      data-slot="switch-held"
    >
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
          This link is in {name}
        </h1>
        <p
          className="mt-3 text-pretty text-center text-muted-foreground text-sm"
          data-pressed={pressed}
          data-slot="switch-held-reason"
          role={refusal ? "alert" : undefined}
        >
          {refusal ?? `Switch to ${name} to open it.`}
        </p>
        <div className="mt-8 flex w-full flex-col gap-2">
          <Button
            className="h-10 w-full tracking-tight"
            data-slot="switch-held-switch"
            onClick={() => {
              if (redesign && switchRefusal() !== undefined) {
                setPressed((count) => count + 1);
                return;
              }
              // The signed-in gate follows the link again: the switch, then the page it points to.
              void router.invalidate();
            }}
            size="lg"
          >
            Switch to {name}
          </Button>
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
