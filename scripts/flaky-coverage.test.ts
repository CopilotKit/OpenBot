import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testSteps } from "./flaky-coverage";

/**
 * Every step that runs tests in a workflow the merge queue waits on runs them under the flaky-test
 * quarantine (scripts/flaky-coverage.ts): a failed test runs once more, a fail-then-pass is noted
 * and gets its issue, and a test set aside does not fail the job. Regression: the API spec's
 * AsyncAPI check, the startup check and the compose config ran `bun test` bare, so a flake there
 * failed `verify` and ejected the merge group, and scripts/ci-watch.ts could only open a "Flaky job"
 * issue for it, which sets nothing aside (#2554, "Flaky job: CI / API spec").
 */

/**
 * The workflows that run tests on every change: CI, whose `verify` is the merge queue's one
 * required check (ci-changes.ts), and Desktop with the build it calls, whose Rust tests run under
 * cargo-nextest and whose failures redden main.
 */
const TEST_WORKFLOWS = ["ci.yml", "desktop.yml", "desktop-build.yml"];

/** Steps that still run tests outside the quarantine, each with why: none. A new one fails this test. */
const KNOWN_GAPS: Record<string, string> = {};

describe("every workflow that runs tests on a change", () => {
  for (const file of TEST_WORKFLOWS) {
    test(`${file}: every step that runs tests runs them under the quarantine`, () => {
      const uncovered = testSteps(file)
        .filter((step) => !step.covered)
        .map((step) => `${file} > ${step.job} > ${step.step}`)
        .filter((key) => !(key in KNOWN_GAPS));
      expect(uncovered).toEqual([]);
    });
  }
});

describe("the scan finds a step that runs tests outside the quarantine", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "flaky-coverage-"));
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    mkdirSync(join(root, ".github/actions/runs-tests"), { recursive: true });
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(
      join(root, "scripts/test-ci.ts"),
      'import { judge } from "./flaky-tests";\nBun.spawn(["bun", "test", "--retry=1"]);\n',
    );
    writeFileSync(
      join(root, "scripts/plain.ts"),
      'Bun.spawn(["bun", "test"]);\n',
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        scripts: {
          "test:ci": "bun scripts/test-ci.ts",
          "test:plain": "bun scripts/plain.ts",
        },
      }),
    );
    writeFileSync(
      join(root, ".github/actions/runs-tests/action.yml"),
      "runs:\n  using: composite\n  steps:\n    - name: Inside an action\n      shell: bash\n      run: bun test app/tests/a.test.ts\n",
    );
    writeFileSync(
      join(root, ".github/workflows/w.yml"),
      [
        "name: W",
        "jobs:",
        "  a:",
        "    steps:",
        "      - name: Bare bun test",
        "        run: bun test app/tests/a.test.ts",
        "      - name: Wrapped",
        "        run: bun scripts/flaky-tests.ts run -- bun test --retry=1 app/tests/a.test.ts",
        "      - name: Sharded",
        "        run: bun run test:ci",
        "      - name: A script that runs bun test itself",
        "        run: bun run test:plain",
        "      - name: Only builds",
        "        run: cargo test --locked --lib --no-run",
        "      - name: Rust",
        "        run: cargo test --locked --lib",
        "      - name: Python",
        "        run: python -m pytest tests -q",
        "      - name: Rust with its failed tests run again",
        "        run: bun scripts/flaky-tests.ts run --rerun cargo -- cargo test --no-fail-fast --lib",
        "      - name: Rust wrapped with no rerun",
        "        run: bun scripts/flaky-tests.ts run -- cargo test --lib",
        "      - name: Go with its failed tests run again",
        "        run: bun ../../scripts/flaky-tests.ts run --rerun go -- go test ./...",
        "      - name: Go wrapped with no rerun",
        "        run: bun scripts/flaky-tests.ts run -- go test ./...",
        "      - name: Python with one rerun",
        "        run: bun scripts/flaky-tests.ts run --junit p.xml -- python -m pytest tests --reruns 1 --junitxml p.xml",
        "      - name: Python wrapped without a rerun",
        "        run: bun scripts/flaky-tests.ts run --junit p.xml -- python -m pytest tests --junitxml p.xml",
        "      - name: Go",
        "        run: go test ./...",
        "      - name: Said in a comment only",
        "        run: |",
        "          # bun test is not run here",
        "          echo hi",
        "      - uses: ./.github/actions/runs-tests",
      ].join("\n"),
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("each runner, wrapped or not, as it is", () => {
    expect(
      Object.fromEntries(
        testSteps("w.yml", root).map((s) => [s.step, s.covered]),
      ),
    ).toEqual({
      "Bare bun test": false,
      Wrapped: true,
      Sharded: true,
      "A script that runs bun test itself": false,
      Rust: false,
      Python: false,
      "Rust with its failed tests run again": true,
      "Rust wrapped with no rerun": false,
      "Go with its failed tests run again": true,
      "Go wrapped with no rerun": false,
      "Python with one rerun": true,
      "Python wrapped without a rerun": false,
      Go: false,
      "Inside an action": false,
    });
  });
});
