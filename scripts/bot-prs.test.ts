import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A pull request a workflow pushes or opens with GITHUB_TOKEN starts no workflow: GitHub drops the
// events its own token causes, and the pull_request runs of a pull request it opens wait for a
// person to approve them (https://docs.github.com/en/actions/concepts/security/github_token).
// Dispatching the checks ran them, but a ruleset never counts a dispatched run: a merge with every
// dispatched check green was refused, 'Required status check "release freeze" is expected'
// (11 Dec 2026). So the release PR, the merge back, the main images move, the main-red revert and
// the model lock refresh sat until someone closed and reopened them. Each is now pushed and opened
// with the CopilotKit CI App's token, minted per run, whose events start workflows as a person's
// do. Its key is an environment secret (`ci-app`) that only those jobs name.

// It reads and parses every workflow file: about a second, well under this.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const workflowsDir = join(root, ".github/workflows");
// main's rules as GitHub returns them (GET /repos/{repo}/rules/branches/main).
const rules = JSON.parse(
  readFileSync(
    join(import.meta.dir, "bot-prs.fixtures/rules-main.json"),
    "utf8",
  ),
) as {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
}[];

/** The jobs that push or open a bot's pull request meant to merge, by workflow file. */
const BOT_PR_JOBS: Record<string, string[]> = {
  // The live check that this works (scripts/bot-pr-canary.ts): its pull request closes itself.
  "bot-pr-canary.yml": ["canary"],
  "main-red-revert.yml": ["revert"],
  "publish-release.yml": ["main-images", "merge-back"],
  "release.yml": ["create"],
  "timings-refresh.yml": ["refresh"],
};
/**
 * Jobs that name ci-app without opening a pull request, with why. `release refs` tags a release
 * published from its release branch while main stays open: once main's workflows have moved on since
 * the branch was cut, the workflow's token is refused the tag, and the App's token, with the
 * workflows permission, makes it (scripts/release-refs.ts). It runs on a push, never a pull request.
 */
const REF_JOBS: Record<string, string[]> = {
  "publish-release.yml": ["refs"],
};
/**
 * Jobs that open a pull request without the CI App, with why. The upstream upgrade runs in a
 * downstream copy of OpenBot, which has its own upgrade App and never this repository's key.
 */
const OTHER_PR_JOBS: Record<string, string[]> = {
  "upstream-upgrade.yml": ["publish"],
};

const APP_ACTION =
  "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc";
const expr = (inner: string) => ["$", `{{ ${inner} }}`].join("");

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}
interface Job {
  name?: string;
  environment?: string | { name?: string };
  env?: Record<string, unknown>;
  steps?: Step[];
}
interface Workflow {
  file: string;
  on: Record<string, unknown>;
  env?: Record<string, unknown>;
  jobs: Record<string, Job>;
}

function workflows(): Workflow[] {
  return readdirSync(workflowsDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((file) => {
      const doc = (Bun.YAML.parse(
        readFileSync(join(workflowsDir, file), "utf8"),
      ) ?? {}) as {
        on?: unknown;
        env?: Record<string, unknown>;
        jobs?: Record<string, Job>;
      };
      const on =
        typeof doc.on === "string"
          ? { [doc.on]: null }
          : Array.isArray(doc.on)
            ? Object.fromEntries(doc.on.map((e) => [String(e), null]))
            : ((doc.on ?? {}) as Record<string, unknown>);
      return { file, on, env: doc.env, jobs: doc.jobs ?? {} };
    });
}

const environmentOf = (job: Job) =>
  typeof job.environment === "string" ? job.environment : job.environment?.name;

/** The scripts that open a pull request, run by a workflow step. */
const PR_SCRIPTS = ["main-red-revert.ts", "bot-pr-canary.ts"];

/** A step that opens or pushes a pull request: gh's pr create, create-pull-request, or a script. */
const opensPr = (step: Step) =>
  /gh(\.sh)? pr create|main-red-revert\.ts --phase act|bot-pr-canary\.ts/.test(
    step.run ?? "",
  ) || (step.uses ?? "").startsWith("peter-evans/create-pull-request@");

const listed = (table: Record<string, string[]>) =>
  Object.entries(table)
    .flatMap(([file, jobs]) => jobs.map((j) => `${file}:${j}`))
    .sort();

describe("a bot's pull request starts main's required checks", () => {
  test("every check main requires is reported by a workflow a pull request starts", () => {
    const checks = [
      ...new Set(
        rules
          .filter((r) => r.type === "required_status_checks")
          .flatMap(
            (r) =>
              r.parameters?.required_status_checks?.map((c) => c.context) ?? [],
          ),
      ),
    ];
    expect(checks).toContain("release freeze");
    const unreported = checks.filter(
      (check) =>
        !workflows().some(
          (w) =>
            ("pull_request" in w.on || "pull_request_target" in w.on) &&
            Object.entries(w.jobs).some(
              ([id, job]) => (job.name ?? id) === check,
            ),
        ),
    );
    expect(unreported).toEqual([]);
  });

  test("every job that opens a bot's pull request does it with the CI App's token", () => {
    const opening: string[] = [];
    const wrong: string[] = [];
    for (const w of workflows())
      for (const [id, job] of Object.entries(w.jobs)) {
        const steps = job.steps ?? [];
        const openers = steps.filter(opensPr);
        if (!openers.length) continue;
        const where = `${w.file}:${id}`;
        opening.push(where);
        if (OTHER_PR_JOBS[w.file]?.includes(id)) continue;
        if (environmentOf(job) !== "ci-app")
          wrong.push(`${where} does not name ci-app`);
        const mint = steps.find((s) => s.uses?.startsWith(APP_ACTION));
        if (!mint?.id) {
          wrong.push(`${where} mints no CI App token`);
          continue;
        }
        expect(mint.with?.["client-id"]).toBe(expr("vars.CI_APP_CLIENT_ID"));
        expect(mint.with?.["private-key"]).toBe(
          expr("secrets.CI_APP_PRIVATE_KEY"),
        );
        const token = expr(`steps.${mint.id}.outputs.token`);
        for (const step of openers) {
          const uses = [
            step.with?.token,
            step.env?.GH_TOKEN,
            step.env?.BOT_PR_TOKEN,
          ];
          if (!uses.includes(token))
            wrong.push(
              `${where} opens its pull request without the App's token`,
            );
        }
      }
    expect(wrong).toEqual([]);
    expect(opening.sort()).toEqual(
      [...listed(BOT_PR_JOBS), ...listed(OTHER_PR_JOBS)].sort(),
    );
    // A script that opens one is run only by the steps above, which hand it the App's token.
    const opening_scripts = readdirSync(join(root, "scripts")).filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        /gh(\.sh)? pr create|"pr",\s*"create"/.test(
          readFileSync(join(root, "scripts", file), "utf8"),
        ),
    );
    expect(opening_scripts.sort()).toEqual([...PR_SCRIPTS].sort());
  });

  // The App can push to any branch here, workflow files included. Its key reaches only the step
  // that mints a token, in the jobs above, which never run a pull request's own code.
  test("only those jobs name ci-app, and only their minting step reads the key", () => {
    const named: string[] = [];
    const wrong: string[] = [];
    for (const w of workflows()) {
      if (JSON.stringify(w.env ?? {}).includes("CI_APP_PRIVATE_KEY"))
        wrong.push(`${w.file}: workflow env`);
      let names = false;
      for (const [id, job] of Object.entries(w.jobs)) {
        const where = `${w.file}:${id}`;
        if (environmentOf(job) === "ci-app") {
          named.push(where);
          names = true;
        }
        if (JSON.stringify(job.env ?? {}).includes("CI_APP_PRIVATE_KEY"))
          wrong.push(`${where}: job env`);
        for (const step of job.steps ?? []) {
          if (!JSON.stringify(step).includes("CI_APP_PRIVATE_KEY")) continue;
          if (environmentOf(job) !== "ci-app")
            wrong.push(`${where} reads the key outside ci-app`);
          // The secrets preflight is told only whether the key is set, never the key.
          if (
            step.uses === "$/.github/actions/secrets-preflight" &&
            Object.values(step.env ?? {}).every((value) =>
              /^\$\{\{ secrets\.\w+ != '' \}\}$/.test(String(value)),
            )
          )
            continue;
          if (
            !step.uses?.startsWith(APP_ACTION) ||
            step.with?.["private-key"] !== expr("secrets.CI_APP_PRIVATE_KEY") ||
            step.env
          )
            wrong.push(
              `${where}: the key outside the minting step's private-key`,
            );
        }
      }
      if (names)
        for (const event of Object.keys(w.on))
          if (/^(pull_request|issue_comment|discussion)/.test(event))
            wrong.push(
              `${w.file} runs on ${event}, so a pull request could reach the key`,
            );
    }
    expect(wrong).toEqual([]);
    expect(named.sort()).toEqual(
      [...listed(BOT_PR_JOBS), ...listed(REF_JOBS)].sort(),
    );
  });
});
