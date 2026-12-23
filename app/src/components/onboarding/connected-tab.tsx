import { useQuery } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import { useConfirmReturnedConnection } from "@/lib/plugins/confirm-returned";
import {
  forgetConnectReturn,
  heldConnectReturnPath,
} from "@/lib/plugins/connect-return";
import { signsInInThisWindow } from "@/lib/plugins/consent-tab";
import { Stage } from "./stage";

const SAID = {
  confirming: "Finishing the connection…",
  connected: "Connected. You can close this tab.",
  failed: "Couldn't connect that account. Close this tab and try again.",
} as const;

/**
 * The tab an app's sign-in ran in, back on OpenBot while onboarding is still open: one sentence and
 * no app frame. Onboarding is in the other tab, and sees the connection there.
 *
 * The onboarding gate lets only this page through (`onboardingLetsThrough` in routes/_authed.tsx):
 * the app's page this tab was opened for, or the list with a failed sign-in's report.
 */
export function ConnectedTab() {
  const location = useRouterState({ select: (state) => state.location });
  const match = /^\/connections\/([^/]+)$/.exec(location.pathname);
  const app = match ? decodeURIComponent(match[1]) : null;
  const { state } = useConfirmReturnedConnection(app);
  const router = useRouter();
  // Where onboarding was, read before the note is dropped.
  const [back] = useState(heldConnectReturnPath);
  useEffect(() => {
    if (state === "confirming") return;
    // Done with: a reload of this tab goes to onboarding, as any other page does.
    forgetConnectReturn();
    /*
     * A HOME SCREEN WEB APP HAS ONE WINDOW, and the sign-in ran in it: there is no tab to close,
     * so it goes back to onboarding, which reads the connection again. A tab opened for the
     * sign-in closes itself once connected, back to onboarding's tab. Where the browser won't let
     * it, the sentence says to close it.
     */
    if (signsInInThisWindow()) {
      if (back) router.history.replace(back);
      return;
    }
    if (state === "connected") window.close();
  }, [state, back, router]);
  return (
    <Stage>
      <h1 aria-live="polite" className="text-xl font-medium">
        {SAID[state]}
      </h1>
    </Stage>
  );
}

/**
 * The page, or, while onboarding is open, the sign-in's tab in its place. Wraps the app's frame
 * (`routes/_authed/_app.tsx`), since the gate lets no other page of it through then.
 */
export function UnlessOnboarding({ children }: { children: ReactNode }) {
  const user = useQuery(currentUserQueryOptions()).data;
  if (user && needsOnboarding(user)) return <ConnectedTab />;
  return children;
}
