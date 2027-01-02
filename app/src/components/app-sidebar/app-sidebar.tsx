import type * as React from "react";
import { useState } from "react";
import { AppRailSidebar } from "@/components/layout/rail-sidebar";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { KeptStateProvider } from "@/lib/kept-state";
import { useOpenSection } from "@/lib/sections";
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
 * the strip stays unless the person hides it separately. In a narrow window the sheet carries both.
 * The panel is the open section's: Bots' on the Bots section, Conversations' everywhere else.
 */
export function AppSidebar({
  ...props
}: Omit<React.ComponentProps<typeof AppRailSidebar>, "rail">) {
  const { section } = useOpenSection();
  /*
   * Both panels stay mounted once shown, the one not open out of sight: going back to a panel finds
   * it as it was left (its search, its scroll, which Bots are open). The Bots panel waits to be
   * first opened.
   */
  const bots = section === "bots";
  const [botsShown, setBotsShown] = useState(bots);
  if (bots && !botsShown) setBotsShown(true);
  // One socket for the app, opened here because the sidebar is always there: it keeps the
  // conversation list and every Bot's list in the Bots panel live, whichever panel shows.
  useChannelEvents();

  /*
   * What the panels keep (which Bot is open, each search) is held here, above the Sidebar: a narrow
   * window draws the panels in a sheet instead, which makes them anew (lib/kept-state.tsx).
   */
  return (
    <KeptStateProvider>
      <AppRailSidebar rail={<SectionStrip />} {...props}>
        <ConversationsPanel hidden={bots} />
        {botsShown ? <BotsPanel hidden={!bots} /> : null}
      </AppRailSidebar>
    </KeptStateProvider>
  );
}
