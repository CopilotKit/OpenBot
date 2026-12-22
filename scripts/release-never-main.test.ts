/**
 * EVERY RELEASE COMES FROM ITS RELEASE BRANCH, AND NOTHING FREEZES MAIN.
 *
 * WHY (18 Dec 2026). A stable release was cut from main, its release PR merged into main, and from
 * the cut until it was Latest main was frozen, here and in the repositories released with it. David:
 * "We need this to come from a release branch, never ever from main. We take everything from main
 * after it's green and I give the go, and we cut the branch from there, and that's what we release
 * from." And: "I never agreed for a main freeze." This is the way trunk-based development's "branch
 * for release", Microsoft's Release Flow and Chromium's release branches work: cut the branch from
 * trunk, fix on trunk first and cherry-pick, release from the branch, and trunk never stops.
 *
 * So, read from the files the release runs:
 * - no workflow or script switches a freeze on, or makes a freeze marker;
 * - Create release PR opens every release PR into the release branch prepare names, never main;
 * - Publish release refuses a release PR merged into main;
 * - the one-command cut never merges a release PR into main (scripts/release-cut.test.ts runs it).
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classify, type Pull } from "./release-classify";
import { releaseBranch } from "./release-version";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const workflowsDir = join(root, ".github/workflows");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
};
type Workflow = { jobs?: Record<string, { steps?: Step[] }> };

const workflowFiles = readdirSync(workflowsDir).filter((f) =>
  /\.ya?ml$/.test(f),
);
const scriptFiles = readdirSync(join(root, "scripts")).filter(
  (f) => /\.(ts|sh)$/.test(f) && !/\.test\.ts$|\.fixture\.ts$/.test(f),
);

/** What switching the freeze on looks like, in a workflow step or a script. */
const FREEZES = [
  /release-freeze\.ts"?\s+on\b/,
  /release-freeze\.yml[^\n]*(\\\n[^\n]*)*-f\s+action=on\b/,
  /refs\/heads\/release-freeze\//,
];

describe("nothing freezes main", () => {
  test("no workflow step, and no script, switches a freeze on or makes its marker", () => {
    const found: string[] = [];
    for (const file of workflowFiles) {
      const text = readFileSync(join(workflowsDir, file), "utf8");
      for (const pattern of FREEZES)
        if (pattern.test(text))
          found.push(`.github/workflows/${file}: ${pattern}`);
    }
    for (const file of scriptFiles) {
      const text = readFileSync(join(root, "scripts", file), "utf8");
      for (const pattern of FREEZES)
        if (pattern.test(text)) found.push(`scripts/${file}: ${pattern}`);
    }
    expect(found).toEqual([]);
  });

  test("Release freeze offers no `on` to dispatch", () => {
    const text = readFileSync(join(workflowsDir, "release-freeze.yml"), "utf8");
    expect(text).not.toMatch(/options:[^\n]*"on"/);
  });
});

describe("every release PR goes into its release branch", () => {
  test("Create release PR opens it into the branch prepare names, and cuts or updates that branch first", () => {
    const release = Bun.YAML.parse(
      readFileSync(join(workflowsDir, "release.yml"), "utf8"),
    ) as Workflow;
    const steps = release.jobs?.create?.steps ?? [];
    const open = steps.find((step) =>
      step.uses?.startsWith("peter-evans/create-pull-request@"),
    );
    expect(open?.with?.base).toBe(
      ["$", "{{ steps.prepare.outputs.base }}"].join(""),
    );
    const names = steps.map((step) => step.name);
    const opened = names.indexOf(open?.name);
    for (const first of [
      "Cut the release branch",
      "Bring main into the release branch",
    ]) {
      expect(names.indexOf(first)).toBeGreaterThanOrEqual(0);
      expect(names.indexOf(first)).toBeLessThan(opened);
    }
    // A stable release's branch is cut too, not only a candidate's: its step runs whenever prepare
    // names a new branch, which it does for every kind run from main.
    const cut = steps.find((step) => step.name === "Cut the release branch") as
      | (Step & { if?: string })
      | undefined;
    expect(cut?.if).not.toMatch(/kind/);
    // No workflow opens a release PR with any other base.
    for (const file of workflowFiles) {
      const doc = Bun.YAML.parse(
        readFileSync(join(workflowsDir, file), "utf8"),
      ) as Workflow;
      for (const job of Object.values(doc.jobs ?? {}))
        for (const step of job.steps ?? [])
          if (
            step.uses?.startsWith("peter-evans/create-pull-request@") &&
            String(step.with?.branch ?? "").startsWith("release/publish/")
          )
            expect(step.with?.base).not.toBe("main");
    }
  });

  test("the branch a version names is release/X.Y, for a stable release as for a candidate", () => {
    expect(releaseBranch("1.3.0")).toBe("release/1.3");
    expect(releaseBranch("1.3.1")).toBe("release/1.3");
    expect(releaseBranch("1.4.0-rc.1")).toBe("release/1.4");
  });

  test("Publish release refuses a release PR merged into main, and publishes one merged into its branch", () => {
    const pr = (base: string): Pull[] => [
      {
        base: { ref: base },
        head: {
          ref: "release/publish/v1.3.0",
          repo: { full_name: "CopilotKit/OpenBot" },
        },
        merged_at: "2026-12-19T06:30:00Z",
        merge_commit_sha: "a".repeat(40),
        labels: [{ name: "release" }],
      },
    ];
    const at = (branch: string) => ({
      repository: "CopilotKit/OpenBot",
      branch,
      sha: "a".repeat(40),
    });
    expect(classify(pr("main"), at("main")).release).toBe("refused");
    expect(classify(pr("release/1.3"), at("release/1.3"))).toEqual({
      release: true,
      version: "v1.3.0",
      prerelease: false,
      finalFromCandidate: true,
    });
  });
});
