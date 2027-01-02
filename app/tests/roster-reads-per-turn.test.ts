import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { channelListQueryOptions } from "../src/lib/channels/queries";
import {
  applyToRoster,
  type ChannelActivityEvent,
} from "../src/lib/channels/use-channel-events";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { busyEvent, listedRow } from "./roster-rows";

/*
 * Chatting in a conversation the roster never lists (a subthread, a task's thread) reads the roster
 * a couple of times, to learn that it isn't there, and then not at all, however many turns follow.
 *
 * FOUND ON STAGING (build 342, 1 Jan 2027): three short turns in a new subthread read the roster's
 * first page about 20 times. Every event of a turn (the person's line, busy, the Bot's line, not
 * busy) named a conversation the roster didn't hold, and each was taken as the roster being stale.
 * With two tabs open, those reads were what would meet the server's limit on requests at once first.
 */

const originalFetch = globalThis.fetch;
let rosterReads = 0;

beforeEach(() => {
  rosterReads = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://openbot.invalid");
      if (url.pathname !== CONVERSATIONS_PATH)
        throw new Error(`Nothing answers ${url.pathname} here.`);
      rosterReads++;
      // The roster: the person's conversations, never the subthread.
      return Response.json(
        conversationPage([listedRow("followups"), listedRow("hn")]),
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Something said in the conversation, by the person (`agentId` null) or a Bot. */
function said(
  channelId: string,
  agentId: string | null,
  text: string,
): ChannelActivityEvent {
  return {
    channelId,
    lastMessage: text,
    lastMessageAt: new Date().toISOString(),
    lastMessageAgentId: agentId,
  };
}

const landed = () => new Promise((resolve) => setTimeout(resolve, 20));

/** One turn as the socket tells it: the person's line, busy, the Bot's line, not busy. */
async function turn(channelId: string, question: string, answer: string) {
  for (const event of [
    said(channelId, null, question),
    busyEvent(channelId, true),
    said(channelId, "bot-1", answer),
    busyEvent(channelId, false),
  ]) {
    applyToRoster(queryClient, event);
    await landed();
  }
}

let queryClient: QueryClient;

test("three turns in a subthread read the roster a couple of times, then never again", async () => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await queryClient.fetchInfiniteQuery(channelListQueryOptions());
  rosterReads = 0;

  await turn("subthread-1", "391", "That's a prime.");
  // Learning it isn't on the roster: two reads that left it out, and no more.
  expect(rosterReads).toBeLessThanOrEqual(3);
  const learning = rosterReads;

  await turn("subthread-1", "Saturday", "It's a Saturday.");
  await turn("subthread-1", "Bonjour", "Bonjour !");
  expect(rosterReads).toBe(learning);

  // A conversation the roster does list still moves with what is said in it, with no read.
  applyToRoster(queryClient, said("hn", "bot-1", "Done."));
  await landed();
  expect(rosterReads).toBe(learning);
  queryClient.clear();
});
