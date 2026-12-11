/**
 * No CI job installs Playwright's system packages from the Ubuntu mirror on its run.
 *
 * `playwright install-deps` and `playwright install --with-deps` fetch the browsers' packages with
 * apt from the runner's mirror on every run. The mirror stalls: on 10 December End to end's
 * Chromium legs (backend run 48653292011) ran the install out of its 600 s and failed with no test
 * run, and a WebKit leg's two four-minute tries both ran out at 100 kB/s. Playwright's own advice is
 * its image, which has every browser and every package they need (https://playwright.dev/docs/ci,
 * https://playwright.dev/docs/docker); every real-browser job here runs its tests in it.
 *
 * A workflow, an action or a CI script that names either command fails here, unless the line, or the
 * one above it, carries `playwright-apt-allowed:` with the reason.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const COMMAND = /\binstall-deps\b|--with-deps\b/;
const ALLOWED = /playwright-apt-allowed:\s*\S/;

/** The files CI runs: workflows, composite actions, and the scripts they call (not their tests). */
export function ciFiles(root = ROOT): string[] {
  const globs = [
    ".github/workflows/*.{yml,yaml}",
    ".github/actions/**/*.{yml,yaml,sh,ts,js,mjs}",
    ".github/scripts/**/*.{sh,ts,js,mjs}",
    "scripts/**/*.{sh,ts,js,mjs}",
  ];
  const found = new Set<string>();
  for (const pattern of globs)
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: root, dot: true }))
      if (!/\.test\.[cm]?[jt]s$/.test(file) && !file.includes(".fixtures/"))
        found.add(file);
  return [...found].sort();
}

/** Each `file:line` in `text` that installs Playwright's packages from apt with no allowance. */
export function aptInstalls(text: string, file: string): string[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    if (!COMMAND.test(line)) return [];
    // A comment about the command is no install.
    if (/^\s*(#|\/\/|\*)/.test(line)) return [];
    const near = lines.slice(Math.max(0, index - 1), index + 1);
    return near.some((each) => ALLOWED.test(each))
      ? []
      : [`${file}:${index + 1}`];
  });
}

describe("Playwright's system packages never come from apt in CI", () => {
  test("no workflow, action or CI script installs them, unless it says why", () => {
    const files = ciFiles();
    expect(files.length).toBeGreaterThan(20);
    const found = files.flatMap((file) =>
      aptInstalls(readFileSync(join(ROOT, file), "utf8"), file),
    );
    expect(found).toEqual([]);
  });

  test("an install is found, and an allowance with a reason or a comment is not", () => {
    const text = [
      "      - run: bunx playwright-core install --with-deps webkit",
      "      # playwright-apt-allowed: the release box has no Docker",
      "      - run: bunx playwright install-deps chromium",
      "      # A comment about install-deps.",
      "      - run: bunx playwright install-deps",
      "      # playwright-apt-allowed:",
    ].join("\n");
    expect(aptInstalls(text, "w.yml")).toEqual(["w.yml:1", "w.yml:5"]);
  });
});
