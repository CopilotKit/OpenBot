import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import { queryOptions } from "@tanstack/react-query";
import {
  getBotBrowser,
  getBotBrowserNetworkRequest,
  listBotBrowserConsoleMessages,
  listBotBrowserNetworkRequests,
  listBotBrowserSignIns,
} from "@/lib/api/generated/browsers/browsers";
import type {
  BotBrowserSignIn,
  BrowserConsoleMessage,
  BrowserNetworkRequest,
  BrowserNetworkRequestDetail,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { BROWSER_POLL_MS } from "@/lib/browser/queries";

export const botBrowserKeys = {
  all: ["bot-browser"] as const,
  state: (botId: string) => ["bot-browser", "state", botId] as const,
  signIns: (botId: string) => ["bot-browser", "sign-ins", botId] as const,
  console: (botId: string, tabId: string) =>
    ["bot-browser", "console", botId, { tabId }] as const,
  network: (botId: string, tabId: string) =>
    ["bot-browser", "network", botId, { tabId }] as const,
  networkRequest: (botId: string, requestId: string, body: boolean) =>
    ["bot-browser", "network-request", botId, requestId, { body }] as const,
};

/** One console message of a page in a Bot's browser, as the server keeps it. */
export type BotBrowserConsoleMessage = BrowserConsoleMessage;
/** One network request a page in a Bot's browser made. */
export type BotBrowserNetworkRequest = BrowserNetworkRequest;
/** One network request with its headers, and its body when asked. */
export type BotBrowserNetworkRequestDetail = BrowserNetworkRequestDetail;

/** As many entries as the browser keeps of a tab (the API's limit): one read takes all it has. */
export const BOT_BROWSER_LOG_KEPT = 500;

/**
 * What the panel holds after a read: `kept`, with each entry `answer` names again replaced where it was (a request
 * that has finished since), the new ones after them in the answer's order, and no more than the browser keeps.
 */
export function mergeLog<T extends { id: string }>(
  kept: readonly T[],
  answer: readonly T[],
): T[] {
  const fresh = new Map(answer.map((entry) => [entry.id, entry]));
  const merged = kept.map((entry) => fresh.get(entry.id) ?? entry);
  const known = new Set(kept.map((entry) => entry.id));
  for (const entry of answer) if (!known.has(entry.id)) merged.push(entry);
  return merged.slice(-BOT_BROWSER_LOG_KEPT);
}

/** How long a request still waiting for its answer is read again, for its status: a socket or a stream never ends. */
export const PENDING_FOLLOWED_MS = 30_000;

/** Whether a request has neither an answer nor a failure yet. */
export function pending(request: BrowserNetworkRequest): boolean {
  return (
    (request.status ?? null) === null && (request.failure ?? null) === null
  );
}

/**
 * Where the next read of the network log starts: after the last request held, or, while a request sent in the last
 * `PENDING_FOLLOWED_MS` is still waiting, just before the oldest of those, so its status arrives when it finishes. The
 * browser updates a request in place, under the same id, as DevTools' own Network panel does.
 */
export function networkSince(
  kept: readonly BrowserNetworkRequest[],
  now = Date.now(),
): string | undefined {
  const oldest = kept.findIndex(
    (request) =>
      pending(request) && now - Date.parse(request.at) < PENDING_FOLLOWED_MS,
  );
  if (oldest === -1) return kept.at(-1)?.id;
  return oldest === 0 ? undefined : kept[oldest - 1]?.id;
}

/**
 * The console of the tab shown in a Bot's browser, newest last, for the person's Developer tools panel. Read every
 * second while the panel is open, as the bar's own state is, and only what came after the last message held (`since`),
 * added to what is held. Never read while the page is hidden (TanStack's interval stops there). Anybody who may use the
 * Bot reads it; nobody needs control. Asked only where the deployment offers it (`useOffersBotBrowserLogs`).
 */
export function botBrowserConsoleQueryOptions(botId: string, tabId: string) {
  const queryKey = botBrowserKeys.console(botId, tabId);
  return queryOptions({
    queryKey,
    queryFn: async ({
      client,
      signal,
    }): Promise<BotBrowserConsoleMessage[]> => {
      const kept =
        client.getQueryData<BotBrowserConsoleMessage[]>(queryKey) ?? [];
      const since = kept.at(-1)?.id;
      const answer = await listBotBrowserConsoleMessages(
        organizationId(),
        botId,
        { tabId, limit: BOT_BROWSER_LOG_KEPT, ...(since ? { since } : {}) },
        { fallback: "Couldn't read the console.", signal },
      );
      return mergeLog(kept, answer.messages);
    },
    refetchInterval: BROWSER_POLL_MS,
  });
}

/**
 * The network requests of the tab shown in a Bot's browser, newest last, read as the console is: every second while
 * the panel is open, from where `networkSince` says, merged by id with what is held.
 */
export function botBrowserNetworkQueryOptions(botId: string, tabId: string) {
  const queryKey = botBrowserKeys.network(botId, tabId);
  return queryOptions({
    queryKey,
    queryFn: async ({
      client,
      signal,
    }): Promise<BotBrowserNetworkRequest[]> => {
      const kept =
        client.getQueryData<BotBrowserNetworkRequest[]>(queryKey) ?? [];
      const since = networkSince(kept);
      const answer = await listBotBrowserNetworkRequests(
        organizationId(),
        botId,
        { tabId, limit: BOT_BROWSER_LOG_KEPT, ...(since ? { since } : {}) },
        { fallback: "Couldn't read the network requests.", signal },
      );
      return mergeLog(kept, answer.requests);
    },
    refetchInterval: BROWSER_POLL_MS,
  });
}

/**
 * One request's headers (credentials redacted by the server), and with `body` the start of its answer's body. Read
 * when the person opens the request in the panel, and the body only when they ask for it.
 */
export function botBrowserNetworkRequestQueryOptions(
  botId: string,
  requestId: string,
  body = false,
) {
  return queryOptions({
    queryKey: botBrowserKeys.networkRequest(botId, requestId, body),
    queryFn: ({ signal }): Promise<BotBrowserNetworkRequestDetail> =>
      getBotBrowserNetworkRequest(
        organizationId(),
        botId,
        requestId,
        body ? { body: true } : undefined,
        {
          fallback: "Couldn't read that request. It may have left the log.",
          signal,
        },
      ),
  });
}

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
    queryFn: async ({ signal }): Promise<BotBrowserSite[]> =>
      (
        await listBotBrowserSignIns(organizationId(), botId, {
          signal,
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
    queryFn: ({ signal }): Promise<BotBrowserApiState> =>
      getBotBrowser(organizationId(), botId, {
        signal,
        fallback: "Couldn't load the Bot's browser.",
      }),
    refetchInterval: BROWSER_POLL_MS,
  });
}
