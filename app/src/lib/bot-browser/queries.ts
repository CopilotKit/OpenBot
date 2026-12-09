import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import { queryOptions } from "@tanstack/react-query";
import {
  getBotBrowser,
  listBotBrowserSignIns,
} from "@/lib/api/generated/browsers/browsers";
import type { BotBrowserSignIn } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { BROWSER_POLL_MS } from "@/lib/browser/queries";

export const botBrowserKeys = {
  all: ["bot-browser"] as const,
  state: (botId: string) => ["bot-browser", "state", botId] as const,
  signIns: (botId: string) => ["bot-browser", "sign-ins", botId] as const,
};

/** One site the person signed a Bot's browser in to, and when. */
export type BotBrowserSite = BotBrowserSignIn;

/**
 * The sites the signed-in person signed this Bot's browser in to, newest first. Only theirs: the
 * server never lists another person's sign-ins to the same Bot. Reading it never starts the
 * computer. Asked only where the deployment offers it (`useOffersBotBrowserSignIns`).
 */
export function botBrowserSignInsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botBrowserKeys.signIns(botId),
    queryFn: async (): Promise<BotBrowserSite[]> =>
      (
        await listBotBrowserSignIns(organizationId(), botId, {
          fallback: "Couldn't load the sites this Bot is signed in to.",
        })
      ).signIns,
  });
}

/**
 * A Bot's browser as a person working in it sees it: its tabs, the Recorder's own report, and the server's verdicts on
 * the signed-in person, whether they hold the wheel (`mine`, so the bar and Record are live for them) and whether the
 * recording running is theirs (`recordingIsMine`).
 *
 * Read every second while the Bot's screen is open full size, as the Browser page reads the person's own, because what
 * changes (where the Bot is, the tabs, a recording's actions, who holds the wheel) changes on the computer rather than
 * here. Reading it never launches the browser.
 */
export function botBrowserStateQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botBrowserKeys.state(botId),
    queryFn: (): Promise<BotBrowserApiState> =>
      getBotBrowser(organizationId(), botId, {
        fallback: "Couldn't load the Bot's browser.",
      }),
    refetchInterval: BROWSER_POLL_MS,
  });
}
