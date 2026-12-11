#!/usr/bin/env bun
/**
 * Start a bot-opened pull request's required checks.
 *
 * A pull request that a workflow opens or pushes to with GITHUB_TOKEN starts no `pull_request` or
 * `push` workflow: GitHub drops events its own token causes, so a run can't start another run. The
 * two exceptions are `workflow_dispatch` and `repository_dispatch`, which always start one
 * (https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
 * So a pull request the model lock refresh, the upstream upgrade, the release, the merge back, the
 * main images move or the main-red revert opens sat with no checks: its required checks never
 * reported, and it could not merge until someone pushed to it by hand (one sat for weeks).
 *
 * This dispatches, on the pull request's head branch, every workflow that reports a check the base
 * branch's rules require. A dispatched run's jobs report on the branch's head commit under their own
 * names, from GitHub Actions, which is what a required check matches: the same `verify` the
 * `pull_request` run would have reported. Which workflows those are is read, not listed: the rules
 * of the base branch name the checks, and the workflow files that run on `pull_request` and have a
 * job of that name report them. A workflow whose `workflow_dispatch` takes a `pull_request` input
 * is given the pull request's number (the release note check reads the description).
 *
 * Every workflow that opens or pushes to a pull request with GITHUB_TOKEN runs this after its push
 * (scripts/bot-pr-checks.test.ts holds every one of them to it). A required check no dispatchable
 * workflow reports fails this loudly rather than leaving the pull request waiting.
 *
 * Usage: `bun scripts/bot-pr-checks.ts <number or URL>`. Env: GH_TOKEN (actions: write,
 * pull-requests: read), GITHUB_REPOSITORY. `--dry-run` prints the plan.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GH } from "./gh";

export interface WorkflowFile {
  file: string;
  text: string;
}

export interface Dispatch {
  /** The workflow's file name, as `gh workflow run` takes it. */
  file: string;
  /** The required checks it reports. */
  checks: string[];
  /** Whether its `workflow_dispatch` takes the pull request's number. */
  pullRequestInput: boolean;
}

export interface Plan {
  dispatches: Dispatch[];
  /** Required checks no workflow can be dispatched to report, with why. */
  problems: string[];
}

interface Rule {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
}

/** The checks a branch's rules require (GET /repos/{repo}/rules/branches/{branch}). */
export function requiredChecks(rules: Rule[]): string[] {
  return [
    ...new Set(
      rules
        .filter((rule) => rule.type === "required_status_checks")
        .flatMap(
          (rule) =>
            rule.parameters?.required_status_checks?.map((c) => c.context) ??
            [],
        ),
    ),
  ];
}

type Triggers = Record<string, unknown>;

function triggers(on: unknown): Triggers {
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on))
    return Object.fromEntries(on.map((name) => [String(name), null]));
  return (on ?? {}) as Triggers;
}

/** Which workflows to dispatch so that every required check reports on the pull request. */
export function dispatchPlan(
  checks: string[],
  workflows: WorkflowFile[],
): Plan {
  const byFile = new Map<string, Dispatch>();
  const problems: string[] = [];
  const parsed = workflows.map(({ file, text }) => {
    const doc = (Bun.YAML.parse(text) ?? {}) as {
      on?: unknown;
      jobs?: Record<string, { name?: unknown }>;
    };
    return {
      file,
      on: triggers(doc.on),
      jobs: Object.entries(doc.jobs ?? {}).map(([key, job]) =>
        typeof job?.name === "string" ? job.name : key,
      ),
    };
  });
  for (const check of checks) {
    // A pull request's check comes from a workflow that runs on pull_request: publishing has a
    // `verify` of its own that no pull request runs.
    const reporters = parsed.filter(
      (w) => "pull_request" in w.on && w.jobs.includes(check),
    );
    if (!reporters.length) {
      problems.push(
        `No workflow that runs on pull_request has a job named "${check}".`,
      );
      continue;
    }
    for (const w of reporters) {
      if (!("workflow_dispatch" in w.on)) {
        problems.push(
          `${w.file} reports the required check "${check}" but has no workflow_dispatch trigger, so a bot's pull request can't start it.`,
        );
        continue;
      }
      const inputs = (w.on.workflow_dispatch as { inputs?: object } | null)
        ?.inputs;
      const entry = byFile.get(w.file) ?? {
        file: w.file,
        checks: [],
        pullRequestInput: !!inputs && "pull_request" in inputs,
      };
      entry.checks.push(check);
      byFile.set(w.file, entry);
    }
  }
  return {
    dispatches: [...byFile.values()].sort((a, b) =>
      a.file.localeCompare(b.file),
    ),
    problems,
  };
}

/** The repository's workflow files. */
export function readWorkflows(root = "."): WorkflowFile[] {
  const dir = join(root, ".github/workflows");
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
}

/** gh through scripts/gh.sh, which tries a 5xx, a rate limit or a dropped connection again. */
function gh(args: string[]): string {
  const result = Bun.spawnSync([...GH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode === 0) return result.stdout.toString().trim();
  const out = `${result.stdout.toString()}${result.stderr.toString()}`.trim();
  throw new Error(`gh ${args.join(" ")} failed: ${out}`);
}

/** The workflow files at a commit, read through the API. */
function workflowsAt(repository: string, sha: string): WorkflowFile[] {
  const listing = JSON.parse(
    gh(["api", `repos/${repository}/contents/.github/workflows?ref=${sha}`]),
  ) as { name: string; path: string; type: string }[];
  return listing
    .filter((f) => f.type === "file" && /\.ya?ml$/.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => ({
      file: f.name,
      text: Buffer.from(
        gh([
          "api",
          `repos/${repository}/contents/${f.path}?ref=${sha}`,
          "--jq",
          ".content",
        ]).replace(/\s/g, ""),
        "base64",
      ).toString("utf8"),
    }));
}

/**
 * Dispatch a pull request's required checks on its head branch. Returns the problems; an empty list
 * means every required check was started.
 */
export function startChecks(
  repository: string,
  pullRequest: string,
  opts: { dryRun?: boolean; root?: string } = {},
): string[] {
  const number = pullRequest.trim().match(/(\d+)\/?$/)?.[1];
  if (!number) return [`Not a pull request number or URL: ${pullRequest}`];
  const pull = JSON.parse(
    gh(["api", `repos/${repository}/pulls/${number}`]),
  ) as {
    state: string;
    base: { ref: string };
    head: { ref: string; sha: string; repo: { full_name: string } | null };
  };
  if (pull.head.repo?.full_name !== repository)
    return [`#${number}'s branch is not in ${repository}.`];
  const rules = JSON.parse(
    gh([
      "api",
      `repos/${repository}/rules/branches/${encodeURIComponent(pull.base.ref)}`,
    ]),
  ) as Rule[];
  const checks = requiredChecks(rules);
  // The workflows as the pull request's head has them: that is what a dispatch on it runs.
  const plan = dispatchPlan(
    checks,
    opts.root
      ? readWorkflows(opts.root)
      : workflowsAt(repository, pull.head.sha),
  );
  const problems = [...plan.problems];
  for (const d of plan.dispatches) {
    // One request ("Create a workflow dispatch event"); `gh workflow run` looks the workflow up first.
    const args = [
      "api",
      "-X",
      "POST",
      `repos/${repository}/actions/workflows/${d.file}/dispatches`,
      "-f",
      `ref=${pull.head.ref}`,
      ...(d.pullRequestInput ? ["-f", `inputs[pull_request]=${number}`] : []),
      "--silent",
    ];
    if (opts.dryRun) {
      console.log(`Would run: gh ${args.join(" ")}`);
      continue;
    }
    try {
      gh(args);
      console.log(
        `Started ${d.file} on ${pull.head.ref} (${pull.head.sha.slice(0, 9)}) for #${number}: ${d.checks.join(", ")}.`,
      );
    } catch (error) {
      problems.push(
        `${d.file} did not start on ${pull.head.ref}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
      );
    }
  }
  if (!checks.length)
    console.log(`${pull.base.ref} requires no checks: nothing to start.`);
  return problems;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const target = args.find((a) => !a.startsWith("--"));
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!target || !repository) {
    console.error(
      "Usage: bun scripts/bot-pr-checks.ts <number or URL> [--dry-run], with GITHUB_REPOSITORY set.",
    );
    process.exit(2);
  }
  const problems = startChecks(repository, target, { dryRun });
  for (const p of problems)
    console.log(
      `::error title=Bot pull request checks::${p} Its required checks did not start: run them by hand (gh workflow run <file> --ref <branch>).`,
    );
  process.exit(problems.length ? 1 : 0);
}
