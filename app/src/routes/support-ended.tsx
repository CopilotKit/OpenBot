import { createFileRoute } from "@tanstack/react-router";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { GateCard, GateHeading } from "@/components/onboarding/first-visit";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import { useGateRedesign } from "@/lib/deployment/gate-redesign";

/**
 * Where a support session ends: Exit on its bar, an admin turning support access off, or its time
 * running out (`SupportSessionBanner`, and the `_authed` guard once the session is gone). Not behind
 * sign-in and asks the server nothing: the session's cookie is gone by the time it shows, which is
 * why the staff member is here. Nothing to press: they came in from support's own console, and go
 * back there.
 */
export const Route = createFileRoute("/support-ended")({
  /*
   * Which design the page draws in, loaded before it paints (`useGateRedesign`): the deployment's
   * answer for anybody, which needs no session. A failure is today's design, never an error.
   */
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(authProvidersQueryOptions())
      .catch(() => undefined);
  },
  component: SupportEndedPage,
});

const TITLE = "Support session ended";
const LINE =
  "You're no longer in this organization. To help it again, its admin turns on support access, and you enter from the support console.";

export function SupportEndedPage() {
  if (useGateRedesign())
    return (
      <main>
        <GateCard name="support-ended">
          <GateHeading lead={LINE} title={TITLE} />
        </GateCard>
      </main>
    );
  return (
    <main className="flex min-h-dvh w-full flex-col items-center">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
          {TITLE}
        </h1>
        <p className="mt-3 text-pretty text-center text-muted-foreground text-sm">
          {LINE}
        </p>
      </div>
    </main>
  );
}
