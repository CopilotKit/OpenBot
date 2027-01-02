/**
 * Reading a waiting sign-in to an AI provider on the phone (../src/ai-sign-in.ts `readMayPass`) goes on after a
 * failed read exactly where the web app's chooser does (app/src/lib/api/may-pass.ts `mayPass`, which
 * app/src/components/settings/ai-connection-chooser.tsx reads it with): no answer at all, a timeout, too many
 * requests, or a server error, and never a refusal. Each failure is the web app's own, as a read of a sign-in meets it.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { mayPass } from "../../app/src/lib/api/may-pass";
import { ClientError } from "../../app/src/lib/client";
import { readMayPass } from "../src/ai-sign-in";

// It loads the web app's request client: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/** What reading a sign-in meets: a dropped connection, and the answers the API and the proxies before it give. */
const FAILURES: unknown[] = [
  new TypeError("Network request failed"),
  new TypeError("Failed to fetch"),
  new ClientError("Request Timeout", 408),
  new ClientError("Too many requests.", 429, "RATE_LIMITED", undefined, 2000),
  new ClientError("Something went wrong.", 500),
  new ClientError("Bad Gateway", 502),
  new ClientError("Service Unavailable", 503),
  new ClientError("Gateway Timeout", 504),
  new ClientError("Web server is returning an unknown error", 520),
  new ClientError("A timeout occurred", 524),
  new ClientError("That sign-in isn't yours.", 404, "AI_SIGN_IN_NOT_FOUND"),
  new ClientError("Not Found", 404),
  new ClientError("Signed out.", 401, "UNAUTHORIZED"),
  new ClientError(
    "Renew your sign-in.",
    401,
    "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  ),
  new ClientError("Only an admin can do that.", 403, "PERMISSION_DENIED"),
  new ClientError("The sign-in ended.", 410, "AI_SIGN_IN_EXPIRED"),
  new ClientError("That code isn't right.", 400, "VALIDATION_FAILED"),
];

test("a failed read of a waiting sign-in is read again exactly where the web app's is", () => {
  for (const failure of FAILURES) {
    const said =
      failure instanceof ClientError
        ? { status: failure.status, code: failure.code }
        : { dropped: String(failure) };
    expect({ ...said, again: readMayPass(failure) }).toEqual({
      ...said,
      again: mayPass(failure),
    });
  }
});
