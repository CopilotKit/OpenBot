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
import { ciOfCi } from "./ci-of-ci";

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
