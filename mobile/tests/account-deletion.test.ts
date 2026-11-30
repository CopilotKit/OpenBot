/**
 * Deleting the person's own account from the phone (src/account-deletion.ts): what they type, how OpenBot's
 * refusals are read, and the words for each. And the sign-in asked for again before it (src/oauth.ts).
 */

import { expect, test } from "bun:test";
import {
  blockerWayOn,
  blockerWords,
  DELETE_PHRASE,
  DELETION_WAIT_DAYS,
  deletionDay,
  deletionScheduled,
  refusalKind,
  scheduledSentence,
  typedOrganizationName,
  typedRight,
} from "../src/account-deletion";
import { authorizationUrl, readMetadata } from "../src/oauth";

const EMAIL = "dana@acme.com";

/** A refusal as the app's API client throws it (src/api/request.ts): OpenBot's sentence, with its code. */
const refused = (message: string, code: string) =>
  Object.assign(new Error(message), { code });

test("the button waits for the person's own email address and the phrase", () => {
  expect(typedRight(EMAIL, EMAIL, DELETE_PHRASE)).toBe(true);
  expect(typedRight(EMAIL, "", DELETE_PHRASE)).toBe(false);
  expect(typedRight(EMAIL, EMAIL, "")).toBe(false);
  expect(typedRight(EMAIL, "sam@acme.com", DELETE_PHRASE)).toBe(false);
  expect(typedRight(EMAIL, EMAIL, "delete account")).toBe(false);
});

test("what is typed is matched as the API matches it: without regard to case or the spaces around it", () => {
  expect(typedRight(EMAIL, "  Dana@Acme.com ", " Delete My Account  ")).toBe(
    true,
  );
});

test("a sign-in that names no email address can't confirm", () => {
  expect(typedRight(undefined, "", DELETE_PHRASE)).toBe(false);
  expect(typedRight("", "", DELETE_PHRASE)).toBe(false);
});

test("the wait is the API's 14 days", () => {
  expect(DELETION_WAIT_DAYS).toBe(14);
  expect(DELETE_PHRASE).toBe("delete my account");
});

test("a deletion is scheduled for any state but none, a state from a later OpenBot included", () => {
  expect(deletionScheduled("none")).toBe(false);
  expect(deletionScheduled(undefined)).toBe(false);
  expect(deletionScheduled("scheduled")).toBe(true);
  expect(deletionScheduled("deleting")).toBe(true);
});

test("a refusal is read by the API's code", () => {
  expect(refusalKind(refused("Sign in again.", "REAUTHENTICATE"))).toBe(
    "sign-in-again",
  );
  expect(
    refusalKind(refused("An organization.", "ACCOUNT_DELETION_BLOCKED")),
  ).toBe("blocked");
  expect(
    refusalKind(refused("Not your email.", "ACCOUNT_DELETION_NOT_CONFIRMED")),
  ).toBe("other");
  expect(refusalKind(new Error("offline"))).toBe("other");
  expect(refusalKind(null)).toBe("other");
});

test("an organization that stops the deletion says what to do, and an unknown reason says to leave", () => {
  const blocker = (reason: string) => ({
    organizationId: "o1",
    organizationName: "Acme",
    reason,
  });
  expect(blockerWords(blocker("only_owner"))).toBe(
    "You're its only owner: make someone else an owner, or delete the organization.",
  );
  expect(blockerWords(blocker("only_admin"))).toBe(
    "You're its only admin: make someone else an admin.",
  );
  expect(blockerWords(blocker("owner_must_leave"))).toBe(
    "Leave this organization first.",
  );
  expect(blockerWords(blocker("a_reason_from_later"))).toBe(
    "Leave this organization first.",
  );
});

test("the day the account goes reads as a date, with the year only when it is another one", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  expect(deletionDay("2026-12-14T12:00:00Z", now)).toMatch(/14/);
  expect(deletionDay("2026-12-14T12:00:00Z", now)).not.toMatch(/2026/);
  expect(deletionDay("2027-01-03T12:00:00Z", now)).toMatch(/2027/);
  expect(deletionDay(undefined, now)).toBeUndefined();
  expect(deletionDay("not a date", now)).toBeUndefined();
});

test("the person is told when the account goes, or that it is going now", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  expect(scheduledSentence("2026-12-14T12:00:00Z", false, now)).toMatch(
    /^Your account will be deleted on .*14.*\. Sign in before then to cancel\.$/,
  );
  expect(scheduledSentence(undefined, false, now)).toBe(
    "Your account will be deleted. Sign in before then to cancel.",
  );
  expect(scheduledSentence("2026-11-30T12:00:00Z", true, now)).toBe(
    "Your account is being deleted.",
  );
});

test("signing in again asks OpenBot for a new sign-in, and an ordinary sign-in doesn't", () => {
  const metadata = readMetadata(
    {
      issuer: "https://my.open.bot/api/auth",
      authorization_endpoint: "https://my.open.bot/api/auth/oauth2/authorize",
      token_endpoint: "https://api.open.bot/api/auth/oauth2/token",
      scopes_supported: ["people:read", "people:write", "offline_access"],
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"],
    },
    false,
  );
  const ordinary = new URL(
    authorizationUrl(metadata, { state: "s", challenge: "c" }),
  );
  expect(ordinary.searchParams.has("prompt")).toBe(false);
  const fresh = new URL(
    authorizationUrl(metadata, { state: "s", challenge: "c", fresh: true }),
  );
  expect(fresh.searchParams.get("prompt")).toBe("login");
  // Everything else is the same request.
  fresh.searchParams.delete("prompt");
  expect(fresh.href).toBe(ordinary.href);
});

test("each organization that stops the deletion has a way on from the phone, where there is one", () => {
  const blocker = (reason: string) => ({
    organizationId: "o1",
    organizationName: "Acme",
    reason,
  });
  // The only owner deletes it here, or hands it over in a browser.
  expect(blockerWayOn(blocker("only_owner"))).toBe("delete");
  // An owner beside others leaves, and so does a reason from a later OpenBot.
  expect(blockerWayOn(blocker("owner_must_leave"))).toBe("leave");
  expect(blockerWayOn(blocker("a_reason_from_later"))).toBe("leave");
  // Making someone else an admin has no screen on the phone.
  expect(blockerWayOn(blocker("only_admin"))).toBe("none");
});

test("deleting an organization waits for its name, typed as it is written", () => {
  expect(typedOrganizationName("HillClimbing", "HillClimbing")).toBe(true);
  expect(typedOrganizationName("HillClimbing", "  HillClimbing ")).toBe(true);
  expect(typedOrganizationName("HillClimbing", "hillclimbing")).toBe(false);
  expect(typedOrganizationName("HillClimbing", "")).toBe(false);
  expect(typedOrganizationName("", "")).toBe(false);
});
