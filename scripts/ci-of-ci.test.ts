/**
 * The CI-of-CI set is derived (scripts/ci-of-ci.ts): every test file that reads a workflow, an
 * action or a CI script, itself or through a helper, in any folder. A hand-picked list
 * (`grep -rl '\.github' tests scripts`) missed openbot-backend's e2e/ runner test, and its main went
 * red on a CI-only change; here it would miss app/ and desktop/.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checks, ciOfCi } from "./ci-of-ci";

const ROOT = join(import.meta.dir, "..");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tree(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), "ci-of-ci-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe("the CI-of-CI set is derived from what each test reads", () => {
  test("a test that reads a workflow only through a helper, two imports deep, in any folder, is in it", () => {
    const root = tree({
      "app/tests/support/load.ts":
        'import { join } from "node:path";\nexport const load = (name: string) => join(ROOT, ".github", "workflows", name);\n',
      "app/tests/workflows.ts":
        'import { load } from "./support/load";\nexport const ci = () => load("ci.yml");\n',
      "app/tests/runners.test.ts":
        'import { ci } from "./workflows";\ntest("runners", () => ci());\n',
      "desktop/plain.test.ts":
        '// Run by .github/workflows/desktop.yml, as every test is.\ntest("nothing of CI", () => 1);\n',
      "tests/budget.test.ts":
        'const budgets = readFileSync("scripts/ci-budget.ts");\n',
      "node_modules/pkg/theirs.test.ts":
        'readFileSync(".github/workflows/ci.yml");\n',
    });
    expect(ciOfCi(root)).toEqual([
      "app/tests/runners.test.ts",
      "tests/budget.test.ts",
    ]);
  });

  test("this repository's set holds the tests outside scripts/ that read CI, and the workflow guards", () => {
    const set = ciOfCi(ROOT);
    for (const file of [
      "app/tests/browser-engines.test.ts",
      "desktop/scripts/signing-workflows.test.ts",
      "scripts/runner-class.test.ts",
      "scripts/ci-budgets.test.ts",
      "scripts/workflow-concurrency.test.ts",
      "scripts/stop-on-failure.test.ts",
      "scripts/shared-ci.test.ts",
      "scripts/ci-of-ci.test.ts",
    ])
      expect(set).toContain(file);
  });
});

/**
 * An admin merge at head skips CI's own format, lint and type jobs, so `run` checks the files the
 * change touched: on openbot-backend, #1577 merged a test file biome then failed on main.
 */
describe("`run` checks the format, lint and types of what changed", () => {
  const git = (root: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
  /** A repository on `base` with `before`, then a branch commit that writes `after`. */
  function change(
    before: Record<string, string>,
    after: Record<string, string>,
  ) {
    const root = tree(before);
    git(root, "init", "-q", "-b", "base");
    git(root, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
    git(
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "base",
    );
    git(root, "checkout", "-q", "-b", "change");
    for (const [path, text] of Object.entries(after)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git(root, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
    git(
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "change",
    );
    return root;
  }
  const failed = (results: ReturnType<typeof checks>) =>
    results.filter((check) => !check.ok).map((check) => check.name);

  test("a misformatted changed file fails it, and names the file", () => {
    const root = change({}, { "scripts/added.ts": "export  const a =1\n" });
    const results = checks(root, "base");
    expect(failed(results)).toEqual(["format and lint"]);
    expect(results[0]?.output).toContain("scripts/added.ts");
  });

  test("a type error on a line the change wrote fails it; one it did not touch does not", () => {
    const root = change(
      { "scripts/old.ts": 'export const old: number = "debt";\n' },
      {
        "scripts/old.ts":
          'export const old: number = "debt";\nexport const more = 1;\n',
        "scripts/new.ts": 'export const added: number = "wrong";\n',
      },
    );
    const results = checks(root, "base");
    expect(failed(results)).toEqual(["types"]);
    expect(results[1]?.output).toContain("scripts/new.ts");
    expect(results[1]?.output).not.toContain("scripts/old.ts");
  });

  test("a clean change passes", () => {
    const root = change({}, { "scripts/clean.ts": "export const a = 1;\n" });
    expect(failed(checks(root, "base"))).toEqual([]);
  });
});
