import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// This repository's runs take Depot's runners, which have no concurrency cap: GitHub's 60 standard
// runners are shared across the organization and its 16-core pool was saturated, so jobs waited
// longer for a machine than they took to run (3-10 December 2026). Depot bills cores times minutes,
// so each job takes the smallest runner that keeps its run about as fast, measured by running it at
// the smaller size (trial runs 49018466007 and 49018662815, 12 December 2026, against main's push
// runs 49009289528 to 49015666862):
//
// - `changes`, which every other job waits on: Depot's 4 cores. On 2 it took 74 seconds where it
//   took 28 on 4 (seven pull request runs each, 10 and 11 December 2026).
// - The light checks and the few-second jobs: Depot's 2 cores. Each took 0.1 to 0.4 minutes longer
//   than on 4 (format, lint, types 0.8 vs 0.5; API spec 2.3 vs 1.9; native types 2.0 vs 1.6; each
//   python harness 0.5 to 2.4 against 0.5 to 2.1), all under the run's longest job.
// - The memory soak, one test in one browser, and the build: Depot's 4 cores (4.9 minutes on 4 as on
//   16; the build 0.5 against 0.4).
// - The browser jobs, the test shards and a pull request's narrowed tests, which run a worker per
//   core: Depot's 8 cores (.github/runner-sizes.json says what was measured).
//
// A pull request from a fork keeps GitHub's own standard runners.

const ROOT = join(import.meta.dir, "..");
type Job = {
  "runs-on"?: string;
  if?: string;
  needs?: string[];
  strategy?: { matrix?: Record<string, unknown> };
};
const jobs = (file: string) =>
  (
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
    ) as { jobs: Record<string, Job> }
  ).jobs;

const FORK =
  "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository";
const ours = (label: string) =>
  `\${{ ${FORK} && 'ubuntu-latest' || '${label}' }}`;

const TWO: Record<string, string[]> = {
  "ci.yml": [
    "static",
    "api",
    "mobile",
    "langgraph-ts",
    "python-harness-compose",
    "test-total",
    "verify",
    "budget",
    "component-list",
    "server",
  ],
  "desktop.yml": ["core", "app-failed"],
  "release-note.yml": ["release-note"],
};

const FOUR: Record<string, string[]> = {
  // `component-dockerfiles`: every published image at once in one builder
  // (scripts/component-dockerfiles.sh), where each had a 2-core runner of its own. `python-harness`:
  // every harness's tests at once, likewise.
  "ci.yml": [
    "changes",
    "app-browser-soak",
    "build",
    "component-dockerfiles",
    "python-harness",
  ],
  "desktop.yml": ["changes", "live"],
  "release-freeze-check.yml": ["check"],
};

const EIGHT: Record<string, string[]> = {
  "ci.yml": [
    "app-browser",
    "app-browser-webkit",
    "app-browser-desktop",
    "test",
    // A pull request's narrowed suite, run side by side a worker per core (scripts/ci-run-tests.ts).
    "changed-tests",
  ],
};

describe("each job takes the runner measured for it, on Depot", () => {
  for (const [file, ids] of Object.entries(TWO))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 2 cores, a fork's on GitHub's`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe(ours("depot-ubuntu-24.04"));
      });

  for (const [file, ids] of Object.entries(FOUR))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 4 cores, a fork's on GitHub's`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe(ours("depot-ubuntu-24.04-4"));
      });

  for (const [file, ids] of Object.entries(EIGHT))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 8 cores, a fork's on GitHub's`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe(ours("depot-ubuntu-24.04-8"));
      });

  test("ci-sweep.yml: the housekeeping sweep runs on Depot's 2 cores, never a standard one", () => {
    expect(jobs("ci-sweep.yml").sweep?.["runs-on"]).toBe("depot-ubuntu-24.04");
  });

  test("release-freeze.yml: switching the release freeze runs on Depot's 4 cores", () => {
    expect(jobs("release-freeze.yml").freeze?.["runs-on"]).toBe(
      "depot-ubuntu-24.04-4",
    );
  });

  test("no workflow names GitHub's 16-core pool any more", () => {
    for (const file of readdirSync(join(ROOT, ".github/workflows"))) {
      const text = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
      expect({
        file,
        text: /'openbot-(ubuntu|windows)-16core'/.test(text),
      }).toEqual({
        file,
        text: false,
      });
    }
  });

  test("ci.yml: verify still runs on a cancelled run and waits on every other job", () => {
    const all = jobs("ci.yml");
    expect(all.verify.if).toBe("always()");
    expect([...(all.verify.needs ?? [])].sort()).toEqual(
      Object.keys(all)
        .filter((id) => id !== "verify")
        .sort(),
    );
  });

  // Depot's macOS pool ran one job at a time on Dec 11, and the Desktop builds and signing need it:
  // every main run sat "queued" for up to 45 minutes on this one-minute leg, and every pull
  // request's verify with it. The macOS leg takes GitHub's own macOS pool (five at once on the Team
  // plan), apart from the Desktop jobs; Windows stays on Depot, on its 2 cores: the leg runs one
  // test file, 2.1 minutes on 2 as on 16 (trial runs 49018466007 and 49018662815).
  test("ci.yml: startup runs on macOS and Windows on every run, macOS on GitHub's pool", () => {
    const startup = jobs("ci.yml").startup;
    expect(startup.strategy?.matrix?.os).toEqual([
      "macos-latest",
      "windows-latest",
    ]);
    expect(startup.strategy?.matrix?.exclude).toBeUndefined();
    expect(startup["runs-on"]).toContain("'macos-latest'");
    expect(startup["runs-on"]).not.toContain("depot-macos");
    expect(startup["runs-on"]).toContain("'depot-windows-2025')");
  });
});
