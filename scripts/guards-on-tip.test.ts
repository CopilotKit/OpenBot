/**
 * Guards on main's tip (scripts/guards-on-tip.ts, guards.yml, guards-sweep.yml): which tests are
 * guards, which open pull requests a push to main sends back through them, and the workflows that do
 * it. The pull requests' files are GitHub's own (GET /repos/CopilotKit/OpenBot/pulls/N/files, read 11
 * December 2026): #3476 tightened the runner and test-timeout guards and merged after #3482 added a
 * workflow and a test file they reject; neither run had seen the other, and main went red.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBunOutput } from "./flaky-tests";
import {
  guards,
  isGuard,
  mustRun,
  needsSetup,
  type OpenPull,
  relayed,
  sweepTargets,
} from "./guards-on-tip";

// It starts real processes (git, to find the guards; scripts/test-timeouts.ts): 15 s, not bun's 5 s.
setDefaultTimeout(15_000);

describe("the guards' run, read by the flaky-test wrapper", () => {
  test("names each test from the repository's root, and gives one set of counts for every slice", async () => {
    // Real `bun test` output of two slices of a package that is not the root, as on GitHub Actions
    // (each file's header a log group), as the guards' run passes it on to scripts/flaky-tests.ts.
    const dir = mkdtempSync(join(tmpdir(), "guards-relay-"));
    try {
      writeFileSync(join(dir, "package.json"), "{}");
      writeFileSync(
        join(dir, "a.test.ts"),
        'import { test, expect } from "bun:test";\ntest("holds", () => expect(1).toBe(1));\n',
      );
      writeFileSync(
        join(dir, "b.test.ts"),
        'import { test, expect } from "bun:test";\ntest("breaks", () => expect(1).toBe(2));\n',
      );
      const slice = async (file: string) => {
        const proc = Bun.spawn(["bun", "test", `./${file}`], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            CLAUDECODE: "",
            AI_AGENT: "",
            AGENT: "",
            GITHUB_ACTIONS: "true",
          },
        });
        const [out, err] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return relayed("desktop", `${out}${err}`);
      };
      const one = await slice("a.test.ts");
      const two = await slice("b.test.ts");
      const run = parseBunOutput(
        `${one.text}\n${two.text}\n 1 pass\n 1 fail\n`,
      );
      expect(run.tests.map((t) => [t.file, t.name, t.status])).toEqual([
        ["desktop/a.test.ts", "holds", "pass"],
        ["desktop/b.test.ts", "breaks", "fail"],
      ]);
      expect([one.counts, two.counts]).toEqual([
        { pass: 1, fail: 0 },
        { pass: 0, fail: 1 },
      ]);
      // One set of counts for the run, as the wrapper reads one.
      expect(run.counts).toEqual({ pass: 1, fail: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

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

describe("every test of CI's own code runs on main's tip", () => {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "--", "*.test.ts", "*.test.tsx"],
    {
      cwd: ROOT,
    },
  )
    .stdout.toString()
    .split("\n")
    .filter(Boolean);
  const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
  const live = (file: string) => /\.live\.test\.|-live\.test\./.test(file);
  test("every test under scripts/, at any depth, is a guard", () => {
    const missing = listed.filter(
      (file) =>
        file.startsWith("scripts/") && !live(file) && !tests.includes(file),
    );
    expect(missing).toEqual([]);
  });
  // Found here on its own, from git and the code (its comments left out), not from the rule it
  // checks: any test whose code names a path into .github/ or the repository's scripts/ runs here,
  // or needs what only CI's suite gives it (a browser, helm, docker, a database).
  test("every other test that reads .github/ or scripts/ is a guard, unless it needs more than bun", () => {
    const names = (file: string, source: string) => {
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      if (/\.github\/|["'`]\.github["'`]|["'`]scripts[/"'`]/.test(code))
        return true;
      // A relative path that climbs to the repository's root, then into scripts/.
      for (const [, up] of code.matchAll(/["'`]((?:\.\.\/)+)scripts\//g))
        if ((up as string).length / 3 === file.split("/").length - 1)
          return true;
      return false;
    };
    const missing = listed.filter((file) => {
      if (file.startsWith("scripts/") || live(file) || tests.includes(file))
        return false;
      const source = read(file);
      if (!names(file, source)) return false;
      return !(/\.browser\.test\./.test(file) || needsSetup(source));
    });
    expect(missing).toEqual([]);
  });
  test("a new one is a guard the day it lands, wherever it is", () => {
    expect(mustRun("scripts/release/new.test.ts", "expect(1).toBe(1);")).toBe(
      true,
    );
    expect(
      mustRun(
        "app/tests/new.test.ts",
        'readFileSync(join(ROOT, ".github/workflows/ci.yml"))',
      ),
    ).toBe(true);
    expect(
      mustRun("app/tests/new.test.ts", 'import { x } from "../../scripts/x";'),
    ).toBe(true);
    expect(
      mustRun("app/tests/new.test.ts", 'import { x } from "../src/x";'),
    ).toBe(false);
    expect(
      mustRun("app/tests/x.browser.test.ts", 'readFileSync(".github/x")'),
    ).toBe(false);
  });
  // 11 December 2026: #3540's new import in a fetched script broke the backend's checks, and this
  // test, which would have said so, was not in the run that let it merge.
  test("the test of what other repositories fetch is one", () => {
    expect(tests).toContain("scripts/fetched-by-other-repos.test.ts");
  });
});

describe("which open pull requests a push to main sends back through the guards", () => {
  test("#3476 is run again, on every guard, when #3482 lands (it adds a test file the CI-of-CI set reads)", () => {
    const targets = sweepTargets(
      files(3482),
      [open(3476, files(3476)), open(1, ["app/src/routes/settings.tsx"])],
      testsOf,
    );
    expect(targets.map((t) => t.pull.number)).toEqual([3476, 1]);
  });
  test("a push that changes a file the guards read without importing it runs every open pull request again", () => {
    const targets = sweepTargets(
      [".github/fetched-by-other-repos.json"],
      [
        open(3540, ["scripts/release-freeze.ts"]),
        open(1, ["app/src/routes/settings.tsx"]),
      ],
      testsOf,
    );
    expect(targets.map((t) => t.pull.number)).toEqual([3540, 1]);
  });
  test("after a product push, the pull requests that change CI's files run again, and product ones not at all", () => {
    const targets = sweepTargets(
      ["app/src/routes/home.tsx"],
      [
        open(3476, files(3476)),
        open(3540, ["scripts/release-freeze.ts"]),
        open(1, ["app/src/routes/settings.tsx"]),
      ],
      testsOf,
    );
    expect(targets.map((t) => t.pull.number)).toEqual([3476, 3540]);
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
        (t) => t.pull.number,
      ),
    ).toEqual([3, 4]);
  });
});

type Job = {
  name?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps: {
    name?: string;
    uses?: string;
    with?: Record<string, unknown>;
    run?: string;
    "working-directory"?: string;
  }[];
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
  test("the guards install frozen Desktop dependencies immediately after the root install", () => {
    const steps = guardsWf.jobs.guards?.steps ?? [];
    const command = "timeout 5m bun install --frozen-lockfile --ignore-scripts";
    const root = steps.findIndex(
      (step) => step.run === command && !step["working-directory"],
    );
    const guards = steps.findIndex((step) =>
      step.run?.includes("guards-on-tip.ts run"),
    );
    expect(root).toBeGreaterThanOrEqual(0);
    expect(guards).toBeGreaterThan(root + 1);
    expect(steps[root + 1]).toMatchObject({
      name: "Desktop packages for the desktop-only guard",
      "working-directory": "desktop",
      run: command,
    });
  });
  test("they run on the pull request merged onto main's tip, and a newer push ends an older one", () => {
    const steps = guardsWf.jobs.guards?.steps ?? [];
    const run = steps.map((s) => s.run ?? "").join("\n");
    // Onto the pull request's own base, main for one into main (scripts/guard-base.test.ts).
    expect(run).toContain('base=$(bash scripts/guard-base.sh "$BASE_REF")');
    expect(run).toContain('git fetch --quiet origin "$base"');
    expect(run).toMatch(/merge --quiet --no-edit "\$tip"/);
    expect(run).toContain("bun scripts/guards-on-tip.ts run");
    // Every run runs every guard: no input or setting narrows it (11 December 2026, #3540).
    const dispatch = (guardsWf.on.workflow_dispatch ?? {}) as {
      inputs?: Record<string, unknown>;
    };
    expect(Object.keys(dispatch.inputs ?? {})).toEqual(["pull"]);
    const guardStep = steps.find((s) =>
      s.run?.includes("guards-on-tip.ts run"),
    ) as { env?: Record<string, string> } | undefined;
    // FLAKY_TESTS_REQUIRE narrows nothing: it makes the go fixture fail, never skip, when the
    // job's pinned Go is missing (scripts/go-pins.test.ts).
    expect(guardStep?.env ?? {}).toEqual({
      PARALLEL: "4",
      FLAKY_TESTS_REQUIRE: "go",
    });
    const script = readFileSync(join(ROOT, "scripts/guards-on-tip.ts"), "utf8");
    expect(script).not.toMatch(/process\.env\.ONLY|`only=/);
    // Only a newer push ends a run; the sweep's dispatch never ends the pull request's own run
    // (scripts/workflow-concurrency.test.ts holds every case).
    expect(String(guardsWf.concurrency["cancel-in-progress"])).toContain(
      "github.event.action == 'synchronize'",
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
    // And the tests set aside, read once for the guards (.github/actions/flaky-tests-list).
    expect(guardsWf.jobs.guards?.permissions).toEqual({
      actions: "read",
      "pull-requests": "read",
      contents: "read",
      issues: "read",
    });
  });
  test("both run on Depot, by label, never a variable or a self-hosted pool", () => {
    for (const job of [guardsWf.jobs.guards, sweepWf.jobs.sweep]) {
      expect(job?.["runs-on"]).toMatch(/'?depot-ubuntu-24\.04(-\d+)?'?/);
      expect(job?.["runs-on"]).not.toMatch(/vars\.|openbot-/);
      expect(job?.["timeout-minutes"]).toBeGreaterThan(0);
    }
  });
});
