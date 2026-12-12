/**
 * A step that runs after something failed runs a file of this repository only when the checkout
 * that brings it happened.
 *
 * A job can die before its checkout: a service container's image that can't be pulled (GitHub's
 * registry answering 429), the runner failing to set up, or the checkout itself failing. Its
 * `if: failure()` and `if: always()` steps still run, and one that runs `bash .github/scripts/x.sh`
 * then exits 127 on a file that isn't there, adding a second, misleading red to the job's real one.
 *
 * So every step whose `if:` can let it run after a failure (failure(), always(), cancelled() or
 * !cancelled()), and that runs a file of this repository or a `bun run` / `bun test` of it, also
 * requires `hashFiles('<a file it runs>') != ''`: GitHub's hashFiles is empty when no file matches,
 * so without the checkout the step is skipped and the job shows only the failure that stopped it.
 * The file named must exist, so a rename can't leave a guard on a path nothing checks out.
 *
 * A local composite action's own steps are left out: they run only once the action, which comes
 * from the checkout, has started.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

// It reads every workflow (scripts/test-timeouts.ts): bun's 5 s default is too close.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const directory = join(root, ".github/workflows");

/** A condition that lets the step run after an earlier step failed. */
const AFTER_FAILURE = /\b(failure|always|cancelled)\s*\(\s*\)/;
/** A path in a `run:` that may be a file of this repository. */
const PATH =
  /(?:\.\/)?((?:[\w.-]+\/)+[\w.-]+\.(?:sh|bash|ts|mts|js|mjs|cjs|py))\b/g;
/** Running the repository's own package scripts or tests. */
const PACKAGE = /\bbun\s+(run|test)\b/;
const GUARD = /hashFiles\(\s*'([^']+)'\s*\)\s*!=\s*''/;

type Step = {
  if?: unknown;
  run?: unknown;
  uses?: unknown;
  "working-directory"?: unknown;
};
type Job = {
  steps?: Step[];
  defaults?: { run?: { "working-directory"?: unknown } };
};

function repoFiles(run: string, workingDirectory: string): string[] {
  const found: string[] = [];
  for (const [, path] of run.matchAll(PATH)) {
    const file = normalize(join(workingDirectory, path));
    if (!file.startsWith("..") && existsSync(join(root, file)))
      found.push(file);
  }
  return found;
}

/** Every step that can run after a failure and runs something of this repository. */
function afterFailureSteps() {
  const steps: {
    where: string;
    condition: string;
    files: string[];
    workingDirectory: string;
  }[] = [];
  for (const name of readdirSync(directory).filter((f) => /\.ya?ml$/.test(f))) {
    const workflow = Bun.YAML.parse(
      readFileSync(join(directory, name), "utf8"),
    ) as {
      jobs?: Record<string, Job>;
    };
    for (const [jobName, job] of Object.entries(workflow?.jobs ?? {})) {
      (job.steps ?? []).forEach((step, index) => {
        const condition = String(step.if ?? "");
        if (!AFTER_FAILURE.test(condition)) return;
        const workingDirectory = String(
          step["working-directory"] ??
            job.defaults?.run?.["working-directory"] ??
            ".",
        );
        const run = typeof step.run === "string" ? step.run : "";
        const local =
          typeof step.uses === "string" && step.uses.startsWith("./")
            ? [normalize(step.uses)]
            : [];
        const files = [...local, ...repoFiles(run, workingDirectory)];
        if (files.length === 0 && !PACKAGE.test(run)) return;
        steps.push({
          where: `${name} ${jobName} step ${index + 1}`,
          condition,
          files,
          workingDirectory,
        });
      });
    }
  }
  return steps;
}

test("the rule finds a step that runs a repository script after a failure", () => {
  const step = afterFailureSteps().find(
    (s) =>
      s.where.startsWith("ci.yml verify ") &&
      s.files.includes("scripts/cancelled-by.ts"),
  );
  expect(step).toBeDefined();
});

test("every step run after a failure runs a file of this repository only once it is checked out", () => {
  const unguarded: string[] = [];
  for (const step of afterFailureSteps()) {
    const named = step.condition.match(GUARD)?.[1];
    if (!named) {
      unguarded.push(`${step.where}: if: ${step.condition}`);
      continue;
    }
    // The file it names exists, so the guard is true whenever the checkout happened.
    if (!existsSync(join(root, named)))
      unguarded.push(`${step.where}: hashFiles('${named}') names no file`);
  }
  expect(unguarded).toEqual([]);
});
