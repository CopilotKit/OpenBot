/**
 * The look every notice across the top of the page shares: the connection lost, an update, the plan,
 * a move, self-hosting, an organization left. A row at least 48px tall, as the page's own top bar
 * is, filled with the sidebar's color (`sidebar`) and with a line under it, as the design's Topbar
 * draws a banner: the band across the page's top, level with the sidebar's own top row. Each banner
 * adds how its words and buttons lay out (a row that wraps, or a column).
 *
 * The skins draw three of these (connection, self-host, update) in their own frames, so a change
 * here shows there too.
 */
export const bannerClassName =
  "min-h-12 shrink-0 border-b border-border bg-sidebar px-4 py-2 text-sm";

/**
 * A banner's action drawn as a link (`Button variant="link"`, or an `<a>` with its classes): in the
 * text's color, as the banner's words are, and a little heavier, so it reads as the thing to press.
 * One that leads to another page ends with an arrow (`IconArrowRight`).
 */
export const bannerLinkClassName = "px-0 font-semibold text-foreground";
