import type { ReactNode } from "react";
import { Sidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

/**
 * Settings and Admin use this panel beside the page. From 768px it shares the page's background
 * and meets the page across its left border.
 * In a narrow window it is in the sidebar's sheet, on the sheet's tint.
 */
export const CARD_BESIDE_PAGE =
  "md:-mr-2 md:rounded-l-lg md:border md:border-sidebar-border md:border-r-0 md:bg-background";

/**
 * The panel beside the strip: the open section's title, its buttons at the right of the title, and
 * what the section lists under them. It fills whatever width the strip leaves.
 *
 * `hidden` keeps a panel that is not the open section's mounted out of sight, so going back to it
 * finds it as it was left: its search, its scroll, what is open in it.
 *
 * The panel shares the strip's surface, with a hairline between them. Folding the sidebar folds
 * the panel away. In a narrow window the sheet draws the same pair.
 *
 * In OpenBot Desktop on macOS the window's buttons sit over the sidebar's top-left corner
 * (`data-desktop-titlebar`, macOS only), so the panel then starts 32px lower, below them, level with
 * the strip (`Strip`). The room above it and the title's row move the window, as a Mac title bar
 * does; the title's buttons stay buttons (`data-desktop-drag`, "deep" for the row).
 */
export function SectionPanel({
  title,
  actions,
  accessory,
  children,
  className,
  hidden = false,
}: {
  title: ReactNode;
  actions?: ReactNode;
  /** After `actions`, at the row's end: the phone app's account button, where it has no sidebar. */
  accessory?: ReactNode;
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
        "relative w-auto min-w-0 flex-1 bg-transparent in-data-[desktop-titlebar=overlay]:pt-8",
        // Paint the divider inside the panel so the separator takes up no room. In the Mac sheet
        // it begins below the title bar, which is shared by the strip and the panel.
        "before:pointer-events-none before:absolute before:inset-y-0 before:start-0 before:w-(--hairline) before:bg-sidebar-border max-md:in-data-[desktop-titlebar=overlay]:before:top-8",
        /*
         * Folding the sidebar narrows it to nothing, its title, search and rows cut short as they go,
         * so it shrinks into the strip rather than vanishing or being slid over. It goes invisible
         * only once the sidebar has finished folding (styles.css times both), out of reach of the
         * keyboard while folded.
         */
        "overflow-hidden transition-[visibility] duration-300 group-data-[collapsible=icon]:invisible",
        className,
      )}
      hidden={hidden}
    >
      {/*
       * No gap between the title and its actions: at the panel's floor (`SIDEBAR_MIN_WIDTH`) Inter's
       * "Conversations" needs every pixel left of the New conversation button, and wider, the title
       * fills the space anyway.
       */}
      <div
        className="flex h-12 shrink-0 items-center pr-2 pl-4"
        data-desktop-drag="deep"
        data-slot="section-panel-header"
      >
        <h2 className="min-w-0 flex-1 truncate font-semibold text-base tracking-tight">
          {title}
        </h2>
        {actions}
        {accessory}
      </div>
      {children}
    </Sidebar>
  );
}
