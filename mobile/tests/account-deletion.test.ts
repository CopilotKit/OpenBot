/**
 * Deleting the person's own account from the phone (src/account-deletion.ts): what they type, how OpenBot's
 * refusals are read, and the words for each. And the sign-in asked for again before it (src/oauth.ts).
 */

import { expect, test } from "bun:test";
import {
  beingDeleted,
  blockerWayOn,
  blockerWords,
  DELETE_PHRASE,
  deleteAgainSaid,
  refusalKind,
  typedOrganizationName,
  typedRight,
} from "../src/account-deletion";
import { authorizationUrl, readMetadata } from "../src/oauth";

const EMAIL = "dana@acme.com";

/** A refusal as the app's API client throws it (src/api/request.ts): OpenBot's sentence, the status and the code. */
const refused = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, code });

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

test("the account is being deleted in any state but none, scheduled from an older OpenBot and a state from a later one included", () => {
  expect(beingDeleted("none")).toBe(false);
  expect(beingDeleted(undefined)).toBe(false);
  expect(beingDeleted("deleting")).toBe(true);
  // An OpenBot older than 1.2.4 can still answer scheduled.
  expect(beingDeleted("scheduled")).toBe(true);
  // A later OpenBot can add a state, and the API says to read it as deleting.
  expect(beingDeleted("a_state_from_later")).toBe(true);
});

test("a refusal is read by the API's code", () => {
  expect(refusalKind(refused("Sign in again.", 403, "REAUTHENTICATE"))).toBe(
    "sign-in-again",
  );
  expect(
    refusalKind(refused("An organization.", 409, "ACCOUNT_DELETION_BLOCKED")),
  ).toBe("blocked");
  expect(
    refusalKind(
      refused(
        "Your account is partly deleted. Try again to finish deleting it.",
        503,
        "ACCOUNT_DELETION_INCOMPLETE",
      ),
    ),
  ).toBe("incomplete");
  expect(
    refusalKind(
      refused(
        "Your account is already being deleted. Try again in a moment.",
        409,
        "ACCOUNT_DELETION_UNDER_WAY",
      ),
    ),
  ).toBe("under-way");
  expect(
    refusalKind(
      refused("Not your email.", 422, "ACCOUNT_DELETION_NOT_CONFIRMED"),
    ),
  ).toBe("other");
  expect(refusalKind(new Error("offline"))).toBe("other");
  expect(refusalKind(null)).toBe("other");
});

test("a 401 reads as the account gone, as after an answer lost on the way back", () => {
  expect(
    refusalKind(
      refused("Authentication required.", 401, "AUTH_UNAUTHENTICATED"),
    ),
  ).toBe("gone");
  expect(refusalKind(refused("Request failed (401).", 401))).toBe("gone");
});

test("a hosted OpenBot's sign-in that needs renewing is not the account gone: the sign-in still works", () => {
  expect(
    refusalKind(
      refused("Sign in again.", 401, "HOSTED_SIGN_IN_RENEWAL_REQUIRED"),
    ),
  ).toBe("other");
});

test("only a deletion that stopped partway, or one under way in another request, gets the app's own words", () => {
  expect(deleteAgainSaid("incomplete")).toBe(
    "Your account isn't fully deleted yet. Press Delete account again to finish.",
  );
  expect(deleteAgainSaid("under-way")).toBe(
    "Your account is already being deleted. Try again in a moment.",
  );
  const saidInTheServersWords = [
    "sign-in-again",
    "blocked",
    "gone",
    "other",
  ] as const;
  for (const kind of saidInTheServersWords)
    expect(deleteAgainSaid(kind)).toBeUndefined();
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
