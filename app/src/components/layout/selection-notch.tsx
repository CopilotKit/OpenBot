import { cn } from "@/lib/utils";

/**
 * The mark beside what is open in a sidebar: a notch at the sidebar's left edge with a short bar in
 * it, level with the open section on the strip or the chosen page in Settings and Admin.
 *
 * The window bulging into the sidebar's slab, as the design cuts it: drawn in the window's own pair
 * of colors (`window`, and `window-foreground` for the bar), so it follows light and dark, a skin
 * and a customer's theme, and meets the window's edge beside it with no seam. Its top and bottom
 * flare into the edge, so it reads as part of the edge rather than as a tab laid on it.
 *
 * 14 by 52, centred on its row by the caller. Hidden from a screen reader: the row says it is the
 * current page or the open section itself.
 */
export function SelectionNotch({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("pointer-events-none h-13 w-3.5 text-window", className)}
      data-slot="selection-notch"
      fill="none"
      viewBox="0 0 14 52"
    >
      <path d="M0 0C0 7 12 5 12 14V38C12 47 0 45 0 52Z" fill="currentColor" />
      <rect
        className="fill-window-foreground"
        height="13"
        rx="1.5"
        width="3"
        x="2"
        y="19.5"
      />
    </svg>
  );
}
