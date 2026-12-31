import { queries } from "./queries";
import { type RedesignOffer, redesignOffer } from "./redesign";
import { useLoad } from "./use-load";

/** The new design's offer to the signed-in person, from the deployment the phone holds (./redesign.ts). */
export function useRedesign(signedIn = true): RedesignOffer {
  const deployment = useLoad(queries.deployment(), signedIn);
  return redesignOffer(deployment.data);
}
