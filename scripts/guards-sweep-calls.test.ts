/**
 * What the guards sweep costs GitHub's API, per run, against a budget. The Actions token has 1,000
 * REST requests an hour for the repository (docs.github.com, "Rate limits for the REST API", read 11
 * December 2026), and other sweeps ran it dry that night. So: one GraphQL query for every open pull
 * request and its files (two past 50), git for what main changed, one REST request per dispatch and
 * nothing else; a low quota is waited out and a rate-limit answer tried again, never a failure.
 *
 * gh is answered as GitHub answers: GraphQL's `data` and `rateLimit`, GET /rate_limit's
 * `resources.core`, and gh's own message for a rate-limited request.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Gh, sweep } from "./guards-on-tip";

// It starts real processes (git, to find the guards; scripts/test-timeouts.ts): 15 s, not bun's 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const FIX = join(import.meta.dir, "fixtures/guards-on-tip");
const files = (pull: number) =>
  (
    JSON.parse(readFileSync(join(FIX, `pull-${pull}.json`), "utf8")) as {
      files: string[];
    }
  ).files;
const GUARD_PULL = files(3476);
const PRODUCT = ["app/src/routes/home.tsx"];

/** gh, answering as GitHub does; counts what it was asked, and can be rate limited. */
function github(options: {
  pulls: { number: number; files: string[] }[];
  remaining?: number;
  limitedDispatches?: number;
  /** Branches from before guards.yml: no file at their head. */
  noWorkflow?: number[];
  /** Branches whose copy reads as dispatchable but whose dispatch GitHub still refuses. */
  refuses?: number[];
}) {
  const asked: string[] = [];
  let remaining = options.remaining ?? 900;
  let limited = options.limitedDispatches ?? 0;
  const reset = Math.floor(Date.parse("2026-12-11T06:00:00Z") / 1000);
  const gh: Gh = (args) => {
    asked.push(args.slice(0, 2).join(" "));
    if (args[0] === "api" && args[1] === "rate_limit")
      return JSON.stringify({
        resources: {
          core: { limit: 1000, used: 1000 - remaining, remaining, reset },
        },
      });
    const query = args.find((a) => a.startsWith("query=")) ?? "";
    if (
      args[0] === "api" &&
      args[1] === "graphql" &&
      query.includes("object(expression")
    ) {
      // Each branch's .github/workflows/guards.yml at its head: null where there is none.
      const repository: Record<string, { text: string } | null> = {};
      for (const [, alias, oid] of query.matchAll(
        /(w\d+): object\(expression: "([0-9a-f]+):/g,
      )) {
        const number = Number.parseInt(oid ?? "", 16);
        repository[alias ?? ""] = options.noWorkflow?.includes(number)
          ? null
          : {
              text: "on:\n  pull_request:\n  workflow_dispatch:\n    inputs:\n",
            };
      }
      return JSON.stringify({ data: { repository } });
    }
    if (args[0] === "api" && args[1] === "graphql") {
      const after = args.find((a) => a.startsWith("after="))?.slice(6);
      const start = after ? Number(after) : 0;
      const page = options.pulls.slice(start, start + 50);
      return JSON.stringify({
        data: {
          rateLimit: { remaining: 4900, resetAt: "2026-12-11T06:00:00Z" },
          repository: {
            pullRequests: {
              pageInfo: {
                hasNextPage: start + 50 < options.pulls.length,
                endCursor: String(start + 50),
              },
              nodes: page.map((pull) => ({
                number: pull.number,
                headRefName: `branch-${pull.number}`,
                headRefOid: pull.number.toString(16).padStart(40, "0"),
                isCrossRepository: false,
                isDraft: false,
                files: {
                  totalCount: pull.files.length,
                  nodes: pull.files
                    .slice(0, 100)
                    .map((path) => ({ path, changeType: "MODIFIED" })),
                },
              })),
            },
          },
        },
      });
    }
    if (args[0] === "workflow" && args[1] === "run") {
      const pull = Number(args.find((a) => a.startsWith("pull="))?.slice(5));
      if (options.refuses?.includes(pull))
        // gh's message for GitHub's answer on a branch whose guards.yml has no dispatch trigger.
        throw new Error(
          "gh workflow run failed: could not create workflow dispatch event: HTTP 422: Workflow does not have 'workflow_dispatch' trigger (https://api.github.com/repos/CopilotKit/OpenBot/actions/workflows/223112840/dispatches)",
        );
      if (limited > 0) {
        limited--;
        throw new Error(
          "gh workflow run failed: HTTP 403: API rate limit exceeded for installation ID 1234. (https://api.github.com/repos/o/r/actions/workflows/guards.yml/dispatches)",
        );
      }
      remaining--;
      return "";
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return {
    gh,
    asked,
    setRemaining: (n: number) => {
      remaining = n;
    },
  };
}

function run(
  api: ReturnType<typeof github>,
  changed: string[] | null,
  extra: {
    reserve?: number;
    maxWait?: number;
    onSleep?: () => void;
    random?: () => number;
  } = {},
) {
  const slept: number[] = [];
  const lines: string[] = [];
  let clock = Date.parse("2026-12-11T05:55:00Z");
  const result = sweep({
    root: ROOT,
    repository: "CopilotKit/OpenBot",
    changed,
    all: false,
    dryRun: false,
    gh: api.gh,
    sleep: (ms) => {
      slept.push(ms);
      clock += ms;
      extra.onSleep?.();
    },
    now: () => clock,
    log: (line) => lines.push(line),
    reserve: extra.reserve,
    maxWait: extra.maxWait,
    // The rate-limit wait's random part: none unless a test asks, so the waits read exactly.
    random: extra.random ?? (() => 0),
  });
  return { result, slept, lines };
}

const pulls = (n: number, guardAt: number[] = []) =>
  Array.from({ length: n }, (_, i) => ({
    number: 1000 + i,
    files: guardAt.includes(i) ? GUARD_PULL : PRODUCT,
  }));

describe("the guards sweep's API budget, per run", () => {
  test("a product push: one GraphQL query, one REST request per pull request that changes a guard", () => {
    const api = github({ pulls: pulls(30, [3]) });
    const { result } = run(api, PRODUCT);
    expect(result.dispatched).toEqual([1003]);
    expect(result.calls).toEqual({ graphql: 2, rest: 1, rateLimit: 1 });
  });
  test("a product push with no guard changes anywhere: one GraphQL query and no REST at all", () => {
    const api = github({ pulls: pulls(30) });
    const { result } = run(api, PRODUCT);
    expect(result.calls).toEqual({ graphql: 1, rest: 0, rateLimit: 0 });
  });
  test("a push that changes a guard, 60 open: two GraphQL pages and exactly one REST request each", () => {
    const api = github({ pulls: pulls(60) });
    const { result } = run(api, ["scripts/ci-runners.test.ts"]);
    expect(result.dispatched).toHaveLength(60);
    expect(result.calls).toEqual({ graphql: 3, rest: 60, rateLimit: 1 });
    // Never the per-pull-request REST reads (files, compare) that ran the quota dry.
    expect(
      api.asked.filter(
        (a) =>
          a.startsWith("api ") && a !== "api graphql" && a !== "api rate_limit",
      ),
    ).toEqual([]);
  });
});

describe("a low quota or a rate limit is waited out, never a failure", () => {
  test("under the reserve, it waits for the reset, then dispatches", () => {
    const api = github({ pulls: pulls(5), remaining: 150 });
    const { result, slept } = run(api, ["scripts/ci-runners.test.ts"], {
      onSleep: () => api.setRemaining(1000),
    });
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(4 * 60_000);
    expect(result.dispatched).toHaveLength(5);
    expect(result.left).toEqual([]);
  });
  test("with the reset too far off, it leaves the rest with a warning and does not fail", () => {
    const api = github({ pulls: pulls(5), remaining: 150 });
    const { result, lines } = run(api, ["scripts/ci-runners.test.ts"], {
      maxWait: 60_000,
    });
    expect(result.dispatched).toEqual([]);
    expect(result.left).toHaveLength(5);
    expect(lines.some((l) => l.startsWith("::warning"))).toBe(true);
    expect(lines.some((l) => l.startsWith("::error"))).toBe(false);
  });
  test("a rate-limited dispatch is tried again after a wait", () => {
    const api = github({ pulls: pulls(2), limitedDispatches: 1 });
    const { result, slept } = run(api, ["scripts/ci-runners.test.ts"]);
    expect(result.dispatched).toEqual([1000, 1001]);
    expect(slept).toEqual([60_000]);
    // And the wait carries up to a tenth more at random, so sweeps limited together part.
    const spread = run(
      github({ pulls: pulls(2), limitedDispatches: 1 }),
      ["scripts/ci-runners.test.ts"],
      { random: () => 0.5 },
    );
    expect(spread.slept).toEqual([63_000]);
  });
  test("a rate limit that holds leaves the rest with a warning, never an error", () => {
    const api = github({ pulls: pulls(2), limitedDispatches: 10 });
    const { result, lines } = run(api, ["scripts/ci-runners.test.ts"]);
    expect(result.dispatched).toEqual([]);
    expect(result.left).toEqual([1000, 1001]);
    expect(lines.some((l) => l.startsWith("::warning"))).toBe(true);
  });
});

describe("old branches and one pull request's failure never end the sweep", () => {
  test("a branch from before guards.yml is skipped, unasked; the rest are dispatched", () => {
    const api = github({ pulls: pulls(4), noWorkflow: [1001] });
    const { result, lines } = run(api, ["scripts/ci-runners.test.ts"]);
    expect(result.dispatched).toEqual([1000, 1002, 1003]);
    expect(result.skipped).toEqual([1001]);
    expect(result.calls.rest).toBe(3);
    expect(lines.some((l) => l.startsWith("::error"))).toBe(false);
  });
  test("GitHub's 422 for one branch is noted, and the sweep goes on to the rest", () => {
    const api = github({ pulls: pulls(4), refuses: [1000] });
    const { result, lines } = run(api, ["scripts/ci-runners.test.ts"]);
    expect(result.skipped).toEqual([1000]);
    expect(result.dispatched).toEqual([1001, 1002, 1003]);
    expect(result.failed).toEqual([]);
    expect(lines.some((l) => l.startsWith("::error"))).toBe(false);
  });
});
