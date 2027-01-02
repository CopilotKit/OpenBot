import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  FirstVisitActions,
  GateCard,
  GateHeading,
} from "@/components/onboarding/first-visit";
import { Button } from "@/components/ui/button";
import { authKeys, authProvidersQueryOptions } from "@/lib/auth/queries";
import { useGateRedesign } from "@/lib/deployment/gate-redesign";
import {
  EMBED_SIGNED_OUT,
  embedRefusalSaid,
  renewEmbedSession,
} from "@/lib/embed/session";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { organizationKeys } from "@/lib/organizations/queries";
import { searchTextEntry } from "@/lib/search-text";
import { queryClient } from "@/query-client";

/** The session renewal the button runs. Replaced in tests. */
export const embedRefusedDeps = { renew: renewEmbedSession };

/** What the page says when trying again failed without a refusal of its own to show. */
export const TRY_AGAIN_FAILED: Failure = {
  message: "Couldn't confirm who you are. Try again in a moment.",
};

/**
 * Where "Try again" may go: a path in this app, never another origin and never this page again.
 * Anything else is home. A control character is refused outright: a browser drops a tab or a line
 * break from an address, so "/\t/elsewhere.example" would be read as "//elsewhere.example".
 */
export function embedRefusedDestination(next: unknown): string {
  if (typeof next !== "string") return "/";
  if (hasControlCharacter(next)) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\"))
    return "/";
  if (next === "/embed-refused" || /^\/embed-refused[?#/]/.test(next))
    return "/";
  return next;
}

function hasControlCharacter(text: string): boolean {
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at);
    if (unit <= 0x1f || unit === 0x7f) return true;
  }
  return false;
}
/**
 * Where OpenBot sends a person whose sign-in through the app it is embedded in was refused. `code`
 * is the API's refusal code, and the page says the fixed sentence it has for that code
 * (`embedRefusalSaid`), or a general one for a code it does not know: never words from the address,
 * which anybody can write and send. Not behind sign-in: the person has no OpenBot session, which is
 * why they are here. "Try again" asks the app for a fresh assertion and goes where they were headed
 * (`next`, home when there is none) when OpenBot accepts it.
 *
 * A person who signed out here (`EMBED_SIGNED_OUT`), by the address or by what trying again
 * answered, is told so, with nothing to try again: they stay signed out until their app opens
 * OpenBot afresh (lib/embed/session.ts).
 *
 * Every value is read as the text it was in the address (`searchTextEntry`).
 */
export const Route = createFileRoute("/embed-refused")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { code?: string; next?: string } => ({
    ...searchTextEntry("code", search.code),
    ...searchTextEntry("next", search.next),
  }),
  // Which design the page draws in, loaded before it paints (`useGateRedesign`). A failure is today's.
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(authProvidersQueryOptions())
      .catch(() => undefined);
  },
  component: function EmbedRefusedRoute() {
    const { code, next } = Route.useSearch();
    const navigate = useNavigate();
    /*
     * What trying again answered, for the address it was answered on: a refusal's code, or none when
     * it failed outright. The address is what the page shows otherwise, so a later refusal sent here
     * while the page is open is shown, not the old one.
     */
    const [answer, setAnswer] = useState<{
      for: string;
      code?: string;
    } | null>(null);
    const [trying, setTrying] = useState(false);
    const redesign = useGateRedesign();
    const address = code ?? "";
    const answered = answer && answer.for === address ? answer : null;
    const shownCode = answered?.code ?? code;
    const signedOut = shownCode === EMBED_SIGNED_OUT;
    const shown: Failure =
      answered && answered.code === undefined
        ? TRY_AGAIN_FAILED
        : { message: embedRefusalSaid(shownCode) };

    const tryAgain = async () => {
      setTrying(true);
      try {
        const result = await embedRefusedDeps.renew();
        if (result === "ok") {
          // The answers read as nobody are dropped here, so the guard does not renew a second time.
          await Promise.all([
            queryClient.resetQueries({ queryKey: organizationKeys.mine() }),
            queryClient.resetQueries({ queryKey: authKeys.currentUser() }),
          ]);
          await navigate({ href: embedRefusedDestination(next) });
        } else setAnswer({ for: address, code: result.code });
      } catch {
        setAnswer({ for: address });
      } finally {
        setTrying(false);
      }
    };

    const title = signedOut ? "You're signed out" : "Couldn't sign you in";
    const tryAgainButton = signedOut ? null : (
      <Button
        className="h-10 w-full tracking-tight"
        data-first-next=""
        disabled={trying}
        onClick={() => void tryAgain()}
        size="lg"
      >
        {trying ? "Trying again…" : "Try again"}
      </Button>
    );

    if (redesign)
      return (
        <GateCard name="embed-refused">
          <GateHeading lead={failureSaid(shown)} title={title} />
          {tryAgainButton ? (
            <FirstVisitActions>{tryAgainButton}</FirstVisitActions>
          ) : null}
        </GateCard>
      );

    return (
      <div className="flex min-h-dvh w-full flex-col items-center">
        <div className="my-auto flex w-full max-w-82 flex-col items-center p-4">
          <OpenBotOrb size="56px" />
          <h1 className="mt-8 text-balance text-center font-medium text-2xl tracking-tight">
            {title}
          </h1>
          <p
            className="mt-3 text-pretty text-center text-muted-foreground text-sm"
            role="status"
          >
            {failureSaid(shown)}
          </p>
          {tryAgainButton ? (
            <div className="mt-8 flex w-full flex-col gap-2">
              {tryAgainButton}
            </div>
          ) : null}
        </div>
      </div>
    );
  },
});
