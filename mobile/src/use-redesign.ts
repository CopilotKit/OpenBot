import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
} from "react";
import { authClient } from "./auth";
import { queries } from "./queries";
import { type RedesignOffer, redesignOffer } from "./redesign";
import { useLoad } from "./use-load";

/** An offer a part of the screen is drawn with instead of the server's: the gallery's samples. */
const Preview = createContext<RedesignOffer | null>(null);

/**
 * Draws its children as the new design, whatever the server offers: for the development gallery,
 * which shows the new design's parts with nobody signed in. No screen a person uses wraps it.
 */
export function RedesignPreview({
  offer,
  children,
}: {
  offer: RedesignOffer;
  children: ReactNode;
}) {
  return createElement(Preview.Provider, { value: offer }, children);
}

/**
 * What of the new design the signed-in person gets (./redesign.ts), from the deployment the phone holds. Signed out,
 * or before the answer arrives, nothing of it. `signedIn` is for a screen that already knows; without it the phone's
 * own session decides. Inside a `RedesignPreview`, its offer.
 */
export function useRedesign(signedIn?: boolean): RedesignOffer {
  const preview = useContext(Preview);
  const { data: session } = authClient.useSession();
  const deployment = useLoad(
    queries.deployment(),
    signedIn ?? Boolean(session),
  );
  return preview ?? redesignOffer(deployment.data);
}
