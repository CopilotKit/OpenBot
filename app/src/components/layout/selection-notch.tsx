import { cn } from "@/lib/utils";

/**
 * The mark beside what is open in a sidebar: a notch at the sidebar's left edge with a short bar in
 * it, level with the open section on the strip or the chosen page in Settings and Admin.
 *
 * The window bulging into the sidebar's slab, to the design's outline (Figma's Navigation item,
 * "Active Opened"): a bell 14 by 52, flat along the slab's edge, centred on its 40px row. Its fill
 * is the window's, dots and all (`.selection-notch` in styles.css), so it reads as part of the window
 * beside it, and the bar in it is the slab's own color (`sidebar`). Drawn with tokens, so it follows
 * light and dark, a skin and a customer's theme.
 *
 * Centred on its row by the caller. Hidden from a screen reader: the row says it is the current page
 * or the open section itself.
 */
export function SelectionNotch({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "selection-notch pointer-events-none relative block h-13 w-3.5 shrink-0",
        className,
      )}
      data-slot="selection-notch"
    >
      <span className="absolute top-1/2 left-0.5 h-3.25 w-0.75 -translate-y-1/2 rounded-full bg-sidebar" />
    </span>
  );
}
