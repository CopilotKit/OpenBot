import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ClientError } from "@/lib/client";
import { askAgainWhileNotNow } from "@/lib/failure-wait";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A REQUEST THAT WAITS AND ASKS AGAIN BY ITSELF WAITS ON THE APP'S ONE RULE.
 *
 * Every read through TanStack Query waits out a 429 ("try again shortly") and asks again
 * (query-client.ts). A request made outside it, by code with a timer of its own (a poll, a call's
 * reconnect, a long task read until it finishes), has to do the same by hand, and each one that did
 * it its own way got it wrong: FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027), a voice call ended
 * on one 429, a move of Bots and a file export stopped on one, a computer handoff gave up after five
 * quick ones, and polls went on asking every second whatever the `Retry-After` said.
 *
 * So a file that makes a request and keeps a timer of its own asks the one rule how long to wait
 * (lib/failure-wait.ts: `askAgainWhileNotNow`, `waitAfterFailure`; doubled, jittered, never sooner
 * than `Retry-After`, a 429 never final). The files below keep a timer for something else, or wait
 * by a rule of the server's own; each says which. The list only shrinks: a listed file that now
 * asks the rule, or no longer matches, fails here until it is taken off.
 */

const SRC = join(import.meta.dir, "..", "src");

/** The rule itself, and the places that are the rule for reads. */
const THE_RULE = new Set([
  "lib/failure-wait.ts",
  "query-client.ts",
  "lib/load-failure.tsx",
  "lib/client.ts",
]);

/** Files that make a request and keep a timer for something other than asking again. */
const OWN_TIMER: Record<string, string> = {
  "components/channels/conversation-view.tsx":
    "a queued message waits for a Bot that is still working (stillWorkingWaitMs), not for a refusal",
  "components/channels/use-typing.ts":
    "a typing heartbeat: one missed is replaced by the next, and none is asked again",
  "lib/organizations/queries.ts":
    "a zero wait that lets a switch settle; its reads are TanStack Query's",
  "lib/computers/call.ts":
    "waits between steps of a computer command the Bot asked for, not after a refusal",
  "lib/held-ends.ts":
    "waits the Retry-After a hold gave (askAgainAfterMs), the rule's own source",
  "lib/artifacts/events.ts":
    "a live socket's reconnect, doubled with full jitter, with no HTTP answer to read a Retry-After from",
  "lib/copilot/thread-messages.ts":
    "waits the Retry-After it was given before reading a thread again",
  "lib/copilot/carried-turn.ts":
    "looks for a held turn on its own doubling, jittered wait",
  "lib/copilot/approval-tools.tsx":
    "a time limit on a capability read that falls back to the safe answer",
  "lib/copilot/quiet-run.ts":
    "time limits on an answer; a 429 is taken as no answer and asked again",
  "lib/auth/person-change.ts":
    "asks who is signed in a few times, jittered, after a sign-in renewal",
  "lib/plugins/tool-names.ts": "a time limit on a read that can wait",
  "lib/imports/upload.ts":
    "waits the Retry-After a refused part gave before sending it again",
  "lib/notices.ts": "batches marking notices read; not a wait after a refusal",
  "lib/web-push/mutations.ts":
    "a time limit on unsubscribing while signing out",
  "lib/downloads.ts": "lets the browser start a download before the link goes",
  "lib/deployment/queries.ts":
    "asks whether OpenBot answers on TanStack Query's own timer",
  "lib/api/request.ts":
    "waits the Retry-After of a write still being made (409 IDEMPOTENCY_IN_PROGRESS)",
  "lib/approvals.ts": "a time limit on an approval's answer",
  "lib/licence/billing.ts": "a time limit on a read the page gate asks again",
  "lib/channels/use-channel-events.ts":
    "a live socket's reconnect, doubled, with no HTTP answer to read a Retry-After from",
  "lib/channels/mark-read.ts":
    "waits for a message to be seen before marking it read",
  "lib/channels/unsent-record.ts":
    "a stall watch: records a send whose run hasn't started after a while, and asks nothing again",
};

/** A request made here: an operation of the generated client, the client itself, or a poll's read. */
const REQUEST =
  /from "@\/lib\/api\/generated\/(?!model)[^"]+"|\b(?:client|clientRequest|tryClient|readControl|readSignIn|readScreenshot)\s*(?:<[^>]*>)?\(/;
/** A timer of the file's own. */
const TIMER = /\bset(?:Timeout|Interval)\s*\(/;
/** The one rule, asked. */
const ASKS_THE_RULE = /from "@\/lib\/failure-wait"/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return path === join(SRC, "lib", "api", "generated") ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

/** Each file that makes a request and keeps a timer, and whether it asks the one rule. */
function waitingFiles(): Map<string, boolean> {
  const found = new Map<string, boolean>();
  for (const file of sources(SRC)) {
    const name = relative(SRC, file);
    if (THE_RULE.has(name)) continue;
    const text = readFileSync(file, "utf8");
    if (REQUEST.test(text) && TIMER.test(text))
      found.set(name, ASKS_THE_RULE.test(text));
  }
  return found;
}

describe("a request that waits and asks again by itself", () => {
  test("asks the app's one rule how long to wait, or says why its timer is for something else", () => {
    const stray = [...waitingFiles()]
      .filter(([name, asks]) => !asks && !(name in OWN_TIMER))
      .map(([name]) => name);
    expect(stray).toEqual([]);
  });

  test("the list of timers kept for something else only shrinks", () => {
    const found = waitingFiles();
    const stale = Object.keys(OWN_TIMER).filter(
      (name) => found.get(name) !== false,
    );
    expect(stale).toEqual([]);
  });

  test("the rule never takes a 429 as final, and says OpenBot's own refusal at once", async () => {
    const busy = new ClientError(
      "You're sending more requests than OpenBot can take at once. Try again in a second.",
      429,
      "RATE_LIMITED",
      undefined,
      1_000,
    );
    let asked = 0;
    const answer = await askAgainWhileNotNow(async () => {
      asked += 1;
      if (asked === 1) throw busy;
      return "answered";
    });
    expect(answer).toBe("answered");
    expect(asked).toBe(2);

    const own = new ClientError("You can't open this Bot.", 403, "FORBIDDEN", {
      detail: "You can't open this Bot.",
      code: "FORBIDDEN",
    });
    let refusedAsked = 0;
    const refused = await askAgainWhileNotNow(async () => {
      refusedAsked += 1;
      throw own;
    }).catch((error: unknown) => error);
    expect(refused).toBe(own);
    expect(refusedAsked).toBe(1);
  });

  test("the scan finds the shapes it is meant to", () => {
    const poll = `import { getImport } from "@/lib/api/generated/moving/moving";
      setTimeout(read, 1000);`;
    expect(REQUEST.test(poll) && TIMER.test(poll)).toBe(true);
    expect(ASKS_THE_RULE.test(poll)).toBe(false);
    const handRolled = `const state = await readControl(botId).catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, 1000));`;
    expect(REQUEST.test(handRolled) && TIMER.test(handRolled)).toBe(true);
    expect(
      ASKS_THE_RULE.test(
        `import { askAgainWhileNotNow } from "@/lib/failure-wait";`,
      ),
    ).toBe(true);
  });
});
