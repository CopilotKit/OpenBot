import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { serverHasMessage } from "../src/lib/channels/message-held";
import { groupKeys, groupQueryOptions } from "../src/lib/groups";

/**
 * NO READ OF A CONVERSATION ASKS FOR A REFUSAL. The app's reads that ask only for what follows a message
 * (`after`) meet messages the server doesn't hold as a matter of course: a kept copy whose send a reload
 * cut off, a line deleted since it was held. They ask with `reportAfter`, and the server answers 200 and
 * says it didn't find the message, rather than 400. On staging every opening of a chat with a kept
 * message logged two refused reads (Jan 2027), one of them asked for on purpose: the kept-message check
 * read after a made-up id to prove the server reads `after` at all.
 *
 * The stand-in server answers exactly as OpenBot's does, in both modes (pinned first below): without
 * reportAfter an id the conversation doesn't hold is refused with 400 ("That message isn't in this
 * conversation. Read it again without after."); with it, 200 with the page the read without after
 * answers, and `after: { messageId, found: false }`. A held id answers what follows it, and with
 * reportAfter says found: true.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
const line = (id: string, minute: number) => ({
  id,
  role: "person",
  personId: "p_ada",
  botId: null,
  text: id,
  status: "completed",
  createdAt: at(minute),
});

/** The conversation as the server holds it, newest first. */
const STORED = [line("m3", 3), line("m2", 2), line("m1", 1)];

type Asked = { url: string; status: number };

/** OpenBot's listConversationMessages rule for `after` and `reportAfter`, and every other read answered plainly. */
function standIn(asked: Asked[]) {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const reply = (status: number, body: unknown) => {
      asked.push({ url: `${url.pathname}${url.search}`, status });
      return Response.json(body, { status });
    };
    if (url.pathname.endsWith("/members"))
      return reply(200, { members: [], nextCursor: null });
    if (!url.pathname.endsWith("/messages"))
      return reply(404, { detail: "Not found." });
    const after = url.searchParams.get("after");
    const report = url.searchParams.get("reportAfter") === "true";
    const limit = Number(url.searchParams.get("limit") ?? "50");
    if (after === null)
      return reply(200, { messages: STORED.slice(0, limit), nextCursor: null });
    const from = STORED.findIndex((message) => message.id === after);
    if (from === -1) {
      if (!report)
        return reply(400, {
          type: "https://open.bot/problems/invalid-request",
          title: "Invalid request",
          status: 400,
          code: "VALIDATION_ERROR",
          detail:
            "That message isn't in this conversation. Read it again without after.",
        });
      return reply(200, {
        messages: STORED.slice(0, limit),
        nextCursor: null,
        after: { messageId: after, found: false },
      });
    }
    return reply(200, {
      messages: STORED.slice(0, from).slice(0, limit),
      nextCursor: null,
      ...(report ? { after: { messageId: after, found: true } } : {}),
    });
  }) as unknown as typeof fetch;
}

const refused = (asked: Asked[]) =>
  asked.filter((one) => one.status >= 400 && one.status < 500);

test("the stand-in answers as the server does: 400 for an unknown after without reportAfter, 200 not found with it", async () => {
  const asked: Asked[] = [];
  const fetchLike = standIn(asked);
  const base =
    "http://localhost/api/v2/organizations/default/conversations/c_1/messages?limit=1";
  expect((await fetchLike(`${base}&after=gone`)).status).toBe(400);
  const reported = await fetchLike(`${base}&after=gone&reportAfter=true`);
  expect(reported.status).toBe(200);
  expect(await reported.json()).toMatchObject({
    after: { messageId: "gone", found: false },
    messages: [{ id: "m3" }],
  });
});

test("a kept message the server doesn't hold is settled as never sent, with no refused read", async () => {
  const asked: Asked[] = [];
  globalThis.fetch = standIn(asked);
  expect(await serverHasMessage({ id: "c_1" }, "bot-1", "kept-not-sent")).toBe(
    false,
  );
  expect(refused(asked)).toEqual([]);
  expect(asked).toHaveLength(1);
});

test("a kept message the server holds is settled as sent, with no refused read", async () => {
  const asked: Asked[] = [];
  globalThis.fetch = standIn(asked);
  expect(await serverHasMessage({ id: "c_1" }, "bot-1", "m2")).toBe(true);
  expect(refused(asked)).toEqual([]);
});

test("a group read again after a line it held went takes the newest page, with no refused read", async () => {
  const asked: Asked[] = [];
  globalThis.fetch = standIn(asked);
  const client = new QueryClient();
  const options = groupQueryOptions("c_1");
  // What the page held: a line since deleted, settled, as the anchor of the next read.
  client.setQueryData(groupKeys.detail("c_1"), {
    bots: [],
    people: [],
    membersReadAt: Date.now(),
    messages: [
      {
        id: "deleted-since",
        channelId: "c_1",
        ownerUserId: "p_ada",
        agentId: null,
        text: "gone",
        status: "completed",
        createdAt: at(0),
      },
    ],
    olderCursor: null,
  });
  const read = await client.fetchQuery({ ...options, staleTime: 0 });
  expect(read.messages.map((message) => message.id)).toEqual([
    "m1",
    "m2",
    "m3",
  ]);
  expect(refused(asked)).toEqual([]);
  client.clear();
});
