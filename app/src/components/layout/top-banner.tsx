import * as React from "react";

/** A page can place a notice in its frame's strip without sharing its state with the frame.
 * Undefined is the classic frame. Null means the new frame hasn't attached the strip yet. */
export const BannerStrip = React.createContext<
  HTMLDivElement | null | undefined
>(undefined);

/**
 * ONE BAR ACROSS THE TOP OF THE PAGE, the one every top banner is drawn as: a support session, a
 * payment, the connection, leaving an organization, the plan, moved Bots, apps and keys, the import
 * reminder, the licence, an update, a new version or Desktop's download, and self-hosting.
 *
 * Each banner keeps its own words, its own controls and, in today's design, its own look (`className`,
 * exactly as before). In the new design they stand in one strip above the content lane
 * (`TopBanners`), and every one of them takes the design's banner from top-banner.css, which reads
 * `data-slot="top-banner"` and `data-tone`: its inset surface, 13px type and the notice's buttons.
 * A new banner drawn with this is in the new design's look without a line of its own;
 * app/tests/top-banners.test.ts fails a banner in the strip that isn't.
 *
 * `tone` is for the two that warn (a support session, a payment that failed or a locked
 * organization): the design writes a warning in its alert colour.
 */
export function TopBanner({
  tone,
  ...props
}: React.ComponentProps<"aside"> & {
  "aria-label": string;
  tone?: "warning" | "destructive";
}) {
  return <aside data-slot="top-banner" data-tone={tone} {...props} />;
}
