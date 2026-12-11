import type { ReactNode } from "react";
import { Sidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

/**
 * The page's inset beside a panel (`SectionPanel`), for the shells that draw one: `AppFrame` and its
 * skeleton.
 *
 * Only the strip sits on the sidebar's tint. The panel and the page are one white card, the page's
 * left border the divider between them, so while the panel shows the page drops its left corners.
 * Folded to the strip, the page starts right after it, 8px past the strip as the strip is 8px from
 * the window's edge, where the primitive would leave 16px. So the strip is centred in its band
 * whether the panel shows or not, and the card's edge stays put.
 */
/**
 * The left half of the page's card, for what sits beside the page in a sidebar: a section's panel,
 * and Settings' and Admin's lists. From 768px it is white in the page's border, open on its right,
 * and reaches over the sidebar's 8px right padding to meet the page, whose left border divides them.
 * In a narrow window it is in the sidebar's sheet, on the sheet's tint.
 */
export const CARD_BESIDE_PAGE =
  "md:-mr-2 md:rounded-l-lg md:border md:border-sidebar-border md:border-r-0 md:bg-background";

export const INSET_BESIDE_PANEL =
  "md:peer-data-[variant=inset]:peer-data-[state=expanded]:rounded-l-none md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-0";

/**
 * The panel beside the strip: the open section's title, its buttons at the right of the title, and
 * what the section lists under them. It fills whatever width the strip leaves.
 *
 * `hidden` keeps a panel that is not the open section's mounted out of sight, so going back to it
 * finds it as it was left: its search, its scroll, what is open in it.
 *
 * From 768px it is the left half of the page's card (`INSET_BESIDE_PANEL`): white, in the page's
 * border, 8px clear of the strip, and reaching over the sidebar's 8px right padding to meet the
 * page. Folding the sidebar folds it away; a caller does not hide it for that. In a narrow window it is in the sidebar's sheet, on the sheet's tint.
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
        "w-auto min-w-0 flex-1 bg-transparent in-data-[desktop-titlebar=overlay]:pt-8",
        CARD_BESIDE_PAGE,
        "md:ml-2",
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
