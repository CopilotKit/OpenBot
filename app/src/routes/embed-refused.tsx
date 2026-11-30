import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { renewEmbedSession } from "@/lib/embed/session";
import { searchTextEntry } from "@/lib/search-text";

/** What the page says when the address carries no reason. */
export const EMBED_REFUSED_DEFAULT_MESSAGE =
  "OpenBot couldn't sign you in through this app.";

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
    const [shown, setShown] = useState(
      message || EMBED_REFUSED_DEFAULT_MESSAGE,
    );
    const [trying, setTrying] = useState(false);

    const tryAgain = async () => {
      setTrying(true);
      try {
        const result = await embedRefusedDeps.renew();
        if (result === "ok") void navigate({ to: "/" });
        else setShown(result.message);
      } finally {
        setTrying(false);
      }
    };

    return (
      <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
        <div className="flex max-w-sm flex-col items-center gap-4 text-center">
          <h1 className="text-xl font-semibold">Couldn't sign you in</h1>
          <p className="text-sm text-muted-foreground" role="alert">
            {shown}
          </p>
          <Button disabled={trying} onClick={() => void tryAgain()}>
            Try again
          </Button>
        </div>
      </main>
    );
  },
});
