import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { IconLifebuoy } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import { failureSaid } from "@/lib/load-failure";
import { exitSupportSessionMutationOptions } from "@/lib/support-access/mutations";
import { supportSessionQueryOptions } from "@/lib/support-access/queries";
import {
  forgetSupportSession,
  noteSupportSessionLive,
  supportSessionMemory,
} from "@/lib/support-access/session-memory";
import { whenWords } from "@/lib/support-access/words";
import { cn } from "@/lib/utils";

/** Where a support session ends: a page of its own, outside the app, that needs no session. */
export const SUPPORT_ENDED_PATH = "/support-ended";

/** Leaves the app for the ended page, as a whole load: nothing of the session's cache survives it. */
export const supportEndedDeps = {
  go: (path: string) => window.location.assign(path),
};

/**
 * The bar a support session shows across the top of every screen: whose organization this is, who
 * from support is in it, when it ends, and Exit. It can't be closed: anybody looking at the screen
 * always knows it's a support session.
 *
 * HOW THE LEADERS DO IT (searched 16 Dec 2026). Salesforce's "log in as" puts a notice at the top of
 * every page saying whose account it is, with the way out on it (Salesforce CRM: The Definitive Admin
 * Handbook, "Logging in as another user"); Zendesk asks the customer before its staff can enter, for a
 * set time (support.zendesk.com/hc/en-us/articles/4408832533274). Here the bar is always there, and
 * Exit ends the session for good.
 *
 * It asks only in a tab the server's entry sent here (lib/support-access/session-memory.ts), so a
 * person who isn't in a support session sends nothing. In one, it asks again every half minute while
 * the tab is shown and when it is looked at again: when an admin turns access off or the time runs
 * out, the tab goes to the ended page within that.
 *
 * This is where a frame that fills the window draws it, in its own column; `SupportSessionLayer`
 * draws it over every other page.
 */
export function SupportSessionBanner() {
  const place = useContext(BarPlaced);
  // Drawn here, in this frame's own column: the bar over every page stands down.
  useLayoutEffect(() => {
    if (!place) return;
    place(true);
    return () => place(false);
  }, [place]);
  return <SupportSessionBar />;
}

/** Tells the layer a frame drew the bar in its own column (true), or stopped drawing it (false). */
const BarPlaced = createContext<((placed: boolean) => void) | null>(null);

/**
 * THE BAR ON EVERY PAGE A SUPPORT SESSION CAN REACH, FROM ONE PLACE.
 *
 * Around everything behind sign-in (`routes/_authed.tsx`), its error page included. A frame that
 * fills the window (the app's, Admin's, Settings', each skin's) draws the bar in its own column
 * (`SupportSessionBanner`), so it sits above the page without pushing the frame off the bottom of
 * the window; every other page (onboarding, the terms, a page drawn without a frame, one added
 * tomorrow) gets it here, above itself. So no page can leave it out, and none draws it twice.
 *
 * It was drawn by each frame alone before, and a page outside those frames showed a support session
 * nothing: `app/tests/support-session-every-page.test.tsx` walks every route now.
 */
export function SupportSessionLayer({ children }: { children: ReactNode }) {
  const [placed, setPlaced] = useState(0);
  const place = useCallback(
    (on: boolean) => setPlaced((count) => count + (on ? 1 : -1)),
    [],
  );
  return (
    <BarPlaced.Provider value={place}>
      {placed === 0 ? <SupportSessionBar /> : null}
      {children}
    </BarPlaced.Provider>
  );
}

function SupportSessionBar() {
  const session = useQuery(supportSessionQueryOptions());
  const exit = useMutation(exitSupportSessionMutationOptions());
  const data = session.data;

  useEffect(() => {
    if (data) {
      noteSupportSessionLive();
      return;
    }
    if (data !== null) return;
    // The server says there is no session: one this tab was in has ended; a mistaken entry is forgotten.
    const was = supportSessionMemory();
    forgetSupportSession();
    if (was === "live") supportEndedDeps.go(SUPPORT_ENDED_PATH);
  }, [data]);

  if (!data) return null;

  return (
    <aside
      aria-label="Support session"
      className={cn(
        "flex shrink-0 flex-col border-b border-border px-4 py-1.5 text-sm",
        statusFill.warning,
      )}
      data-support-session=""
    >
      {/*
       * One line, as tall as its button, like the other bars. Never cut short: who is in and when it
       * ends are the point of it, so on a phone's width it wraps onto a second line.
       */}
      <div className="flex min-h-7 min-w-0 items-center gap-x-2">
        <IconLifebuoy aria-hidden className="size-4 shrink-0 text-warning" />
        <p
          className="min-w-0 flex-1 text-pretty text-foreground"
          title={sentence(data)}
        >
          <span className="font-medium">Support session</span> in{" "}
          {data.organizationName} by {data.staffName}. Ends{" "}
          {whenWords(data.expiresAt)}.
        </p>
        <Button
          className="shrink-0 px-0 text-foreground underline"
          disabled={exit.isPending}
          onClick={() =>
            exit.mutate(undefined, {
              onSuccess: () => supportEndedDeps.go(SUPPORT_ENDED_PATH),
            })
          }
          size="sm"
          variant="link"
        >
          {exit.isPending ? "Exiting…" : "Exit"}
        </Button>
      </div>
      {exit.error ? (
        <p className="text-destructive" role="alert">
          {failureSaid(exit.error)}
        </p>
      ) : null}
    </aside>
  );
}

function sentence(data: {
  organizationName: string;
  staffName: string;
  staffEmail: string;
  expiresAt: string;
}): string {
  return `Support session in ${data.organizationName} by ${data.staffName} (${data.staffEmail}). Ends ${whenWords(data.expiresAt)}.`;
}
