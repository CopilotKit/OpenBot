import { expect, test } from "bun:test";
import { sessionStore } from "@openbot/shared/browser-storage";
import { authKeys } from "@/lib/auth/queries";
import { startTry } from "@/lib/channels/start-try";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { forgetThePage } from "@/lib/page-memory";
import { queryClient } from "@/query-client";

/**
 * A FIRST MESSAGE'S TRY IS THE PERSON'S, AND ONLY THEIRS.
 *
 * A try holds the words and the body of the run it sent, context included, kept in memory and in the
 * tab so a Try again or a reload sends the same request under the same key (start-try.ts). Kept under
 * the box alone, the next person signed in on the tab read it back, and the same words to the same Bot
 * went with the first person's body. It is kept under the person and the organization, as a draft is.
 */
const OF = ["one", "default", "Plan my week", []];

function signIn(organization: string, person: string | null) {
  setCurrentOrganization(organization);
  queryClient.setQueryData(
    authKeys.currentUser(),
    person === null ? null : { id: person },
  );
}

const keptTries = () => {
  const store = sessionStore();
  return Array.from({ length: store.length }, (_, index) =>
    store.key(index),
  ).filter((name) => name?.startsWith("openbot:start-try:"));
};

test("nobody else signed in on the tab reads a person's try back, nor do they in another organization", async () => {
  signIn("northwind", "dana");
  const dana = startTry("home", OF);
  await dana.body(async () => ({ context: "Dana's calendar" }));

  // In the same page, and after a reload of the tab.
  for (const reloaded of [false, true]) {
    if (reloaded) forgetThePage();

    signIn("northwind", "priya");
    const priya = startTry("home", OF);
    expect(priya.key).not.toBe(dana.key);
    expect(priya.messageId).not.toBe(dana.messageId);
    expect(await priya.body(async () => "Priya's own")).toBe("Priya's own");
    priya.done();

    signIn("acme", "dana");
    const elsewhere = startTry("home", OF);
    expect(elsewhere.key).not.toBe(dana.key);
    elsewhere.done();

    // Dana, back where she sent it, still has hers.
    signIn("northwind", "dana");
    const again = startTry("home", OF);
    expect(again.key).toBe(dana.key);
    expect(await again.body(async () => ({ context: "built again" }))).toEqual({
      context: "Dana's calendar",
    });
  }
});

test("while nobody is known to be signed in, a try is kept nowhere", () => {
  signIn("northwind", null);
  const before = keptTries().length;
  const first = startTry("home", OF);
  const second = startTry("home", OF);
  expect(second.key).not.toBe(first.key);
  expect(keptTries().length).toBe(before);
});
