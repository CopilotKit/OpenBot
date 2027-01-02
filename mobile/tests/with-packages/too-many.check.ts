/**
 * Refused as too many (429), the phone waits before it sends anything more (src/api/hold.ts), and finishing setting up
 * says what the server said and asks again on its own (src/setup.ts).
 *
 * On 4 December 2026 a new phone's first start ran build 7's push loop: some 35,000 registrations a minute. OpenBot
 * Cloud's edge (Cloudflare) refuses every request from an address past 1,200 a minute, for a minute, with its own
 * problem (`title` only, no `detail`). Every refused request counted again, so the phone stayed shut out, and the terms
 * screen said only "Couldn't load the terms", and Try again was refused again each time.
 *
 * The generated client and the mutator run for real against a stand-in that answers as Cloudflare's rule does: the
 * same status, body and content type. Sign-in and Expo's modules are the platform, stood in for.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

/** Cloudflare's rate-limit rule's answer for api.open.bot, as configured: its body, word for word. */
const EDGE_REFUSAL = JSON.stringify({
  status: 429,
  title: "Too many requests. Try again in a minute.",
  type: "about:blank",
});

/** Whether the stand-in refuses everything as too many, and the Retry-After it sends (Cloudflare's rule sends none). */
let refusing = false;
let retryAfter: string | undefined;
/** Every request that reached the stand-in. */
let reached = 0;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    reached++;
    if (refusing)
      return new Response(EDGE_REFUSAL, {
        status: 429,
        headers: {
          "content-type": "application/json",
          ...(retryAfter ? { "retry-after": retryAfter } : {}),
        },
      });
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_1",
            slug: "org_1",
            name: "Home",
            role: "owner",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (url.pathname === "/api/v2/organizations/org_1/people/me/terms")
      return Response.json({
        current: {
          version: "2026-11-21",
          termsOfServiceUrl: "https://open.bot/terms",
          acceptableUseUrl: "https://open.bot/acceptable-use",
        },
        accepted: null,
        acceptanceNeeded: true,
      });
    return Response.json(
      { detail: "Not found.", code: "NOT_FOUND" },
      { status: 404 },
    );
  },
});
afterAll(() => {
  server.stop(true);
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { setSignedInPerson, ME, ORGANIZATION_ID } = await import(
  "../../src/api"
);
const { getServiceTerms } = await import(
  "../../src/api/generated/people/people"
);
const { readSetupFacts } = await import("../../src/setup-api");
const { stopTask } = await import("../../src/api/generated/tasks/tasks");
const { takeOverConversation, handBackConversation } = await import(
  "../../src/api/generated/conversations/conversations"
);
const { decideApproval } = await import(
  "../../src/api/generated/approvals/approvals"
);
const { answerRequest } = await import(
  "../../src/api/generated/requests/requests"
);
const { askAgainAfter, nextSetupStep } = await import("../../src/setup");

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  // Every test starts with the phone free to send: whatever the last one was refused for is over.
  refusing = false;
  retryAfter = undefined;
  setSignedInPerson("ada");
  for (;;) {
    try {
      await getServiceTerms(ORGANIZATION_ID, ME);
      break;
    } catch {
      await pause(100);
    }
  }
  reached = 0;
});

test("refused as too many, a loop on the phone sends nothing more until the wait is over", async () => {
  refusing = true;
  let refusedHere = 0;
  // Build 7's loop: one request after another, as fast as each is answered.
  for (let each = 0; each < 500; each++) {
    try {
      await getServiceTerms(ORGANIZATION_ID, ME);
    } catch (error) {
      expect((error as { status?: number }).status).toBe(429);
      refusedHere++;
    }
  }
  // One reached the edge; the other 499 were refused on the phone, with the edge's own sentence.
  expect(reached).toBe(1);
  expect(refusedHere).toBe(500);

  // With no Retry-After, the first wait is a second at the most: then the phone may ask again.
  await pause(1_100);
  await getServiceTerms(ORGANIZATION_ID, ME).catch(() => {});
  expect(reached).toBe(2);
});

test("the server's Retry-After is waited out to the end", async () => {
  refusing = true;
  retryAfter = "2";
  await getServiceTerms(ORGANIZATION_ID, ME).catch(() => {});
  expect(reached).toBe(1);
  refusing = false;
  await pause(1_200);
  // Still inside the two seconds the server asked for: not sent, though the server would answer now.
  await expect(getServiceTerms(ORGANIZATION_ID, ME)).rejects.toMatchObject({
    status: 429,
  });
  expect(reached).toBe(1);
  await pause(1_000);
  expect((await getServiceTerms(ORGANIZATION_ID, ME)).acceptanceNeeded).toBe(
    true,
  );
  expect(reached).toBe(2);
});

/*
 * WHAT THE PERSON PRESSES IS NEVER HELD BY THE PHONE (shared/person-controls.ts). A Stop, a Take over,
 * a Hand back, an Allow and an answer go to the server while the phone waits out a refusal: the person
 * pressed once, and waiting would let a Bot go on doing what they asked it to stop. Reads stay held.
 */
test("refused as too many, the person's controls still reach the server, and reads wait", async () => {
  refusing = true;
  retryAfter = "3";
  await getServiceTerms(ORGANIZATION_ID, ME).catch(() => {});
  expect(reached).toBe(1);
  refusing = false;

  const body = {} as never;
  const presses = [
    () => stopTask(ORGANIZATION_ID, "task_working"),
    () => takeOverConversation(ORGANIZATION_ID, "conversation_open", body),
    () => handBackConversation(ORGANIZATION_ID, "conversation_open", body),
    () => decideApproval(ORGANIZATION_ID, ME, "approval_waiting", body),
    () => answerRequest(ORGANIZATION_ID, ME, "request_waiting", body),
  ];
  for (const press of presses) await press().catch(() => {});
  // Each reached the server, inside the 3 seconds the server asked the phone to wait.
  expect(reached).toBe(1 + presses.length);

  // A read still waits: refused on the phone, never sent.
  await expect(getServiceTerms(ORGANIZATION_ID, ME)).rejects.toMatchObject({
    status: 429,
  });
  expect(reached).toBe(1 + presses.length);
}, 20_000);

test("terms refused as too many say what the server said, and are asked for again by themselves", async () => {
  refusing = true;
  const facts = await readSetupFacts();
  // Still the terms step: nobody gets in without agreeing because a question was refused.
  expect(nextSetupStep(facts)).toBe("terms");
  expect(facts.terms).toMatchObject({
    kind: "failed",
    status: 429,
    // Build 7 read this refusal as "Request failed (429)." and the screen said only "Couldn't load the terms."
    message: "Too many requests. Try again in a minute.",
  });
  const after = askAgainAfter(facts);
  expect(after).not.toBeNull();
  expect(after as number).toBeGreaterThanOrEqual(1_000);
  expect(after as number).toBeLessThanOrEqual(60_000);

  // Asked again once the wait is over, the terms come up.
  refusing = false;
  await pause(after as number);
  const again = await readSetupFacts();
  expect(again.terms.kind).toBe("answered");
  expect(askAgainAfter(again)).toBeNull();
}, 20_000);
