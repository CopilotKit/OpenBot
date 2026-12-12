/**
 * A cancelled run names what cancelled it (scripts/cancelled-by.ts): CI's `tests` and `verify` say
 * which check on the commit stopped the pull request's other checks, or which newer run replaced
 * this one, never that a shard failed when none did.
 *
 * FOUND ON CI (11 Dec 2026): `tests` said "The test shards finished with "cancelled" ... The shard
 * that failed names the test in its own log" for shards another check had cancelled, and `verify`
 * said only "cancelled from outside it, by a failure in another of the pull request's checks, a
 * newer push or a person". On CI run 48799773761 the first check on the commit with stop-on-failure's
 * annotation, "API spec", failed two minutes after the run was cancelled, in a newer CI run on the
 * same commit: naming the first stop on the commit would have named the wrong cause.
 *
 * Replayed through the real scripts with a `gh` on PATH that gives GitHub's own answers for that
 * commit, recorded the same day (scripts/cancelled-by.fixtures/run-48799773761: the commit's check
 * runs, with the fields a reader of them uses, each failed check's annotations and each run on the
 * commit). A path it holds no answer for fails as gh does: "gh: Not Found (HTTP 404)". The run's
 * jobs were recorded after it ended; `verify`'s own entry is as it was when it read them (in progress
 * at "Require every check"), every other job as recorded.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): each takes well under a second.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const RECORDED = join(import.meta.dir, "cancelled-by.fixtures/run-48799773761");
const REPOSITORY = "CopilotKit/OpenBot";
const SHA = "cde666bab128112e779cd482db3eeaff7427de34";
const RUN = "48799773761";

const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.FAKE_GH_ANSWERS;
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_CALLS, args.join(" ") + "\\n");
if (process.env.FAKE_GH_FORBIDDEN) {
  // A token without \`checks: read\`, as GitHub answers it.
  process.stderr.write("gh: Resource not accessible by integration (HTTP 403)\\n");
  process.exit(1);
}
// The endpoint: the first argument after \`api\` that is not a flag (\`api --paginate repos/...\`).
const path = args[0] === "api" ? (args.slice(1).find((a) => !a.startsWith("-")) ?? "") : "";
const answer = (file) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
let body;
let m;
if ((m = /^repos\\/[^/]+\\/[^/]+\\/commits\\/[0-9a-f]{40}\\/check-runs\\?(.*)$/.exec(path))) {
  const page = new URLSearchParams(m[1]).get("page") ?? "1";
  body = answer(join(dir, \`check-runs-page-\${page}.json\`)) ?? JSON.stringify({ total_count: 0, check_runs: [] });
} else if ((m = /^repos\\/[^/]+\\/[^/]+\\/check-runs\\/(\\d+)\\/annotations$/.exec(path))) {
  body = answer(join(dir, "annotations", m[1] + ".json"));
} else if ((m = /^repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(\\d+)$/.exec(path))) {
  body = answer(join(dir, "runs", m[1] + ".json"));
} else if ((m = /^repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(\\d+)\\/attempts\\/(\\d+)\\/jobs\\?/.exec(path))) {
  body = answer(join(dir, "runs", m[1] + "-attempt-" + m[2] + "-jobs.json"));
}
if (body === undefined) {
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}
// --jq as gh applies it: jq's raw output.
const jq = args.indexOf("--jq");
if (jq !== -1) {
  const out = Bun.spawnSync(["jq", "-r", args[jq + 1]], { stdin: Buffer.from(body) });
  process.stdout.write(out.stdout);
  process.exit(out.exitCode);
}
process.stdout.write(body);
`;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A `gh` on PATH answering from `answers`, and the calls it was given. */
function fakeGh(answers: string) {
  const dir = mkdtempSync(join(tmpdir(), "cancelled-by-"));
  temps.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  return {
    dir,
    calls: () => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_GH_ANSWERS: answers,
      FAKE_GH_CALLS: calls,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_RUN_ID: RUN,
      HEAD_SHA: SHA,
      GH_TOKEN: "token-of-the-run",
      GH_FIRST_DELAY: "0",
      GH_RATE_LIMIT_DELAY: "0",
    },
  };
}

async function run(cmd: string[], env: Record<string, string | undefined>) {
  const child = Bun.spawn(cmd, {
    cwd: ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

const REPLACED =
  `Cancelled when a newer run of "CI" on this commit (run 48799774320) replaced it; no check stopped ` +
  `it. That run: https://github.com/${REPOSITORY}/actions/runs/48799774320`;

test("run 48799773761: `tests` names the newer run that replaced it, and no shard", async () => {
  const gh = fakeGh(RECORDED);
  const counts = join(gh.dir, "test-counts");
  mkdirSync(counts);
  const { stderr, code } = await run(
    ["bun", "scripts/test-ci-aggregate.ts", counts],
    { ...gh.env, SHARDS_RESULT: "cancelled" },
  );
  expect(code).toBe(1);
  expect(stderr).not.toContain("The shard that failed");
  expect(stderr).toContain(REPLACED);
});

test("run 48799773761: a stop that failed after the run was cancelled is not named as its cause", async () => {
  const gh = fakeGh(RECORDED);
  const { stdout, code } = await run(
    ["bun", "scripts/cancelled-by.ts"],
    gh.env,
  );
  expect(code).toBe(0);
  expect(stdout.trim()).toBe(
    `::error title=What cancelled this run::${REPLACED}`,
  );
  expect(stdout).not.toContain("API spec");
  expect(gh.calls()).toEqual([
    `api repos/${REPOSITORY}/commits/${SHA}/check-runs?filter=all&per_page=100&page=1`,
    `api repos/${REPOSITORY}/actions/runs/${RUN}`,
    `api repos/${REPOSITORY}/actions/runs/48799773866`,
    `api repos/${REPOSITORY}/actions/runs/48799774220`,
    `api repos/${REPOSITORY}/actions/runs/48799774271`,
    `api repos/${REPOSITORY}/actions/runs/48799774320`,
  ]);
});

test("a check that failed before the run was cancelled, with stop-on-failure's annotation, is named", async () => {
  // The same commit, with "API spec"'s stop moved before the run was cancelled: started at
  // 14:11:30 and ended at 14:11:59, a second before the run's first job was cancelled.
  const answers = mkdtempSync(join(tmpdir(), "cancelled-by-stop-"));
  temps.push(answers);
  cpSync(RECORDED, answers, { recursive: true });
  const page = JSON.parse(
    readFileSync(join(RECORDED, "check-runs-page-1.json"), "utf8"),
  ) as {
    check_runs: { id: number; started_at: string; completed_at: string }[];
  };
  for (const check of page.check_runs)
    if (check.id === 150035216728) {
      check.started_at = "2026-12-11T14:11:30Z";
      check.completed_at = "2026-12-11T14:11:59Z";
    }
  writeFileSync(join(answers, "check-runs-page-1.json"), JSON.stringify(page));
  const gh = fakeGh(answers);
  const { stdout } = await run(["bun", "scripts/cancelled-by.ts"], gh.env);
  expect(stdout.trim()).toStartWith(
    `::error title=What cancelled this run::Cancelled by "API spec" in "CI" (run 48799774320), which failed`,
  );
  expect(stdout).toContain(
    `Its log: https://github.com/${REPOSITORY}/actions/runs/48799774320/job/150035216728`,
  );
});

test("a run cancelled with nothing on its commit to blame says a newer push or a person did", async () => {
  // The same commit with only this run's own checks: nothing else failed and no newer run.
  const answers = mkdtempSync(join(tmpdir(), "cancelled-by-none-"));
  temps.push(answers);
  cpSync(RECORDED, answers, { recursive: true });
  const page = JSON.parse(
    readFileSync(join(RECORDED, "check-runs-page-1.json"), "utf8"),
  ) as { check_runs: { html_url: string }[] };
  page.check_runs = page.check_runs.filter((c) =>
    c.html_url.includes(`/runs/${RUN}/`),
  );
  writeFileSync(join(answers, "check-runs-page-1.json"), JSON.stringify(page));
  const gh = fakeGh(answers);
  const { stdout } = await run(["bun", "scripts/cancelled-by.ts"], gh.env);
  expect(stdout).toContain("No check on this commit failed");
  expect(stdout).toContain("a newer push to the pull request, or a person");
});

test("run 48799773761: a cancelled run reads the commit's checks once: `tests` hands its answer to `verify`", async () => {
  // 12 Dec 2026: `tests` and `verify` each read the commit's checks, their annotations and run names
  // for the same answer (6 requests each for this run).
  const gh = fakeGh(RECORDED);
  const counts = join(gh.dir, "test-counts");
  mkdirSync(counts);
  const output = join(gh.dir, "tests-output");
  writeFileSync(output, "");
  await run(["bun", "scripts/test-ci-aggregate.ts", counts], {
    ...gh.env,
    SHARDS_RESULT: "cancelled",
    GITHUB_OUTPUT: output,
  });
  const read = gh.calls().length;
  expect(read).toBeGreaterThan(0);
  expect(readFileSync(output, "utf8")).toBe(`cancelled_by=${REPLACED}\n`);
  // `verify`'s step, with the job output as ci.yml passes it.
  const named = step("What cancelled this run");
  expect(named.env?.CANCELLED_BY).toBe(
    ["$", "{{ needs.test-total.outputs.cancelled_by }}"].join(""),
  );
  const cause = await run(["bash", "-e", "-c", named.run], {
    ...gh.env,
    CANCELLED_BY: REPLACED,
  });
  expect(cause.stdout.trim()).toBe(
    `::error title=What cancelled this run::${REPLACED}`,
  );
  expect(gh.calls()).toHaveLength(read);
  // An answer that names nothing is not handed on: `verify` reads again, as a newer run's checks
  // may be listed only by then.
  const again = await run(["bash", "-e", "-c", named.run], {
    ...gh.env,
    CANCELLED_BY:
      "No check on this commit failed before this run was cancelled.",
  });
  expect(again.stdout.trim()).toBe(
    `::error title=What cancelled this run::${REPLACED}`,
  );
  expect(gh.calls().length).toBeGreaterThan(read);
});

test("a read GitHub refuses is a warning, never a failure of its own", async () => {
  const gh = fakeGh(RECORDED);
  const { stdout, code } = await run(["bun", "scripts/cancelled-by.ts"], {
    ...gh.env,
    FAKE_GH_FORBIDDEN: "1",
  });
  expect(code).toBe(0);
  expect(stdout).toStartWith(
    "::warning::Could not read which check cancelled this run:",
  );
});

type Step = {
  name?: string;
  if?: string;
  env?: Record<string, unknown>;
  run?: string;
};
const verifySteps = (
  Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as { jobs: { verify: { steps: Step[] } } }
).jobs.verify.steps;
const step = (name: string) => {
  const found = verifySteps.find((s) => s.name === name);
  if (!found?.run) throw new Error(`verify has no step "${name}"`);
  return found as Step & { run: string };
};

test("run 48799773761: `verify` says no job of its own failed, and names the newer run", async () => {
  const gh = fakeGh(RECORDED);
  const summary = join(gh.dir, "summary.md");
  writeFileSync(summary, "");
  const require = step("Require every check");
  // `needs` as that run's verify had them (its log): every job cancelled, `changes` too.
  const env = {
    ...gh.env,
    RESULTS: Array(19).fill("cancelled").join(" "),
    CHANGES: "cancelled",
    REPOSITORY,
    RUN_ID: RUN,
    RUN_ATTEMPT: "1",
    NAME_FAILURES: String(require.env?.NAME_FAILURES ?? ""),
    GITHUB_STEP_SUMMARY: summary,
  };
  const required = await run(["bash", "-c", require.run], env);
  expect(required.code).toBe(1);
  const errors = required.stdout
    .split("\n")
    .filter((line) => line.startsWith("::error::"));
  expect(errors).toEqual([
    '::error::No job of this run failed: something outside it cancelled it, named by the step "What cancelled this run".',
    "::error::Deciding what runs reported cancelled, so the skipped checks are not passes.",
  ]);

  const named = step("What cancelled this run");
  expect(named.if).toContain("cancelled");
  const cause = await run(["bash", "-e", "-c", named.run], {
    ...gh.env,
    HEAD_SHA: SHA,
  });
  expect(cause.stdout.trim()).toBe(
    `::error title=What cancelled this run::${REPLACED}`,
  );
});
