import { useQuery } from "@tanstack/react-query";
import { AttentionNotices } from "@/components/bot-profile/attention";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";

/**
 * WHAT KEEPS EVERY SCREEN LIVE, mounted once for the signed-in app (routes/_authed.tsx), above every
 * frame: today's sidebar, a skin's, the new design's and its phone shell, and the settings and admin
 * frames. So no frame has to remember it, and switching frames (the new design's switch arriving, a
 * skin chosen) never closes it and opens it again.
 *
 * - The conversation events socket (`useChannelEvents`): the lists, unread, titles, working dots,
 *   who drives a shared conversation and its lines, all as they change. One socket for the app.
 * - The browser's notices (`AttentionNotices`): a Bot starting to need the person, and a ping.
 *
 * Both lived in today's sidebar alone, so the new design's frame, which never draws it, had neither.
 * Not while onboarding is open: the app isn't drawn yet, as before.
 */
export function LiveUpdates() {
  const user = useQuery(currentUserQueryOptions()).data;
  if (!user || needsOnboarding(user)) return null;
  return <Live />;
}

function Live() {
  useChannelEvents();
  return <AttentionNotices />;
}
