import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DESKTOP_RULES } from "./ci-changes";

setDefaultTimeout(15_000);

// Windows' Rust tests run beside its installer build, not after it: in one job the two took 12
// minutes, one after the other, and set every desktop pull request's time to green (the Mac's job
// took 5.5 and Linux's 4.7, measured 12 Dec 2026). The tests never read the installer, so nothing
// orders them after it (desktop-build.yml). Each test step is written once, in the build job, and
// run in exactly one job per platform by its condition.

type Step = { name?: string; run?: string; if?: string };
type Job = { name?: string; needs?: unknown; if?: string; steps: Step[] };

const workflow = Bun.YAML.parse(
  readFileSync(
    join(import.meta.dir, "..", ".github", "workflows", "desktop-build.yml"),
    "utf8",
  ),
) as { jobs: Record<string, Job> };
const app = workflow.jobs.app as Job;
const tests = workflow.jobs.tests as Job;

/** GitHub's expression for a step's `if`, for a job leg with this platform and group. */
function runs(step: Step, platform: string, group: string): boolean {
  const condition = (step.if ?? "true").replace(/failure\(\) && /, "");
  const js = condition
    .replaceAll("matrix.platform", JSON.stringify(platform))
    .replaceAll("matrix.group", JSON.stringify(group))
    .replaceAll("'", '"');
  return Boolean(new Function(`return (${js});`)());
}

const TEST_STEPS = [
  "Rust regression tests",
  "Window sign-in survives a quit and a relaunch",
  "Recorder native host tests",
  "Recorder native host tests (release)",
  "Windows standard-user setup regression",
];

test("the build job's group is `build`, which no test step's condition picks on Windows", () => {
  const matrix = (
    app as unknown as { strategy: { matrix: { group: string[] } } }
  ).strategy.matrix;
  expect(matrix.group).toEqual(["build"]);
});

test("Windows' tests wait for nothing, and build no installer", () => {
  expect(tests).toBeDefined();
  expect(tests.needs).toBeUndefined();
  const commands = tests.steps.map((step) => step.run ?? "").join("\n");
  expect(commands).toContain("cargo test");
  expect(commands).not.toContain("tauri build");
});

test("every test step runs in exactly one job on each platform, as it did before the split", () => {
  // What ran where before: every step on its platforms, in the one build job.
  const before: Record<string, string[]> = {
    "Rust regression tests": ["macos", "windows", "linux"],
    "Window sign-in survives a quit and a relaunch": ["macos", "windows"],
    "Recorder native host tests": ["macos", "windows", "linux"],
    "Recorder native host tests (release)": ["windows"],
    "Windows standard-user setup regression": ["windows"],
  };
  for (const name of TEST_STEPS) {
    const inApp = app.steps.find((step) => step.name === name);
    const inTests = tests.steps.find((step) => step.name === name);
    expect(inApp, name).toBeDefined();
    expect(inTests, name).toEqual(inApp);
    for (const platform of ["macos", "windows", "linux"]) {
      const legs = [
        runs(inApp as Step, platform, "build"),
        ...(platform === "windows"
          ? ["rust", "window"].map((group) =>
              runs(inTests as Step, platform, group),
            )
          : []),
      ].filter(Boolean).length;
      expect(legs, `${name} on ${platform}`).toBe(
        before[name]?.includes(platform) ? 1 : 0,
      );
    }
  }
});

test("a desktop pull request is skipped only once both Windows test legs passed", () => {
  const checks = DESKTOP_RULES.find((rule) => rule.output === "app")?.checks;
  expect(checks).toContain("app / tests (windows, rust)");
  expect(checks).toContain("app / tests (windows, window)");
});
