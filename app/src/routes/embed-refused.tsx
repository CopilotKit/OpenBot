import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { Button } from "@/components/ui/button";
import { authKeys } from "@/lib/auth/queries";
import {
  EMBED_REFUSED_DEFAULT_MESSAGE,
  renewEmbedSession,
} from "@/lib/embed/session";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { organizationKeys } from "@/lib/organizations/queries";
import { searchTextEntry } from "@/lib/search-text";
import { queryClient } from "@/query-client";

/** The session renewal the button runs. Replaced in tests. */
export const embedRefusedDeps = { renew: renewEmbedSession };

/**
 * Where OpenBot sends a person whose sign-in through the app it is embedded in was refused. `code`
 * is the API's refusal code and `message` the sentence it gave for the person. Not behind sign-in:
 * the person has no OpenBot session, which is why they are here. "Try again" asks the app for a
 * fresh assertion and goes home when OpenBot accepts it.
 *
 * Both values are read as the text they were in the address (`searchTextEntry`).
 */
export const Route = createFileRoute("/embed-refused")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { code?: string; message?: string } => ({
    ...searchTextEntry("code", search.code),
    ...searchTextEntry("message", search.message),
  }),
  component: function EmbedRefusedRoute() {
    const { message } = Route.useSearch();
    const navigate = useNavigate();
    const [shown, setShown] = useState<Failure>({
      message: message || EMBED_REFUSED_DEFAULT_MESSAGE,
    });
    const [trying, setTrying] = useState(false);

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
          void navigate({ to: "/" });
        } else setShown(result);
      } finally {
        setTrying(false);
      }
    };

    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center">
        <div className="flex w-full max-w-82 flex-col items-center p-4">
          <AgentOrb size="56px" />
          <h1 className="mt-8 text-center font-medium text-2xl tracking-tight">
            Couldn't sign you in
          </h1>
          <p
            className="mt-3 text-pretty text-center text-muted-foreground text-sm"
            role="status"
          >
            {failureSaid(shown)}
          </p>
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
        </div>
      </div>
    );
  },
});
