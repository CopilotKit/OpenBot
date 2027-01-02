import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  client,
  clientRequest,
  REQUESTS_AT_ONCE,
  UPLOADS_AT_ONCE,
} from "@/lib/client";

/**
 * However many requests a screen asks for at once, the app has at most `REQUESTS_AT_ONCE` of them in
 * flight to its OpenBot; the rest wait their turn and go out as answers come back.
 *
 * WHY. OpenBot answers a person's requests only so many at once, and refuses one more with a 429.
 * The home page asked for every Bot's skills at once, one request a Bot, and in an organization of
 * 50 Bots it was refused (2026-12-09). Browsers once held a page to 6 connections to a server,
 * which held such a burst; over HTTP/2 nothing did. This holds it for every request through the
 * client, so a screen written tomorrow can't do it again.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

type Held = { path: string; answer: () => void };

/** A server that answers only when told to, and counts what it holds at once. */
function holdingServer() {
  const held: Held[] = [];
  const reached: string[] = [];
  let most = 0;
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      reached.push(path);
      return new Promise<Response>((resolve) => {
        held.push({
          path,
          answer: () =>
            resolve(NativeResponse.json({ value: path }, { status: 200 })),
        });
        most = Math.max(most, held.length);
      });
    },
    { preconnect: () => undefined },
  );
  return {
    held,
    reached,
    most: () => most,
    /** Answer everything held now, and let the next ones go out. */
    async answerAll() {
      const now = held.splice(0);
      for (const request of now) request.answer();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(() => {
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

test("50 requests asked at once go out a few at a time, never more than the page's places, and every one is answered", async () => {
  const server = holdingServer();
  const asked = Array.from({ length: 50 }, (_, index) =>
    client<string>(
      `/api/v2/organizations/default/bots/bot-${index}/grants`,
      "value",
    ),
  );
  await settle();
  // Only the page's places went out; the rest wait.
  expect(server.held).toHaveLength(REQUESTS_AT_ONCE);
  /*
   * Small enough that two tabs together stay well inside what a server takes from one person at
   * once: at 12 a tab, two tabs were refused on staging (builds 332 to 340, 1 Jan 2027); at 4, none
   * was.
   */
  expect(REQUESTS_AT_ONCE).toBeLessThanOrEqual(4);

  for (
    let round = 0;
    round < 200 && (server.reached.length < 50 || server.held.length > 0);
    round += 1
  ) {
    expect(server.held.length).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
    await server.answerAll();
  }

  const answers = await Promise.all(asked);
  expect(answers).toHaveLength(50);
  // In the order they were asked.
  expect(server.reached).toEqual(
    answers.map(
      (_, index) => `/api/v2/organizations/default/bots/bot-${index}/grants`,
    ),
  );
  expect(server.most()).toBe(REQUESTS_AT_ONCE);
});

test("files still going out on a slow connection never keep a read from starting", async () => {
  const server = holdingServer();
  // More files than the page has places, each answered only once all of it has gone (never, here).
  const files = Array.from({ length: REQUESTS_AT_ONCE + 2 }, (_, index) =>
    clientRequest(`/api/v2/organizations/default/files/file-${index}`, {
      method: "PUT",
      body: new Blob(["a part of a file"]),
    }),
  );
  await settle();
  expect(server.held).toHaveLength(UPLOADS_AT_ONCE);
  // A read asked now goes out at once, beside them.
  const read = client<string>("/api/v2/organizations/default/bots", "value");
  await settle();
  expect(server.reached).toContain("/api/v2/organizations/default/bots");
  expect(server.held.length).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
  for (let round = 0; round < 20 && server.held.length > 0; round += 1)
    await server.answerAll();
  await read;
  await Promise.all(files);
});

test("a request given up on while it waits its turn is never sent", async () => {
  const server = holdingServer();
  const busy = Array.from({ length: REQUESTS_AT_ONCE }, (_, index) =>
    client<string>(`/api/busy/${index}`, "value"),
  );
  const gaveUp = new AbortController();
  const waiting = client(`/api/given-up`, { signal: gaveUp.signal });
  await settle();
  gaveUp.abort();
  await expect(waiting).rejects.toThrow();
  await server.answerAll();
  await Promise.all(busy);
  await settle();
  expect(server.reached).not.toContain("/api/given-up");
});
