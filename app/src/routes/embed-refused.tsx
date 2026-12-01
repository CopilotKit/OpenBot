import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { Button } from "@/components/ui/button";
import { authKeys } from "@/lib/auth/queries";
import {
  EMBED_REFUSED_DEFAULT_MESSAGE,
  EMBED_SIGNED_OUT,
  EMBED_SIGNED_OUT_MESSAGE,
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
 * is the API's refusal code and `message` the sentence it gave for the person. Not behind sign-in:
 * the person has no OpenBot session, which is why they are here. "Try again" asks the app for a
 * fresh assertion and goes where they were headed (`next`, home when there is none) when OpenBot
 * accepts it.
 *
 * A person who signed out here (`EMBED_SIGNED_OUT`) is told so, with nothing to try again: they
 * stay signed out until their app opens OpenBot afresh (lib/embed/session.ts).
 *
 * Every value is read as the text it was in the address (`searchTextEntry`).
 */
export const Route = createFileRoute("/embed-refused")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { code?: string; message?: string; next?: string } => ({
    ...searchTextEntry("code", search.code),
    ...searchTextEntry("message", search.message),
    ...searchTextEntry("next", search.next),
  }),
  component: function EmbedRefusedRoute() {
    const { code, message, next } = Route.useSearch();
    const navigate = useNavigate();
    /*
     * What trying again said, for the address it was said on. The address is what the page shows
     * otherwise, so a later refusal sent here while the page is open is shown, not the old one.
     */
    const [answer, setAnswer] = useState<{
      for: string;
      shown: Failure;
    } | null>(null);
    const [trying, setTrying] = useState(false);
    const signedOut = code === EMBED_SIGNED_OUT;
    const address = `${code ?? ""}\n${message ?? ""}`;
    const shown: Failure =
      answer && answer.for === address
        ? answer.shown
        : {
            message: signedOut
              ? EMBED_SIGNED_OUT_MESSAGE
              : message || EMBED_REFUSED_DEFAULT_MESSAGE,
          };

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
        } else setAnswer({ for: address, shown: result });
      } catch {
        setAnswer({ for: address, shown: TRY_AGAIN_FAILED });
      } finally {
        setTrying(false);
      }
    };

    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center">
        <div className="flex w-full max-w-82 flex-col items-center p-4">
          <AgentOrb size="56px" />
          <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
            {signedOut ? "You're signed out" : "Couldn't sign you in"}
          </h1>
          <p
            className="mt-3 text-pretty text-center text-muted-foreground text-sm"
            role="status"
          >
            {failureSaid(shown)}
          </p>
          {signedOut ? null : (
            <div className="mt-8 flex w-full flex-col gap-2">
              <Button
                className="h-10 w-full tracking-tight"
                disabled={trying}
                onClick={() => void tryAgain()}
                size="lg"
              >
                {trying ? "Trying again…" : "Try again"}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  },
});
