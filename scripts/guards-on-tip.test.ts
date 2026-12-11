/**
 * Guards on main's tip (scripts/guards-on-tip.ts, guards.yml, guards-sweep.yml): which tests are
 * guards, which open pull requests a push to main sends back through them, and the workflows that do
 * it. The pull requests' files are GitHub's own (GET /repos/CopilotKit/OpenBot/pulls/N/files, read 11
 * December 2026): #3476 tightened the runner and test-timeout guards and merged after #3482 added a
 * workflow and a test file they reject; neither run had seen the other, and main went red.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { guards, isGuard, type OpenPull, sweepTargets } from "./guards-on-tip";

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
const open = (number: number, changed: string[]): OpenPull => ({
  number,
  headRefName: `branch-${number}`,
  isCrossRepository: false,
  isDraft: false,
  files: changed,
  truncated: false,
  addsGuards: [],
});

const { tests, paths, testsOf } = guards(ROOT);

describe("the guards are found, not listed", () => {
  test("every guard that turned main red on 11 December 2026 is one", () => {
    for (const guard of [
      "scripts/browser-teardown.test.ts",
      "scripts/test-timeouts.test.ts",
      "scripts/ci-runners.test.ts",
      "scripts/playwright-apt.test.ts",
      "scripts/public-text.test.ts",
      "scripts/shell-parse.test.ts",
    ])
      expect(tests).toContain(guard);
  });
  test("the whole CI-of-CI set is in, and the modules a guard's rule lives in count as guards", () => {
    expect(tests).toContain("scripts/ci-of-ci.test.ts");
    expect(tests).toContain("scripts/required-checks.test.ts");
    expect(paths.has("scripts/browser-teardown.ts")).toBe(true);
    expect(paths.has("scripts/test-timeouts.ts")).toBe(true);
  });
  test("a new test that walks the tree is a guard the day it lands; one that reads its own module is not", () => {
    const none = () => undefined;
    expect(
      isGuard(
        "scripts/new-rule.test.ts",
        'for (const f of readdirSync(join(ROOT, ".github/workflows"))) {}',
        none,
      ),
    ).toBe(true);
    expect(
      isGuard(
        "scripts/new-rule.test.ts",
        'import { rule } from "./new-rule";',
        (path) =>
          path === "scripts/new-rule.ts"
            ? 'git(["ls-files"]).split("\\n")'
            : undefined,
      ),
    ).toBe(true);
    expect(
      isGuard(
        "scripts/plain.test.ts",
        'import { add } from "./plain"; expect(add(1, 2)).toBe(3);',
        () => "export const add = (a, b) => a + b;",
      ),
    ).toBe(false);
    // Naming a tool is not running it: a guard on how CI calls `docker pull` stays a guard; a test
    // that starts docker is left to CI's own suite (backend's ci-downloads guard, 11 December 2026).
    expect(
      isGuard(
        "scripts/pulls.test.ts",
        'git(["ls-files"]); const why = "`docker pull` through scripts/pull-image.sh";',
        none,
      ),
    ).toBe(true);
    // Nor is showing one: a guard whose examples spawn docker inside a quoted string.
    expect(
      isGuard(
        "scripts/spawns.test.ts",
        `git(["ls-files"]); check('Bun.spawnSync(["docker", "run", image]);');`,
        none,
      ),
    ).toBe(true);
    expect(
      isGuard(
        "scripts/compose.test.ts",
        'git(["ls-files"]); Bun.spawnSync([\n  "docker",\n  "compose", "config"]);',
        none,
      ),
    ).toBe(false);
    expect(
      isGuard(
        "scripts/thing.live.test.ts",
        "readdirSync(ROOT)",
        () => undefined,
      ),
    ).toBe(false);
  });
});

describe("which open pull requests a push to main sends back through the guards", () => {
  test("#3476 is run again, on every guard, when #3482 lands (it adds a test file the CI-of-CI set reads)", () => {
    const targets = sweepTargets(
      files(3482),
      [open(3476, files(3476)), open(1, ["app/src/routes/settings.tsx"])],
      testsOf,
    );
    expect(targets.map((t) => [t.pull.number, t.only])).toEqual([
      [3476, undefined],
      [1, undefined],
    ]);
  });
  test("after a product push, #3476 runs again on just its own guards, and product pull requests not at all", () => {
    const targets = sweepTargets(
      ["app/src/routes/home.tsx"],
      [open(3476, files(3476)), open(1, ["app/src/routes/settings.tsx"])],
      testsOf,
    );
    expect(targets.map((t) => t.pull.number)).toEqual([3476]);
    expect(targets[0]?.only).toEqual(
      expect.arrayContaining([
        "scripts/ci-runners.test.ts",
        "scripts/test-timeouts.test.ts",
      ]),
    );
    expect(targets[0]?.only?.length).toBeLessThan(tests.length);
  });
  test("a change to a guard's module runs the guards that import it", () => {
    const [target] = sweepTargets(
      ["README.md"],
      [open(1, ["scripts/browser-teardown.ts"])],
      testsOf,
    );
    expect(target?.only).toEqual(["scripts/browser-teardown.test.ts"]);
  });
  test("a product push and product pull requests start nothing", () => {
    expect(
      sweepTargets(
        ["app/src/routes/home.tsx"],
        [open(1, ["app/src/routes/settings.tsx"])],
        testsOf,
      ),
    ).toEqual([]);
  });
  test("drafts and forks are left alone; one too big to read whole runs every guard; a new guard runs", () => {
    const draft = { ...open(1, files(3476)), isDraft: true };
    const fork = { ...open(2, files(3476)), isCrossRepository: true };
    const big = { ...open(3, ["app/src/a.tsx"]), truncated: true };
    const added = {
      ...open(4, ["scripts/new.test.ts"]),
      addsGuards: ["scripts/new.test.ts"],
    };
    expect(
      sweepTargets(["app/src/x.tsx"], [draft, fork, big, added], testsOf).map(
        (t) => [t.pull.number, t.only],
      ),
    ).toEqual([
      [3, undefined],
      [4, ["scripts/new.test.ts"]],
    ]);
  });
});

type Job = {
  name?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps: { uses?: string; with?: Record<string, unknown>; run?: string }[];
};
type Workflow = {
  on: Record<string, { types?: string[]; branches?: string[] } | null>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean | string };
  jobs: Record<string, Job>;
};
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
  ) as Workflow;

describe("guards.yml and guards-sweep.yml", () => {
  const guardsWf = workflow("guards.yml");
  const sweepWf = workflow("guards-sweep.yml");
  test("the guards run on every pull request and on a dispatch, and are a required check", () => {
    expect(guardsWf.on.pull_request?.types).toEqual(
      expect.arrayContaining(["opened", "synchronize", "reopened"]),
    );
    expect(Object.keys(guardsWf.on)).toContain("workflow_dispatch");
    const required = (
      JSON.parse(
        readFileSync(join(ROOT, ".github/required-checks.json"), "utf8"),
      ) as { checks: { context: string; workflow: string; job: string }[] }
    ).checks;
    expect(required).toContainEqual(
      expect.objectContaining({
        context: "guards on main's tip",
        workflow: "guards.yml",
        job: "guards",
      }),
    );
    expect(guardsWf.jobs.guards?.name).toBe("guards on main's tip");
  });
  test("they run on the pull request merged onto main's tip, and a newer run ends an older one", () => {
    const steps = guardsWf.jobs.guards?.steps ?? [];
    const run = steps.map((s) => s.run ?? "").join("\n");
    expect(run).toContain("git fetch --quiet --filter=blob:none origin main");
    expect(run).toMatch(/merge --quiet --no-edit "\$tip"/);
    expect(run).toContain("bun scripts/guards-on-tip.ts run");
    expect(String(guardsWf.concurrency["cancel-in-progress"])).toContain(
      "github.ref != 'refs/heads/main'",
    );
  });
  test("the sweep runs on every push to main, with only what dispatching needs", () => {
    expect(sweepWf.on.push?.branches).toEqual(["main"]);
    expect(sweepWf.permissions).toEqual({ contents: "read" });
    expect(sweepWf.jobs.sweep?.permissions).toEqual({
      contents: "read",
      actions: "write",
      "pull-requests": "read",
    });
    expect(guardsWf.permissions).toEqual({ contents: "read" });
    expect(guardsWf.jobs.guards?.permissions).toBeUndefined();
  });
  test("both run on Depot, by label, never a variable or a self-hosted pool", () => {
    for (const job of [guardsWf.jobs.guards, sweepWf.jobs.sweep]) {
      expect(job?.["runs-on"]).toContain("depot-ubuntu-24.04-4");
      expect(job?.["runs-on"]).not.toMatch(/vars\.|openbot-/);
      expect(job?.["timeout-minutes"]).toBeGreaterThan(0);
    }
  });
});
