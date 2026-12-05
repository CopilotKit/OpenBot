import type * as React from "react";
import { useState } from "react";
import { useBeforeCommandNavigate } from "@/components/navigation/command-menu";
import { SIDEBAR_SLAB } from "@/components/layout/sidebar-shell";
import { SIDEBAR_SHORTCUT_LABEL } from "@/components/layout/sidebar-toggle";
import { Sidebar, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { useOpenSection } from "@/lib/sections";
import { cn } from "@/lib/utils";
import { BotsPanel } from "./bots-panel";
import { ConversationsPanel } from "./conversations-panel";
import { SectionStrip } from "./section-strip";

export {
  hasUnseenActivity,
  isUnread,
  matchingChannels,
  pinnedFirst,
  SEARCH_DEBOUNCE_MS,
  SEARCH_HINT,
  SEARCH_SCOPE,
} from "./conversations-panel";

/**
 * The app's sidebar: the strip of sections, and beside it the open section's panel.
 *
 * Two sidebars inside one, the sidebar library's own way of drawing an icon strip beside a panel.
 * Hiding the panel (⌘B, the edge, a section with no panel) collapses this one down to the strip;
 * the strip never moves. In a narrow window the sheet carries both. The panel is the open section's:
 * Bots' on the Bots section, Conversations' everywhere else.
 */
export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { setOpenMobile, state } = useSidebar();
  const { section } = useOpenSection();
  /*
   * Both panels stay mounted once shown, the one not open out of sight: going back to a panel finds
   * it as it was left (its search, its scroll, which Bots are open). The Bots panel waits to be
   * first opened.
   */
  const bots = section === "bots";
  const [botsShown, setBotsShown] = useState(bots);
  if (bots && !botsShown) setBotsShown(true);
  // Opened with Cmd/Ctrl+K over the phone sidebar, the menu closes it before it navigates.
  useBeforeCommandNavigate(() => setOpenMobile(false));
  // One socket for the app, opened here because the sidebar is always there: it keeps the
  // conversation list and every Bot's list in the Bots panel live, whichever panel shows.
  useChannelEvents();

  return (
    <Sidebar
      // A slab on the window, the window showing at its edges and between its corners and the page's.
      className={cn("overflow-hidden", SIDEBAR_SLAB)}
      collapsible="icon"
      variant="inset"
      {...props}
    >
      {/*
       * In OpenBot Desktop on macOS, what shows of this row past the strip moves the window too. In
       * a narrow window the sheet is the slab, and the panel lies in it the same way.
       */}
      <div className="flex h-full min-h-0 flex-row" data-desktop-drag="">
        <SectionStrip />
        <ConversationsPanel hidden={bots} />
        {botsShown ? <BotsPanel hidden={!bots} /> : null}
      </div>
      {/* Folded down to the strip, its edge says how to bring the panel back. */}
      {state === "collapsed" ? (
        <Tooltip>
          {/* The rail's own slot, which the trigger's would otherwise replace. */}
          <TooltipTrigger
            data-slot="sidebar-rail"
            render={<SidebarRail title={undefined} />}
          />
          <TooltipContent side="right" sideOffset={4}>
            Show sidebar
            <span className="text-background/60">{SIDEBAR_SHORTCUT_LABEL}</span>
          </TooltipContent>
        </Tooltip>
      ) : (
        <SidebarRail />
      )}
    </Sidebar>
  );
}
