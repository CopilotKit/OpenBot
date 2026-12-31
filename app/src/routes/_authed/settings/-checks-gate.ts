import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { redesignOffered } from "@/routes/_authed/_app/-redesign-old-address";

/**
 * Checks across Bots and Morning brief are the new design's pages. Where it isn't offered (the switch
 * off, an older server, no answer), each sends people to today's page for the same setting, so a link
 * the screen guide or a Bot gives works either way, and nobody without the switch sees the new pages.
 * Asked in `beforeLoad`, before anything on the page is read.
 */
export async function onlyWithRedesign(
  client: QueryClient | undefined,
  today: string,
): Promise<void> {
  if (await redesignOffered(client)) return;
  throw redirect({ to: today as never, replace: true });
}
