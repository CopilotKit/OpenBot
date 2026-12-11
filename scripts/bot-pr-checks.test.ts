import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  dispatchPlan,
  readWorkflows,
  requiredChecks,
} from "./bot-pr-checks.ts";

// A pull request a workflow opens with GITHUB_TOKEN starts no pull_request workflow, so its
// required checks never report unless the workflow dispatches them (scripts/bot-pr-checks.ts).
// The model lock refresh sat for weeks that way.

// It reads every workflow file and parses it: about a second, well under this.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
// main's rules as GitHub returns them (GET /repos/{repo}/rules/branches/main).
const rules = JSON.parse(
  readFileSync(
    join(import.meta.dir, "bot-pr-checks.fixtures/rules-main.json"),
    "utf8",
  ),
);

describe("a bot's pull request gets main's required checks", () => {
  test("every check main requires is reported by a workflow a bot can dispatch", () => {
    const checks = requiredChecks(rules);
    expect(checks.length).toBeGreaterThan(0);
    const plan = dispatchPlan(checks, readWorkflows(root));
    expect(plan.problems).toEqual([]);
    expect(plan.dispatches.flatMap((d) => d.checks).sort()).toEqual(
      [...checks].sort(),
    );
    // The release note and release freeze checks read the pull request itself, so they are told
    // which one; the freeze check is required with nobody able to bypass it.
    expect(checks).toContain("release freeze");
    for (const d of plan.dispatches)
      if (
        d.checks.includes("release note") ||
        d.checks.includes("release freeze")
      )
        expect(d.pullRequestInput).toBe(true);
  });

  test("a required check without workflow_dispatch is named, not skipped", () => {
    const plan = dispatchPlan(
      ["verify"],
      [
        {
          file: "ci.yml",
          text: "on:\n  pull_request:\njobs:\n  verify:\n    name: verify\n    runs-on: x\n",
        },
      ],
    );
    expect(plan.dispatches).toEqual([]);
    expect(plan.problems).toHaveLength(1);
  });

  test("every workflow and script that opens a pull request starts its checks", () => {
    const opensPr =
      // gh itself, or through scripts/gh.sh (its retries).
      /gh(\.sh)? pr create|peter-evans\/create-pull-request|"pr",\s*"create"/;
    const missing: string[] = [];
    for (const { file, text } of readWorkflows(root)) {
      if (!opensPr.test(text)) continue;
      if (!text.includes("scripts/bot-pr-checks.ts"))
        missing.push(`.github/workflows/${file}`);
      else if (!/actions: write/.test(text))
        missing.push(`.github/workflows/${file} (no actions: write)`);
    }
    const scripts = join(root, "scripts");
    for (const file of readdirSync(scripts)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      if (file === "bot-pr-checks.ts") continue;
      const text = readFileSync(join(scripts, file), "utf8");
      if (opensPr.test(text) && !text.includes("./bot-pr-checks"))
        missing.push(`scripts/${file}`);
    }
    expect(missing).toEqual([]);
  });
});
