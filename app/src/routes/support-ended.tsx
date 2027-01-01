import { createFileRoute } from "@tanstack/react-router";
import { OpenBotOrb } from "@/components/agents/openbot-orb";

/**
 * Where a support session ends: Exit on its bar, an admin turning support access off, or its time
 * running out (`SupportSessionBanner`, and the `_authed` guard once the session is gone). Not behind
 * sign-in and asks the server nothing: the session's cookie is gone by the time it shows, which is
 * why the staff member is here. Nothing to press: they came in from support's own console, and go
 * back there.
 */
export const Route = createFileRoute("/support-ended")({
  component: SupportEndedPage,
});

export function SupportEndedPage() {
  return (
    <main className="flex min-h-dvh w-full flex-col items-center">
      <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
        <OpenBotOrb size="56px" />
        <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
          Support session ended
        </h1>
        <p className="mt-3 text-pretty text-center text-muted-foreground text-sm">
          You're no longer in this organization. To help it again, its admin
          turns on support access, and you enter from the support console.
        </p>
      </div>
    </main>
  );
}
