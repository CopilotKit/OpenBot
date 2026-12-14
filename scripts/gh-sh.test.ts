/**
 * scripts/gh.sh, the one place CI's `gh` calls go through, run as CI runs it against a stand-in `gh`
 * that answers as the GitHub CLI does when GitHub refuses: `gh: API rate limit exceeded for
 * installation ID ... (HTTP 403)` on stderr and exit 1, `rate_limit` answering the token's count
 * (free: it is not counted against the limit). And one live check of the real `rate_limit`, skipped
 * without a token.
 *
 * GitHub's documented order on a 403 or 429 (rate limit): wait `retry-after` when given; when
 * `x-ratelimit-remaining` is 0, wait until `x-ratelimit-reset`; otherwise wait at least a minute,
 * doubling; and stop after a few tries.
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#handle-rate-limit-errors-appropriately
 * https://docs.github.com/en/rest/rate-limit/rate-limit (GET /rate_limit "does not count against your primary rate limit")
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { movedClockEnv } from "./date-bomb-time-of-day";
import { GH_SH, RATE_LIMITED } from "./gh";

// It starts real processes and one waits out a 2-second reset (scripts/test-timeouts.ts).
setDefaultTimeout(20_000);

const dir = mkdtempSync(join(tmpdir(), "gh-sh-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * The stand-in. State: `answers`, consumed in order by every call but `rate_limit` (each
 * `{ code, out?, err? }`), and `core`, the count `rate_limit` reports. Every call is logged.
 */
const FAKE = `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args);
state.stdin = state.stdin ?? [];
if (args.includes("-") || args.some((a) => a.endsWith("=@-"))) state.stdin.push(readFileSync(0, "utf8"));
if (args[0] === "api" && args[1] === "rate_limit") {
  writeFileSync(file, JSON.stringify(state));
  const body = JSON.stringify({ resources: { core: state.core, graphql: state.core } });
  const jq = args[args.indexOf("--jq") + 1];
  const out = Bun.spawnSync(["jq", "-r", jq], { stdin: new TextEncoder().encode(body) });
  process.stdout.write(out.stdout);
  process.exit(out.exitCode);
}
const answer = state.answers.shift() ?? { code: 0, out: "ok" };
writeFileSync(file, JSON.stringify(state));
if (answer.out) process.stdout.write(answer.out);
if (answer.err) process.stderr.write(answer.err + "\\n");
process.exit(answer.code);
`;
const fakeGh = join(dir, "gh");
writeFileSync(fakeGh, FAKE);
chmodSync(fakeGh, 0o755);

const RATE_LIMIT_403 =
  "gh: API rate limit exceeded for installation ID 12345678. If you reach out to GitHub Support for help, please include the request ID 0000:0000:0000:0000:00000000. (HTTP 403)";
const SECONDARY_403 =
  "gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)";

type Answer = { code: number; out?: string; err?: string };
type Core = { remaining: number; limit: number; reset: number };

function ghSh(
  args: string[],
  answers: Answer[],
  core: Core,
  env: Record<string, string> = {},
  stdin?: string,
) {
  const name = Math.random().toString(36).slice(2);
  const stateFile = join(dir, `${name}.json`);
  const limitedFile = join(dir, `${name}.limited`);
  writeFileSync(stateFile, JSON.stringify({ answers, core, calls: [] }));
  const started = Date.now();
  const result = Bun.spawnSync(["bash", GH_SH, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      GH_REAL_BIN: fakeGh,
      FAKE_STATE: stateFile,
      GH_LIMITED_FILE: limitedFile,
      RUNNER_TEMP: mkdtempSync(join(dir, "runner-")),
      GH_TOKEN: name,
      GH_FIRST_DELAY: "0",
      // The reset times below come from this test's clock: gh.sh reads the same one in a Date bomb leg.
      ...movedClockEnv(),
      ...env,
    },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
  });
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as {
    calls: string[][];
    stdin?: string[];
  };
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    seconds: (Date.now() - started) / 1000,
    calls: state.calls.filter((c) => c[1] !== "rate_limit"),
    quotaReads: state.calls.filter((c) => c[1] === "rate_limit").length,
    stdin: state.stdin ?? [],
    limited: existsSync(limitedFile) ? readFileSync(limitedFile, "utf8") : "",
  };
}

const now = () => Math.floor(Date.now() / 1000);
const plenty = (): Core => ({
  remaining: 900,
  limit: 1000,
  reset: now() + 3000,
});

describe("the token's hourly limit spent (403, remaining 0)", () => {
  test("a check waits for GitHub's reset, then goes on: one more call, no sooner", () => {
    const run = ghSh(
      ["api", "repos/o/r/actions/runs"],
      [
        { code: 1, err: RATE_LIMIT_403 },
        { code: 0, out: '{"ok":true}' },
      ],
      { remaining: 0, limit: 1000, reset: now() + 2 },
      { GH_RATE_LIMIT_MAX_WAIT: "10" },
    );
    expect(run.code).toBe(0);
    expect(run.out).toBe('{"ok":true}');
    expect(run.calls).toHaveLength(2);
    // Until the reset, not a fixed few seconds and not a minute: the wait it asked for is the
    // reset's, two seconds off and a second over (load only makes it shorter), and it did wait.
    expect(Number(/Waiting (\d+)s/.exec(run.err)?.[1])).toBeLessThanOrEqual(3);
    expect(run.seconds).toBeGreaterThanOrEqual(1.5);
    expect(run.err).toContain("requests this hour are spent");
  });

  test("a reset past the caller's wait is exit 75 and a warning, at once, with the reason recorded", () => {
    const run = ghSh(
      ["api", "repos/o/r/actions/runs"],
      [{ code: 1, err: RATE_LIMIT_403 }],
      { remaining: 0, limit: 1000, reset: now() + 1800 },
      { GH_RATE_LIMIT_MAX_WAIT: "60" },
    );
    // "At once" is the path, not a stopwatch: it never says it is waiting, and a wait for the reset
    // would meet the test's own limit.
    expect(run.code).toBe(RATE_LIMITED);
    expect(run.err).not.toContain("Waiting");
    expect(run.calls).toHaveLength(1);
    expect(run.err).toContain("::warning title=GitHub rate limit::");
    expect(run.limited).toContain("gh api");
  });

  test("a sweep (GH_RATE_LIMIT_MAX_WAIT 0) never waits and never reads the count", () => {
    const run = ghSh(
      ["api", "repos/o/r/actions/runs"],
      [{ code: 1, err: RATE_LIMIT_403 }],
      { remaining: 0, limit: 1000, reset: now() + 1800 },
      { GH_RATE_LIMIT_MAX_WAIT: "0" },
    );
    expect(run.code).toBe(RATE_LIMITED);
    expect(run.quotaReads).toBe(0);
    expect(run.calls).toHaveLength(1);
  });
});

test("a secondary limit (403, requests left) waits at least GitHub's minute, doubling, up to half again at random, within the cap", () => {
  const run = ghSh(
    ["api", "repos/o/r/issues"],
    [
      { code: 1, err: SECONDARY_403 },
      { code: 1, err: SECONDARY_403 },
      { code: 0, out: "[]" },
    ],
    plenty(),
    // A minute shortened to 1 s so the test is quick; the doubling is the rule under test.
    { GH_RATE_LIMIT_MAX_WAIT: "10", GH_RATE_LIMIT_DELAY: "1" },
  );
  expect(run.code).toBe(0);
  expect(run.calls).toHaveLength(3);
  expect(run.seconds).toBeGreaterThanOrEqual(3); // at least 1 s, then at least 2 s
  // Never under what GitHub asks, and never past half as long again (1 s has no whole second to add).
  const waits = [...run.err.matchAll(/Waiting (\d+)s/g)].map((match) =>
    Number(match[1]),
  );
  expect(waits).toHaveLength(2);
  expect(waits[0]).toBe(1);
  expect(waits[1]).toBeGreaterThanOrEqual(2);
  expect(waits[1]).toBeLessThanOrEqual(3);
});

test("a low-priority caller under its reserve makes no call at all", () => {
  const run = ghSh(
    ["api", "repos/o/r/actions/runs"],
    [],
    { remaining: 299, limit: 1000, reset: now() + 1200 },
    { GH_RESERVE_PERCENT: "30" },
  );
  expect(run.code).toBe(RATE_LIMITED);
  expect(run.calls).toEqual([]);
  expect(run.err).toContain("under the 30% kept for the checks people wait on");
  // At the reserve exactly, it calls.
  const at = ghSh(
    ["api", "repos/o/r/actions/runs"],
    [{ code: 0, out: "{}" }],
    { remaining: 300, limit: 1000, reset: now() + 1200 },
    { GH_RESERVE_PERCENT: "30" },
  );
  expect(at.code).toBe(0);
  expect(at.calls).toHaveLength(1);
});

test("a blip (502) is tried again; a 404 fails at once with gh's own status", () => {
  const blip = ghSh(
    ["release", "list"],
    [
      { code: 1, err: "gh: Bad Gateway (HTTP 502)" },
      { code: 0, out: "v1" },
    ],
    plenty(),
  );
  expect(blip.code).toBe(0);
  expect(blip.out).toBe("v1");
  expect(blip.calls).toHaveLength(2);
  const missing = ghSh(
    ["api", "repos/o/r/contents/x"],
    [{ code: 1, err: "gh: Not Found (HTTP 404)" }],
    plenty(),
  );
  expect(missing.code).toBe(1);
  expect(missing.calls).toHaveLength(1);
  expect(missing.err).toContain("Not Found");
});

test("a body read from stdin is sent again on each try", () => {
  const run = ghSh(
    ["api", "-X", "PATCH", "repos/o/r/issues/1", "--input", "-"],
    [
      { code: 1, err: "gh: Service Unavailable (HTTP 503)" },
      { code: 0, out: "{}" },
    ],
    plenty(),
    {},
    '{"body":"x"}',
  );
  expect(run.code).toBe(0);
  expect(run.stdin).toEqual(['{"body":"x"}', '{"body":"x"}']);
});

test("what never leaves the machine (gh auth token) runs as it is", () => {
  const run = ghSh(["auth", "token"], [{ code: 0, out: "t" }], plenty(), {
    GH_RESERVE_PERCENT: "99",
  });
  expect(run.code).toBe(0);
  expect(run.quotaReads).toBe(0);
});

// Live: GitHub's real `rate_limit` through gh.sh, which every reserve and wait reads. Free: it is not
// counted against the limit. Run with OPENBOT_LIVE_GITHUB=1 and a token (the network guard,
// tests/support/network-guard.ts, closes egress otherwise); skipped without them.
const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "";
test.skipIf(!token || !process.env.OPENBOT_LIVE_GITHUB || !Bun.which("gh"))(
  "live: the real rate_limit answers the core and GraphQL counts gh.sh reads",
  () => {
    const run = Bun.spawnSync(
      [
        "bash",
        GH_SH,
        "api",
        "rate_limit",
        "--jq",
        "[.resources.core.limit, .resources.core.remaining, .resources.core.reset, .resources.graphql.limit] | @tsv",
      ],
      {
        env: { ...process.env, GH_TOKEN: token },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 15_000,
      },
    );
    expect(run.exitCode).toBe(0);
    const [limit, remaining, reset, graphql] = run.stdout
      .toString()
      .trim()
      .split("\t")
      .map(Number);
    expect(limit).toBeGreaterThan(0);
    expect(remaining).toBeGreaterThanOrEqual(0);
    expect(reset).toBeGreaterThan(now() - 60);
    expect(graphql).toBeGreaterThan(0);
  },
);
