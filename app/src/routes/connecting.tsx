import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ConsentHandoffPage } from "@/components/plugins/consent-handoff";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import {
  leaveConsentHandoff,
  readConsentHandoff,
} from "@/lib/plugins/consent-handoff";

/**
 * The step before an app's sign-in through Composio, in the tab the sign-in opened in. The tab that
 * opened it left what to show in this origin's storage, under the name after `#`; see
 * `storeConsentHandoff`. Not behind sign-in: it asks the API only which design to draw in, and a
 * name nobody left here shows that there is nothing to continue.
 */
export const Route = createFileRoute("/connecting")({
  /*
   * Which design the page draws in, loaded before it paints (`useGateRedesign`): the deployment's
   * answer for anybody, the one read this page makes. A failure is today's design, never an error.
   */
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(authProvidersQueryOptions())
      .catch(() => undefined);
  },
  component: function ConnectingRoute() {
    const [id] = useState(() =>
      decodeURIComponent(window.location.hash.replace(/^#/, "")),
    );
    const [handoff] = useState(() => (id ? readConsentHandoff(id) : null));
    return (
      <ConsentHandoffPage
        handoff={handoff}
        onContinue={(next) => {
          window.location.replace(leaveConsentHandoff(id, next));
        }}
      />
    );
  },
});
