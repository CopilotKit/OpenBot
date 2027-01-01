import { afterEach, expect, test } from "bun:test";
import { serverHasMessage } from "../src/lib/channels/message-held";

/**
 * WHAT THE SERVER'S ANSWERS SAY ABOUT A KEPT MESSAGE, AND WHAT THEY DON'T. A message a page kept
 * that is not in the newest page of its conversation is asked of the server alone
 * (`serverHasMessage`): the plain read, a read after a made-up id, then a read after the message's
 * own id. Only a proven answer settles it: the server has it (the words go quietly), it never had it
 * (said as not sent), or it has shown it doesn't read `after` at all (a server from before it, let go
 * quietly). Anything else is "couldn't ask now" (null), and the copy stays for the next page: a
 * sign-in that expired a moment ago (401), access refused (403), an address not found (404), a
 * request timed out or too many (408, 429), a server that broke (5xx), a page answering in the
 * server's place, or no answer at all. A 401 counted as final dropped the kept message with nothing
 * said.
 */

type Answer = number | "no answer" | "a page";
type Row = {
  what: string;
  plain: Answer;
  madeUp?: Answer;
  own?: Answer;
  says: boolean | "unproven" | null;
};

const MESSAGE = "message-kept-1";

const rows: Row[] = [
  { what: "has it", plain: 200, madeUp: 400, own: 200, says: true },
  { what: "never had it", plain: 200, madeUp: 400, own: 400, says: false },
  { what: "reads no after", plain: 200, madeUp: 200, says: "unproven" },
  ...[401, 403, 404, 408, 429, 500, 502, 503, "no answer", "a page", 400].map(
    (answer): Row => ({
      what: `the plain read answered ${answer}`,
      plain: answer as Answer,
      says: null,
    }),
  ),
  ...[401, 403, 404, 408, 429, 500, 503, "no answer", "a page"].map(
    (answer): Row => ({
      what: `the made-up id answered ${answer}`,
      plain: 200,
      madeUp: answer as Answer,
      says: null,
    }),
  ),
  ...[401, 403, 404, 408, 409, 429, 500, 503, "no answer", "a page"].map(
    (answer): Row => ({
      what: `its own id answered ${answer}`,
      plain: 200,
      madeUp: 400,
      own: answer as Answer,
      says: null,
    }),
  ),
];

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function respond(answer: Answer | undefined): Response {
  if (answer === undefined) throw new Error("asked once too often");
  if (answer === "no answer") throw new TypeError("Failed to fetch");
  if (answer === "a page")
    return new Response("<!doctype html><title>OpenBot</title>", {
      headers: { "content-type": "text/html" },
    });
  return answer === 200
    ? Response.json({ messages: [], nextCursor: null })
    : Response.json({ error: "Refused." }, { status: answer });
}

for (const row of rows)
  test(`a kept message whose server's ${row.what} is ${String(row.says)}`, async () => {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const after = url.searchParams.get("after");
      return respond(
        after === null ? row.plain : after === MESSAGE ? row.own : row.madeUp,
      );
    }) as unknown as typeof fetch;
    expect(
      await serverHasMessage({ id: "conversation-1" }, "bot-1", MESSAGE),
    ).toBe(row.says);
  });

test("a shared conversation, whose lines have ids of their own, is never asked", async () => {
  globalThis.fetch = (async () => {
    throw new Error("asked");
  }) as unknown as typeof fetch;
  expect(
    await serverHasMessage(
      { id: "conversation-1", shared: true },
      "bot-1",
      MESSAGE,
    ),
  ).toBe("unproven");
});
