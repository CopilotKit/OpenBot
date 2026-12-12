/**
 * A TURN THIS APP ASKS THE SERVER TO START IS TOLD THE CARDS THIS APP DRAWS.
 *
 * A run the app starts declares its cards in `forwardedProps` (lib/copilot/drawn-cards.ts). A message
 * in a group conversation and Carry on go through the API instead, and the server starts the turn,
 * so it was told no card is shown and a Bot spelled out the step beside the card the app had drawn.
 * Both requests now name the same cards in `OpenBot-Cards`. Not when embedded: the page then talks to
 * an OpenBot on another origin, whose CORS may not list the header.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { DRAWN_CARDS_HEADER } from "@openbot/shared/drawn-cards";
import { QueryClient } from "@tanstack/react-query";
import { carryOnInConversation } from "../src/lib/channels/mutations";
import { drawnCards } from "../src/lib/copilot/drawn-cards";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import { sendGroupMessageMutationOptions } from "../src/lib/groups";

const realFetch = globalThis.fetch;
let sent: { url: string; headers: Headers }[];

beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers) });
    return Response.json(
      { id: "m1", queued: true, started: true },
      { status: 202 },
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

async function sendToGroup() {
  const options = sendGroupMessageMutationOptions(new QueryClient(), "group-1");
  await options.mutationFn?.(
    { id: "m1", text: "Who can connect my calendar?", agentId: null },
    // TanStack Query's own context; the send reads none of it.
    undefined as never,
  );
}

async function carryOn() {
  await carryOnInConversation(new QueryClient(), {
    channelId: "conversation-1",
    botId: "bot-1",
    apps: ["Gmail"],
    toolCallIds: ["call-1"],
  });
}

test.each([
  ["a message in a group conversation", sendToGroup, "/messages"],
  ["Carry on", carryOn, "/carry-on"],
])("%s names the cards this app draws", async (_, ask, path) => {
  await ask();
  const request = sent.find(({ url }) => url.includes(path));
  expect(request).toBeDefined();
  expect(
    JSON.parse(request?.headers.get(DRAWN_CARDS_HEADER) ?? "null"),
  ).toEqual(drawnCards());
});

test("embedded on another origin, neither names them", async () => {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "host-assertion",
  });
  await sendToGroup();
  await carryOn();
  expect(sent.length).toBeGreaterThanOrEqual(2);
  for (const request of sent)
    expect(request.headers.has(DRAWN_CARDS_HEADER)).toBe(false);
});
