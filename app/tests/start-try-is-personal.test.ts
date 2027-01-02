import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver } from "@tanstack/react-query";
import { signOutMutationOptions } from "@/lib/auth/mutations";
// Loaded with the app (routes/_authed.tsx): another person answered as signed in forgets the page.
import "@/lib/auth/person-change";
import { authKeys } from "@/lib/auth/queries";
import {
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { startTry } from "@/lib/channels/start-try";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A FIRST MESSAGE'S TRY IS THE PERSON'S, AND ONLY THEIRS.
 *
 * A try holds the words and the body of the run it sent, context included, kept so a Try again sends
 * the same request under the same key (start-try.ts). Kept under the box alone, the next person signed
 * in on the tab read it back, and the same words to the same Bot went with the first person's body.
 * It is kept under the person and the organization, as a draft is, and goes when they sign out. So
 * does a start that failed, waiting for Home to put its words back (pending-start.ts).
 */
const OF = ["one", "default", "Plan my week", []];

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function signIn(organization: string, person: string | null) {
  setCurrentOrganization(organization);
  queryClient.setQueryData(
    authKeys.currentUser(),
    person === null ? null : { id: person },
  );
}

test("nobody else signed in on the tab reads a person's try back, nor do they in another organization", async () => {
  signIn("northwind", "dana");
  const dana = startTry("home", OF);
  await dana.body(async () => ({ context: "Dana's calendar" }));
  // Her send came back with no answer: only then may Send pressed again be its try again.
  dana.failed(new TypeError("Failed to fetch"));
  dana.settled();

  signIn("acme", "dana");
  const elsewhere = startTry("home", OF);
  expect(elsewhere.key).not.toBe(dana.key);
  elsewhere.done();

  // Dana, back where she sent it, still has hers: the same key, with the body it first went with.
  signIn("northwind", "dana");
  const again = startTry("home", OF);
  expect(again.key).toBe(dana.key);
  expect(await again.body(async () => ({ context: "built again" }))).toEqual({
    context: "Dana's calendar",
  });

  signIn("northwind", "priya");
  const priya = startTry("home", OF);
  expect(priya.key).not.toBe(dana.key);
  expect(priya.messageId).not.toBe(dana.messageId);
  expect(await priya.body(async () => "Priya's own")).toBe("Priya's own");
  priya.done();

  // Another person signed in forgot the page, as a sign-out does: back as Dana, it starts afresh.
  signIn("northwind", "dana");
  expect(startTry("home", OF).key).not.toBe(dana.key);
});

test("while nobody is known to be signed in, a try is kept nowhere", () => {
  signIn("northwind", null);
  const first = startTry("home", OF);
  const second = startTry("home", OF);
  expect(second.key).not.toBe(first.key);
});

test("a start that failed comes back only to its own person's Home", () => {
  signIn("northwind", "dana");
  stashFailedStart({
    text: "Plan my week",
    error: { message: "Couldn't start the conversation. Try again." } as never,
    caught: new TypeError("Failed to fetch"),
  });

  signIn("acme", "dana");
  expect(takeFailedStart()).toBeNull();
  signIn("northwind", "dana");
  expect(takeFailedStart()?.text).toBe("Plan my week");

  stashFailedStart({
    text: "Plan my week",
    error: { message: "Couldn't start the conversation. Try again." } as never,
    caught: new TypeError("Failed to fetch"),
  });
  signIn("northwind", "priya");
  expect(takeFailedStart()).toBeNull();
});

test("signing out forgets the person's try and the start that failed, with everything else the page keeps", async () => {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/auth/sign-out")
        ? Response.json({ success: true })
        : new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
  signIn("northwind", "dana");
  const before = startTry("home", OF);
  stashFailedStart({
    text: "Plan my week",
    error: { message: "Couldn't start the conversation. Try again." } as never,
    caught: new TypeError("Failed to fetch"),
  });

  // Signed out as every way out of OpenBot signs out, with the app's one query client.
  await new MutationObserver(
    queryClient,
    signOutMutationOptions(queryClient),
  ).mutate(undefined);

  signIn("northwind", "dana");
  expect(startTry("home", OF).key).not.toBe(before.key);
  expect(takeFailedStart()).toBeNull();
});
