import type { ReactNode } from "react";
import { Sidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

/**
 * The panel beside the strip: the open section's title, its buttons at the right of the title, and
 * what the section lists under them. It fills whatever width the strip leaves.
 *
 * It is the page's level (`background`) laid into the sidebar's slab, as the design draws it: flush
 * with the slab's right and bottom edges, and its own corners, top and bottom, where it meets the
 * strip. Folded down to the strip, the page takes its place there and rounds those corners too.
 *
 * `hidden` keeps a panel that is not the open section's mounted out of sight, so going back to it
 * finds it as it was left: its search, its scroll, what is open in it.
 *
 * In OpenBot Desktop on macOS the window's buttons sit over the sidebar's top-left corner
 * (`data-desktop-titlebar`, macOS only), in a row of their own across the sidebar's top. The panel
 * then starts below that row, level with the strip (`Strip`), and the row above it moves the window,
 * as a Mac title bar does. So does the title's row; the title's buttons stay buttons
 * (`data-desktop-drag`, "deep" for the row).
 */
export function SectionPanel({
  title,
  actions,
  children,
  className,
  hidden = false,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  hidden?: boolean;
}) {
  return (
    <Sidebar
      collapsible="none"
      data-slot="section-panel"
      data-desktop-drag=""
      className={cn(
        "h-auto w-auto min-w-0 flex-1 overflow-hidden rounded-l-lg bg-background in-data-[desktop-titlebar=overlay]:mt-12",
        className,
      )}
      hidden={hidden}
    >
      <div
        className="mt-1.5 flex h-9 shrink-0 items-center gap-0.5 px-3"
        data-desktop-drag="deep"
      >
        <h2 className="min-w-0 flex-1 truncate font-semibold text-base tracking-tight">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </Sidebar>
  );
}
