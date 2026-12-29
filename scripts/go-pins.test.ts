import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareGoVersions,
  goDirective,
  goInstalled,
  goProblem,
  type Job,
  runsGo,
  toolchainDirective,
} from "./go-pins";

// It reads every workflow and asks git for the tree's go.mod files (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Every job that runs Go installs the one pinned Go, and no go.mod asks for a newer one
 * (scripts/go-pins.ts says why: on 17 Dec 2026 the runner image's older Go fetched the go
 * fixture's toolchain on every run, and the guards check failed on pull request after pull request).
 */

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");

/** Jobs that run Go without the pin, and why that is safe. */
const UNPINNED: Record<string, string> = {
  // A release builds only from the tree (desktop-build.yml's cache rule) and its tests are only the
  // release's changed files. The go fixture there runs at GOTOOLCHAIN=local: an older Go passes it
  // over, as a missing one does, and never fetches a toolchain.
  "publish-release.yml release-tests":
    "a release's changed tests; an older Go passes the go fixture over",
};

const jobs: [string, Job][] = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) =>
    Object.entries(
      (
        Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as {
          jobs?: Record<string, Job>;
        }
      ).jobs ?? {},
    ).map(([id, job]) => [`${file} ${id}`, job] as [string, Job]),
  );

const mods: Record<string, string> = Object.fromEntries(
  Bun.spawnSync(["git", "ls-files", "--", "*go.mod"], {
    cwd: ROOT,
    stdout: "pipe",
  })
    .stdout.toString()
    .split("\n")
    .filter(Boolean)
    .map((file) => [file, readFileSync(join(ROOT, file), "utf8")]),
);

const installs = jobs
  .map(([where, job]) => [where, goInstalled(job)] as const)
  .filter((entry): entry is [string, string] => entry[1] !== null);
const PIN = installs[0]?.[1] ?? "";

describe("CI's Go", () => {
  test("every Go a workflow installs is the one pinned version", () => {
    expect(installs.length).toBeGreaterThan(0);
    expect(
      installs.filter(([, version]) => version !== PIN).map(([where]) => where),
    ).toEqual([]);
  });

  test("every job that runs Go installs the pinned Go, at least what every go.mod asks for", () => {
    expect(Object.keys(mods)).toEqual(
      expect.arrayContaining([
        "desktop/onepassword-helper/go.mod",
        "scripts/flaky-tests.fixtures/gotest/go.mod",
      ]),
    );
    const running = jobs.filter(([, job]) => runsGo(job)).map(([w]) => w);
    // The finder finds the jobs it is here for, so a change to it cannot quietly find none.
    expect(running).toEqual(
      expect.arrayContaining([
        "guards.yml guards",
        "ci.yml test",
        "ci.yml changed-tests",
        "desktop-build.yml app",
        "shuffled-tests.yml tests",
        "date-bomb.yml tests",
      ]),
    );
    expect(
      jobs
        .filter(([where]) => !(where in UNPINNED))
        .map(([where, job]) => goProblem(where, job, PIN, mods))
        .filter(Boolean),
    ).toEqual([]);
  });

  test("the rule names a go.mod that asks for more than the pin, and a job that runs Go on the image's", () => {
    const fixture = readFileSync(
      join(ROOT, "scripts/flaky-tests.fixtures/gotest/go.mod"),
      "utf8",
    );
    const guards: Job = {
      steps: [
        {
          run: "bun scripts/flaky-tests.ts run -- bun scripts/guards-on-tip.ts run --retry=1",
        },
      ],
    };
    // 17 Dec 2026: the guards job with no Go of its own.
    expect(goProblem("guards.yml guards", guards, "1.26.11", { fixture })).toBe(
      "guards.yml guards runs Go but installs none, so it takes the runner image's: install Go 1.26.11 (.github/actions/cached-tool, name go)",
    );
    const pinned: Job = {
      steps: [
        {
          uses: "$/.github/actions/cached-tool",
          with: { name: "go", version: "1.26.11" },
        },
        ...(guards.steps ?? []),
      ],
    };
    expect(goProblem("guards.yml guards", pinned, "1.26.11", { fixture })).toBe(
      null,
    );
    // A fixture bumped past the pin fails by name and version.
    const bumped = fixture.replace(/^go .*$/m, "go 1.27.0");
    expect(
      goProblem("guards.yml guards", pinned, "1.26.11", {
        "scripts/flaky-tests.fixtures/gotest/go.mod": bumped,
      }),
    ).toBe(
      "guards.yml guards installs Go 1.26.11, older than the go 1.27.0 that scripts/flaky-tests.fixtures/gotest/go.mod asks for",
    );
  });

  test("go.mod's lines and Go's versions read as Go reads them", () => {
    expect(goDirective(mods["desktop/onepassword-helper/go.mod"] ?? "")).toBe(
      "1.26",
    );
    expect(
      toolchainDirective(mods["desktop/onepassword-helper/go.mod"] ?? ""),
    ).toBe("1.26.11");
    expect(
      goDirective(mods["scripts/flaky-tests.fixtures/gotest/go.mod"] ?? ""),
    ).toMatch(/^1\.\d+/);
    expect(compareGoVersions("1.24.11", "1.26.0")).toBeLessThan(0);
    expect(compareGoVersions("1.26.11", "1.26.0")).toBeGreaterThan(0);
    expect(compareGoVersions("1.26", "1.26.0")).toBe(0);
    expect(compareGoVersions("go1.26.11", "1.26.11")).toBe(0);
    expect(compareGoVersions("1.9", "1.26")).toBeLessThan(0);
  });
});
