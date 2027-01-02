import type { RedesignOffer } from "../redesign";

/**
 * Whether Account offers Import: only in the new design. The imports area is served by every OpenBot that serves the
 * new design, so the switch alone decides; off, or on an older server, Account is today's, with no Import row.
 */
export function importOffered(redesign: Pick<RedesignOffer, "on">): boolean {
  return redesign.on;
}
