/**
 * Deleting the account on the phone (../src/account-deletion.ts) follows the web app's rules
 * (app/src/lib/account-deletion/): what the person types, how each refusal is read and said, how long it waits
 * before sending a deletion again, what each organization that stops it asks, and whether a read says the account
 * is being deleted. Each refusal is the web app's own `ClientError`, as the API sends it.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  DELETE_AGAIN_TIMES as WEB_DELETE_AGAIN_TIMES,
  deleteAgainAfterMs as webDeleteAgainAfterMs,
  deletesWhenSentAgain,
} from "../../app/src/lib/account-deletion/mutations";
import {
  beingDeletedNow,
  blockerWords as webBlockerWords,
  DELETE_PHRASE as WEB_DELETE_PHRASE,
  deleteAgainSaid as webDeleteAgainSaid,
  reauthenticationRequired,
  sameEmail,
  samePhrase,
  settledByLeaving,
} from "../../app/src/lib/account-deletion/queries";
import { ClientError } from "../../app/src/lib/client";
import type { AccountDeletionBlocker } from "../src/api/generated/model";
import {
  beingDeleted,
  blockerWayOn,
  blockerWords,
  DELETE_AGAIN_TIMES,
  DELETE_PHRASE,
  deleteAgainAfterMs,
  deleteAgainSaid,
  refusalKind,
  typedRight,
} from "../src/account-deletion";

// It loads the web app's request client and query modules: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

test("the phrase, and how many times a deletion is sent again by itself, are the web app's", () => {
  expect({ DELETE_PHRASE, DELETE_AGAIN_TIMES }).toEqual({
    DELETE_PHRASE: WEB_DELETE_PHRASE,
    DELETE_AGAIN_TIMES: WEB_DELETE_AGAIN_TIMES,
  });
});

test("what the person typed is taken exactly when the web app takes it", () => {
  const email = "grace.hopper@example.com";
  const typed: [string | undefined, string, string][] = [
    [email, email, "delete my account"],
    [email, "  Grace.Hopper@Example.com ", "  Delete My Account  "],
    [email, "grace@example.com", "delete my account"],
    [email, email, "delete my acount"],
    [email, email, ""],
    [email, "", "delete my account"],
    [undefined, "", "delete my account"],
    [undefined, email, "delete my account"],
  ];
  for (const [known, typedEmail, typedPhrase] of typed) {
    expect({
      typedEmail,
      typedPhrase,
      right: typedRight(known, typedEmail, typedPhrase),
    }).toEqual({
      typedEmail,
      typedPhrase,
      right: sameEmail(typedEmail, known) && samePhrase(typedPhrase),
    });
  }
});

/** Refusals of requestAccountDeletion as the API sends them, and a failure that isn't one. */
const REFUSALS = [
  new ClientError(
    "Sign in again to delete your account.",
    403,
    "REAUTHENTICATE",
  ),
  new ClientError("An organization stops it.", 409, "ACCOUNT_DELETION_BLOCKED"),
  new ClientError("Not finished.", 503, "ACCOUNT_DELETION_INCOMPLETE"),
  new ClientError(
    "Not finished.",
    503,
    "ACCOUNT_DELETION_INCOMPLETE",
    undefined,
    2500,
  ),
  new ClientError("Already being deleted.", 409, "ACCOUNT_DELETION_UNDER_WAY"),
  new ClientError(
    "Already being deleted.",
    409,
    "ACCOUNT_DELETION_UNDER_WAY",
    undefined,
    30_000,
  ),
  new ClientError(
    "Renew your sign-in.",
    401,
    "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  ),
  new ClientError("Unauthorized", 401),
  new ClientError("That isn't your email address.", 400, "VALIDATION_FAILED"),
  new ClientError("Something went wrong.", 500),
];

test("each refusal is read and said as the web app reads and says it", () => {
  for (const error of REFUSALS) {
    const kind = refusalKind(error);
    const said = { status: error.status, code: error.code };
    expect({
      ...said,
      signInAgain: kind === "sign-in-again",
      sentAgain: kind === "incomplete" || kind === "under-way",
      words: deleteAgainSaid(kind),
    }).toEqual({
      ...said,
      signInAgain: reauthenticationRequired(error),
      sentAgain: deletesWhenSentAgain(error),
      words: webDeleteAgainSaid(error),
    });
  }
});

test("a deletion is sent again after the web app's wait: the server's Retry-After, else full jitter, never over 10 seconds", () => {
  for (const error of REFUSALS.filter(deletesWhenSentAgain)) {
    for (const attempt of [0, 1, 2, 3, 5]) {
      for (const random of [0, 0.25, 0.5, 0.999]) {
        expect({
          retryAfterMs: error.retryAfterMs,
          attempt,
          random,
          wait: deleteAgainAfterMs(attempt, error.retryAfterMs, random),
        }).toEqual({
          retryAfterMs: error.retryAfterMs,
          attempt,
          random,
          wait: webDeleteAgainAfterMs(attempt, error, random),
        });
      }
    }
  }
});

const blocker = (reason: string): AccountDeletionBlocker => ({
  organizationId: "org_3Fq",
  organizationName: "Acme Research",
  reason,
});

test("what an organization that stops it asks reads as the web app's, and leaving settles it where the web app says it does", () => {
  for (const reason of [
    "only_owner",
    "owner_must_leave",
    "only_admin",
    "a_reason_from_a_newer_server",
  ]) {
    const one = blocker(reason);
    expect({
      reason,
      words: blockerWords(one),
      leaves: blockerWayOn(one) === "leave",
    }).toEqual({
      reason,
      words: webBlockerWords(one),
      leaves: settledByLeaving(one),
    });
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a Windows computer OpenBot made is said, and never settled by leaving, as the web app has it", () => {
  const one = blocker("windows_computer");
  expect({
    words: blockerWords(one),
    leaves: blockerWayOn(one) === "leave",
  }).toEqual({
    words: webBlockerWords(one),
    leaves: settledByLeaving(one),
  });
});

test("a read says the account is being deleted exactly when the web app's does", () => {
  for (const status of [
    "none",
    "deleting",
    "scheduled",
    "a_state_from_a_newer_server",
  ]) {
    expect({ status, deleting: beingDeleted(status) }).toEqual({
      status,
      deleting: beingDeletedNow({ status, blockers: [] }),
    });
  }
  expect(beingDeleted(undefined)).toBe(beingDeletedNow(undefined));
});
