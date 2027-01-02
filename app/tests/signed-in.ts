import { beforeEach } from "bun:test";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";

/**
 * SOMEBODY SIGNED IN, FOR A TEST OF A SCREEN THAT SENDS OR QUEUES.
 *
 * What the page keeps of a person's own (their queue, a send waiting for its box, a first message, a
 * start's placeholder) is kept as theirs, and not at all while nobody is known
 * (src/lib/personal-memory.ts). In the app every such screen is behind the signed-in gate, so the
 * person is always known there; a test that draws one without the gate says who is signed in here.
 * Set on the app's query client, where `signedInPersonId` reads it, before each test (the preload
 * clears it first).
 *
 * A test that answers who is signed in again (an organization switch, a renewal) answers this same
 * person: pass them here. An answer naming anyone else is another person arriving, and the page forgets
 * everything the last one had (lib/auth/person-change.ts), the test's own seeded answers included.
 */
export const SIGNED_IN: AuthenticatedUser = {
  id: "person-signed-in",
  email: "person-signed-in@example.com",
  name: "Sam Lee",
  role: "member",
  onboarding: null,
};

/** Sign `person` in before each test of this file. */
export function signedInForEachTest(
  person: AuthenticatedUser = SIGNED_IN,
): void {
  beforeEach(() => {
    if (queryClient.getQueryData(authKeys.currentUser()) === undefined)
      queryClient.setQueryData(authKeys.currentUser(), person);
  });
}
