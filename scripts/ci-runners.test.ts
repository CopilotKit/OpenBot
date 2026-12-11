import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// This repository's runs take Depot's runners, which have no concurrency cap: GitHub's 60 standard
// runners are shared across the organization and its 16-core pool was saturated, so jobs waited
// longer for a machine than they took to run (3-10 December 2026). Each job keeps the cores it had:
//
// - The few-second jobs a run waits on to start, or to report: Depot's 4 cores, as GitHub's standard
//   runner had. A pull request's cancelled run kept its `verify` (if: always()) queued for a runner
//   on a busy pool, and that run held its concurrency group, so the newer run sat pending behind a
//   run nobody wanted. On Depot's 2 cores `changes`, which every other job waits on, took 74 seconds
//   where it took 28 on 4 (seven pull request runs each, 10 and 11 December 2026), so no job has
//   fewer cores than it had.
// - The light checks, which took as long on 4 cores as on 16 (24 hours of runs, 1 December 2026:
//   format, lint, types 1.2 vs 1.1 minutes; API spec 1.6 vs 1.7; each python harness 0.9 vs 0.9;
//   native types, compose config and the TypeScript engine under a minute on either; Desktop core
//   1.3 vs 1.2): Depot's 4 cores, as GitHub's standard runner had.
// - The browser jobs, the test shards, a pull request's narrowed tests and the build: Depot's 16
//   cores.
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

const SMALL: Record<string, string[]> = {
  "ci.yml": [
    "changes",
    "test-total",
    "verify",
    "budget",
    "component-list",
    "server",
  ],
  "desktop.yml": ["changes", "app-failed"],
  "release-note.yml": ["release-note"],
  "release-freeze-check.yml": ["check"],
};

const LIGHT: Record<string, string[]> = {
  "ci.yml": [
    "static",
    "api",
    "mobile",
    "langgraph-ts",
    "python-harness",
    "python-harness-compose",
    "component-dockerfiles",
  ],
  "desktop.yml": ["core"],
};

const LARGER: Record<string, string[]> = {
  "ci.yml": [
    "app-browser",
    "app-browser-webkit",
    "app-browser-desktop",
    "test",
    // A pull request's narrowed suite, run side by side a worker per core (scripts/ci-run-tests.ts).
    "changed-tests",
    "build",
  ],
  "desktop.yml": ["live"],
};

describe("each job keeps its cores, on Depot", () => {
  for (const [file, ids] of Object.entries(SMALL))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 4 cores, a fork's on GitHub's`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe(ours("depot-ubuntu-24.04-4"));
      });

  for (const [file, ids] of Object.entries(LIGHT))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 4 cores, a fork's on GitHub's`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toBe(ours("depot-ubuntu-24.04-4"));
      });

  for (const [file, ids] of Object.entries(LARGER))
    for (const id of ids)
      test(`${file}: ${id} runs on Depot's 16 cores`, () => {
        expect(jobs(file)[id]?.["runs-on"]).toContain(
          "'depot-ubuntu-24.04-16'",
        );
      });

  test("ci-sweep.yml: the housekeeping sweep runs on Depot's 4 cores, never a standard one", () => {
    expect(jobs("ci-sweep.yml").sweep?.["runs-on"]).toBe(
      "depot-ubuntu-24.04-4",
    );
  });

  test("no job has fewer cores than GitHub's standard runner gave it: none on Depot's 2-core runner", () => {
    for (const file of readdirSync(join(ROOT, ".github/workflows"))) {
      const text = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
      expect({ file, two: /depot-ubuntu-24\.04(?![-\w.])/.test(text) }).toEqual(
        {
          file,
          two: false,
        },
      );
    }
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
  // plan), apart from the Desktop jobs; Windows stays on Depot.
  test("ci.yml: startup runs on macOS and Windows on every run, macOS on GitHub's pool", () => {
    const startup = jobs("ci.yml").startup;
    expect(startup.strategy?.matrix?.os).toEqual([
      "macos-latest",
      "windows-latest",
    ]);
    expect(startup.strategy?.matrix?.exclude).toBeUndefined();
    expect(startup["runs-on"]).toContain("'macos-latest'");
    expect(startup["runs-on"]).not.toContain("depot-macos");
    expect(startup["runs-on"]).toContain("'depot-windows-2025-16'");
  });
});
