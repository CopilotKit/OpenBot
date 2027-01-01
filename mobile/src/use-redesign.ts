import { authClient } from "./auth";
import { queries } from "./queries";
import { type RedesignOffer, redesignOffer } from "./redesign";
import { useLoad } from "./use-load";

/**
 * What of the new design the signed-in person gets (./redesign.ts), from the deployment the phone holds. Signed out,
 * or before the answer arrives, nothing of it. `signedIn` is for a screen that already knows; without it the phone's
 * own session decides.
 */
export function useRedesign(signedIn?: boolean): RedesignOffer {
  const { data: session } = authClient.useSession();
  const deployment = useLoad(
    queries.deployment(),
    signedIn ?? Boolean(session),
  );
  return redesignOffer(deployment.data);
}
