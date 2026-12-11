import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import { markChannelReadMutationOptions } from "@/lib/channels/mutations";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  answerBotAttention,
  attentionOf,
  BOT_ATTENTION_PATH,
  noContent,
} from "./bots-api";
import { deferred } from "./press-at-once.harness";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * Opening a conversation marks it read, and that is done when the server has the mark. The Bots
 * badge's count of what is unread is read again after it, behind the screen.
 *
 * FOUND in the "anything you do takes 4 or 5 seconds" sweep: the mark-read write returned the
 * badge's refetch from its onSuccess, so TanStack Query held the write pending until that read had
 * answered too (https://tanstack.com/query/v5/docs/framework/react/guides/invalidations-from-mutations).
 * Nothing is drawn from the write's pending state today, so this pins the shape: the write settles
 * on the server's answer, and the badge's read still goes out after it.
 */
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const MARK_READ =
  "/api/v2/organizations/default/conversations/conversation-1/mark-read";

test("a conversation marked read is done on the server's answer, with the badge's read still out", async () => {
  setCurrentOrganization("default");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const attention = deferred();
  const asked: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.invalid").pathname;
    asked.push(`${init?.method ?? "GET"} ${path}`);
    if (path === MARK_READ) return noContent();
    if (path === BOT_ATTENTION_PATH) {
      if (asked.filter((line) => line.endsWith(path)).length > 1)
        await attention.promise;
      return answerBotAttention(input, init, {
        bots: [attentionOf("planner", "Planner", { unread: 1 })],
      });
    }
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as typeof fetch;

  // The Bots badge, watching what each Bot has waiting.
  const badge = new QueryObserver(client, botAttentionQueryOptions());
  const stop = badge.subscribe(() => {});
  await badge.refetch();

  const write = client
    .getMutationCache()
    .build(client, markChannelReadMutationOptions(client));
  const done = write.execute("conversation-1").then(() => "done");
  // The badge's read is held until the test lets it go, below: a mark that waited on it would never
  // be done, and meets the test's own timeout. No timer of ours races it.
  expect(await done).toBe("done");
  // The badge is read again all the same, after the mark.
  expect(asked.filter((line) => line === `GET ${BOT_ATTENTION_PATH}`)).toEqual([
    `GET ${BOT_ATTENTION_PATH}`,
    `GET ${BOT_ATTENTION_PATH}`,
  ]);
  attention.release();
  await done;
  stop();
  client.clear();
});
