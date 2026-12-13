/**
 * A burst of pushes to a pull request runs the real-browser jobs once, at its end
 * (scripts/ci-settle.ts): the rule, on runs as the API listed them, and ci.yml's jobs as GitHub
 * evaluates them, so a push that waits holds only the browser jobs, and every other push holds
 * nothing.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  BURST_MS,
  pullRequestRuns,
  QUIET_MS,
  type Run,
  settle,
} from "./ci-settle";

// It starts bash for settle's step (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

// Three pushes to one pull request 6.0 and 5.5 minutes apart, as the runs API listed them
// (fix/app-name-scan-enoent, 13 December 2026), newest first.
const BURST: Run[] = [
  {
    id: 49068934727,
    event: "pull_request",
    head_sha: "5491eae9dabe2af69139f74376e28a8ea9df57c5",
    created_at: "2026-12-13T04:54:22Z",
  },
  {
    id: 49068477035,
    event: "pull_request",
    head_sha: "d99f5bda252ce432d65747ea63d6744b83fac348",
    created_at: "2026-12-13T04:48:52Z",
  },
  {
    id: 49067979728,
    event: "pull_request",
    head_sha: "c6039af1e97d773b1f346b01a9bcd6f0039ef888",
    created_at: "2026-12-13T04:42:51Z",
  },
];

// One head run twice 15 seconds apart (a push, then a label), and the push before it 68 minutes
// earlier (fix/confirm-destructive, 13 December 2026).
const SAME_HEAD: Run[] = [
  {
    id: 49046865919,
    event: "pull_request",
    head_sha: "8ab8468f60ab7344124461e55f4f76f5b2873310",
    created_at: "2026-12-13T00:39:57Z",
  },
  {
    id: 49046844260,
    event: "pull_request",
    head_sha: "8ab8468f60ab7344124461e55f4f76f5b2873310",
    created_at: "2026-12-13T00:39:42Z",
  },
  {
    id: 49040000000,
    event: "pull_request",
    head_sha: "1894e479e0000000000000000000000000000000",
    created_at: "2026-12-12T23:31:00Z",
  },
];

describe("a burst's browser jobs wait until it settles", () => {
  test("the first push of a pull request waits for nothing", () => {
    expect(settle(BURST, 49067979728).untilMs).toBe(0);
  });

  test("a push 6 minutes after the one before waits until 5 minutes after it was pushed", () => {
    const { untilMs, why } = settle(BURST, 49068477035);
    expect(untilMs).toBe(Date.parse("2026-12-13T04:48:52Z") + QUIET_MS);
    expect(why).toContain("c6039af1e");
  });

  test("the newest push waits too, the listing given in any order", () => {
    expect(settle([...BURST].reverse(), 49068934727).untilMs).toBe(
      Date.parse("2026-12-13T04:54:22Z") + QUIET_MS,
    );
  });

  test("a push 10 minutes or more after the one before waits for nothing", () => {
    const later = {
      ...BURST[0],
      id: 1,
      head_sha: "f".repeat(40),
      created_at: new Date(
        Date.parse(BURST[0].created_at) + BURST_MS,
      ).toISOString(),
    };
    expect(settle([later, ...BURST], 1).untilMs).toBe(0);
  });

  test("a second run of the same head (a label, a re-run) is not a push", () => {
    // The run 15 seconds before is the same head; the push before that was 68 minutes earlier.
    expect(settle(SAME_HEAD, 49046865919).untilMs).toBe(0);
  });

  test("a run missing from the listing waits for nothing", () => {
    expect(settle(BURST, 42).untilMs).toBe(0);
  });
});

describe("the pull request's runs are read in one request, and an unreadable listing waits for nothing", () => {
  test("one request, for this workflow's pull request runs on the head branch", () => {
    const calls: string[][] = [];
    const runs = pullRequestRuns(
      "CopilotKit/OpenBot",
      "ci.yml",
      "fix/a thing",
      (cmd) => {
        calls.push(cmd);
        return JSON.stringify({ workflow_runs: BURST });
      },
    );
    expect(runs).toEqual(BURST);
    const budgets = JSON.parse(
      readFileSync(
        join(import.meta.dir, "..", ".github/api-budgets.json"),
        "utf8",
      ),
    ) as Record<string, { rest: number }>;
    expect(calls).toHaveLength(
      budgets["ci-settle listing per pull request push that runs browser tests"]
        ?.rest ?? 0,
    );
    expect(calls[0]?.at(-1)).toBe(
      "repos/CopilotKit/OpenBot/actions/workflows/ci.yml/runs?branch=fix%2Fa%20thing&event=pull_request&per_page=20",
    );
  });

  test("a failed read gives no runs", () => {
    expect(
      pullRequestRuns("CopilotKit/OpenBot", "ci.yml", "a-branch", () => {
        throw new Error("HTTP 502");
      }),
    ).toBeUndefined();
  });
});

type Job = {
  needs?: string | string[];
  if?: string;
  steps?: { run?: string; env?: Record<string, string> }[];
};
const ci = Bun.YAML.parse(
  readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, Job> };

const BROWSER_JOBS = [
  "app-browser",
  "app-browser-webkit",
  "app-browser-desktop",
  "app-browser-soak",
];

/** A job's `if` as GitHub evaluates it, for a run that is cancelled or not. */
function runs(
  job: Job,
  needs: Record<string, unknown>,
  cancelled = false,
): boolean {
  const status = (name: string, value: boolean) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(value),
  });
  const functions = [
    status("always", true),
    status("success", !cancelled),
    status("failure", false),
    status("cancelled", cancelled),
  ];
  const tree = new Parser(
    new Lexer(job.if ?? "success()").lex().tokens,
    ["needs"],
    functions,
  ).parse();
  const values = JSON.parse(
    JSON.stringify({ needs }),
    data.reviver,
  ) as data.Dictionary;
  const result = new Evaluator(
    tree,
    values,
    new Map(functions.map((f) => [f.name, f])),
  ).evaluate();
  return (result as data.BooleanData).value === true;
}

const changes = (settleUntil: string) => ({
  result: "success",
  outputs: {
    app_browser: "true",
    app_browser_webkit: "true",
    draft: "false",
    settle_until: settleUntil,
  },
});

describe("ci.yml: only the real-browser jobs wait, and only on a burst's push", () => {
  test("settle starts only when changes gave it a time", () => {
    const job = ci.jobs.settle as Job;
    expect(job.needs).toBe("changes");
    expect(runs(job, { changes: changes("1765600000") })).toBe(true);
    expect(runs(job, { changes: changes("") })).toBe(false);
  });

  test.each(BROWSER_JOBS)(
    "%s needs settle, and runs after it waited or was skipped",
    (id) => {
      const job = ci.jobs[id] as Job;
      expect([job.needs].flat()).toEqual(["changes", "settle"]);
      for (const result of ["success", "skipped"])
        expect(runs(job, { changes: changes(""), settle: { result } })).toBe(
          true,
        );
      // A run cancelled while it waited (a newer push) starts none of them.
      expect(
        runs(
          job,
          { changes: changes("1"), settle: { result: "success" } },
          true,
        ),
      ).toBe(false);
      // Nor does a settle that failed or was cancelled, nor a decision that did not succeed.
      for (const result of ["failure", "cancelled"])
        expect(runs(job, { changes: changes("1"), settle: { result } })).toBe(
          false,
        );
      expect(
        runs(job, {
          changes: { ...changes(""), result: "failure" },
          settle: { result: "skipped" },
        }),
      ).toBe(false);
    },
  );

  test("no other job waits for settle, and verify reads its result", () => {
    const waiting = Object.entries(ci.jobs)
      .filter(([, job]) => [job.needs ?? []].flat().includes("settle"))
      .map(([id]) => id)
      .sort();
    expect(waiting).toEqual([...BROWSER_JOBS, "verify"].sort());
  });
});

describe("settle's step sleeps until the time it was given, and never more than 5 minutes", () => {
  const step = (ci.jobs.settle as Job).steps?.[0];
  /** Runs the step with fake `date` and `sleep`, and gives the seconds it slept, if any. */
  function slept(until: string, now: number): string {
    const bin = mkdtempSync(join(tmpdir(), "ci-settle-"));
    const record = join(bin, "slept");
    writeFileSync(record, "");
    writeFileSync(join(bin, "date"), `#!/bin/sh\necho ${now}\n`);
    writeFileSync(join(bin, "sleep"), `#!/bin/sh\necho "$1" > "${record}"\n`);
    chmodSync(join(bin, "date"), 0o755);
    chmodSync(join(bin, "sleep"), 0o755);
    const ran = Bun.spawnSync(["bash", "-c", step?.run ?? "exit 1"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, UNTIL: until },
    });
    expect(ran.exitCode).toBe(0);
    return readFileSync(record, "utf8").trim();
  }

  test("a time 200 seconds ahead sleeps 200 seconds", () => {
    expect(slept("1765600200", 1765600000)).toBe("200");
  });
  test("a time already past sleeps not at all", () => {
    expect(slept("1765600000", 1765600200)).toBe("");
  });
  test("a time far ahead (a wrong clock) sleeps 5 minutes at most", () => {
    expect(slept("1765609999", 1765600000)).toBe("300");
  });
  test("no time sleeps not at all", () => {
    expect(slept("", 1765600000)).toBe("");
  });
});
