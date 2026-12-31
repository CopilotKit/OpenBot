import { createFileRoute } from "@tanstack/react-router";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { NameRow } from "@/components/settings/profile";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { loadFirstScreen } from "@/lib/route-data";
import { instructionsQueryOptions } from "@/lib/settings/queries";

export const Route = createFileRoute("/_authed/settings/profile")({
  loader: async ({ context }) => {
    // A router built without the app's context, as some tests build, has nothing to warm.
    if (!context.queryClient) return;
    await loadFirstScreen(context.queryClient, [instructionsQueryOptions()]);
  },
  component: RouteComponent,
});

/**
 * YOUR PROFILE, opened from the person's own row at the top of General in the new design: what
 * OpenBot and every Bot know of them, their name and the instructions every Bot follows. The same
 * rows General has always held, here on a page of their own as the design has them.
 */
function RouteComponent() {
  return (
    <PageShell
      description="Your name, and the instructions every Bot follows."
      title="Your profile"
    >
      <PageSection>
        <PageRows>
          <NameRow />
          <StandingInstructionsRow />
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
