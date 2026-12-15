import { useState } from "react";
import { authClient } from "../auth";
import { unregisterPush } from "../notifications";

/** Sign out from a step: the way out of onboarding that isn't a skip. */
export function useSignOut() {
  const [busy, setBusy] = useState(false);
  const signOut = () => {
    setBusy(true);
    void (async () => {
      await unregisterPush().catch(() => {});
      await authClient.signOut().catch(() => {});
      setBusy(false);
    })();
  };
  return { busy, signOut, label: busy ? "Signing out…" : "Sign out" };
}
