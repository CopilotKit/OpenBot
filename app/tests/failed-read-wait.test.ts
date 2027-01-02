/**
 * A read of a Bot's computer that fails (who has the wheel, the screen) stops asking only on a
 * refusal OpenBot itself gave. A page from something in between (a company proxy's sign-in page, a
 * gateway's refusal) says nothing about the read: it is asked again later, on the same rule as any
 * missed read.
 *
 * FOUND IN REVIEW (1 Jan 2027): every 4xx but 408 and 429 stopped the read for good, so a proxy's
 * 401 sign-in page left the wheel and the screen frozen until the page was opened again.
 *
 * Through the real reads and the real transport, to a stand-in at the API's address answering as
 * each of those would, then the one rule both reads wait by (`waitAfterFailure`).
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readControlOrGone } from "@/lib/computers/control";
import { readScreenshot } from "@/lib/computers/screen";
import { waitAfterFailure } from "@/lib/failure-wait";

const originalFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(() => {
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

type Answer = { name: string; reply: () => Response; stops: boolean };

const html = (status: number) => () =>
  new NativeResponse("<html><body>Sign in to continue</body></html>", {
    status,
    headers: { "content-type": "text/html" },
  });

const answers: Answer[] = [
  {
    name: "a company proxy's 401 sign-in page",
    reply: html(401),
    stops: false,
  },
  {
    name: "an identity-aware proxy's empty 401 (oauth2-proxy on an API route)",
    reply: () => new NativeResponse(null, { status: 401 }),
    stops: false,
  },
  {
    // AWS API Gateway's default UNAUTHORIZED gateway response, as it sends it.
    name: "an API gateway's JSON 401 (AWS API Gateway)",
    reply: () =>
      NativeResponse.json({ message: "Unauthorized" }, { status: 401 }),
    stops: false,
  },
  {
    // Kong's key-auth plugin on a request without its key, as it sends it.
    name: "an API gateway's JSON 401 (Kong)",
    reply: () =>
      NativeResponse.json(
        { message: "No API key found in request" },
        { status: 401, headers: { "WWW-Authenticate": 'Key realm="kong"' } },
      ),
    stops: false,
  },
  { name: "a proxy's 403 page", reply: html(403), stops: false },
  {
    name: "a gateway's 403 with a bare message",
    reply: () => NativeResponse.json({ message: "Forbidden" }, { status: 403 }),
    stops: false,
  },
  {
    name: "a gateway's 502",
    reply: html(502),
    stops: false,
  },
  {
    name: "OpenBot's own 403",
    reply: () =>
      new NativeResponse(
        JSON.stringify({
          type: "about:blank",
          title: "Forbidden",
          status: 403,
          code: "FORBIDDEN",
          detail: "You can't use this Bot's computer.",
        }),
        {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    stops: true,
  },
  {
    name: "OpenBot's own 400 in today's words",
    reply: () =>
      NativeResponse.json(
        { error: "That computer can't be read." },
        { status: 400 },
      ),
    stops: true,
  },
];

function serve(answer: Answer) {
  globalThis.fetch = Object.assign(() => Promise.resolve(answer.reply()), {
    preconnect: () => undefined,
  });
}

/** Why the wheel's read failed, as its poll is told (`use-control.ts`). */
async function wheelFailure(): Promise<unknown> {
  let failure: unknown;
  await readControlOrGone("bot_1", undefined, (error) => {
    failure = error;
  }).catch(() => null);
  return failure;
}

/** Why the screen's read failed, as its poll keeps it (`computer-view.tsx`). */
async function screenFailure(): Promise<unknown> {
  const read = await readScreenshot("bot_1");
  return "thrown" in read ? read.thrown : undefined;
}

for (const answer of answers)
  for (const [read, failure] of [
    ["wheel", wheelFailure],
    ["screen", screenFailure],
  ] as const)
    test(`the ${read}'s read after ${answer.name} ${answer.stops ? "stops" : "is asked again later"}`, async () => {
      serve(answer);
      const error = await failure();
      expect(error).toBeDefined();
      const wait = waitAfterFailure(error, 1, 1_000, 0.5);
      if (answer.stops) expect(wait).toBeNull();
      else expect(wait).toBeGreaterThan(0);
    });
