import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

const ROOT = join(import.meta.dir, "..");
const SETUP_TEST = "desktop/src/setupLayout.browser.test.ts";

test("the partial job builds the shipped app only for the print-page browser test, before testing", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<string, { steps: { run?: string; if?: string }[] }>;
  };
  const steps = workflow.jobs["changed-tests"].steps;
  const build = steps.findIndex(
    (step) => step.run === "bun run --cwd app build",
  );
  const install = steps.findIndex(
    (step) => step.run === "bun install --frozen-lockfile",
  );
  const tests = steps.findIndex(
    (step) => step.run === "bun scripts/ci-run-tests.ts",
  );
  expect(build).toBeGreaterThan(install);
  expect(build).toBeLessThan(tests);
  const condition = steps[build]?.if;
  expect(condition).toBeDefined();
  const tree = new Parser(
    new Lexer(condition ?? "").lex().tokens,
    ["needs"],
    [],
  ).parse();
  const print = "app/tests/artifact-print-browser.test.ts";
  for (const [files, expected] of [
    [[], false],
    [["app/tests/composer-dictation-language.test.tsx"], false],
    [[print], true],
    [["app/tests/composer-dictation-language.test.tsx", print], true],
    [[`${print}.other.test.ts`], false],
    [[SETUP_TEST], false],
  ] as const) {
    const context = JSON.parse(
      JSON.stringify({
        needs: {
          changes: { outputs: { browser_tests: JSON.stringify(files) } },
        },
      }),
      data.reviver,
    ) as data.Dictionary;
    expect(new Evaluator(tree, context).evaluate()).toEqual(
      new data.BooleanData(expected),
    );
  }
});

function runDesktopTests(files: string[], failWebKit = false) {
  const directory = mkdtempSync(join(tmpdir(), "openbot-ci-run-tests-"));
  try {
    mkdirSync(join(directory, "desktop/src"), { recursive: true });
    for (const file of files) writeFileSync(join(directory, file), "");
    const log = join(directory, "calls.jsonl");
    const bun = join(directory, "bun");
    writeFileSync(
      bun,
      `#!${process.execPath}
import { appendFileSync } from "node:fs";
appendFileSync(process.env.TEST_CALLS, JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(),
  browser: process.env.OPENBOT_APP_BROWSER,
  engine: process.env.OPENBOT_APP_ENGINE ?? "chromium",
}) + "\\n");
console.error("Ran 1 test across 1 file.");
if (process.env.FAIL_WEBKIT === "1" && process.env.OPENBOT_APP_ENGINE === "webkit") process.exit(1);
`,
    );
    chmodSync(bun, 0o755);
    const result = Bun.spawnSync(
      [process.execPath, join(ROOT, "scripts/ci-run-tests.ts")],
      {
        cwd: directory,
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          TEST_CALLS: log,
          FAIL_WEBKIT: failWebKit ? "1" : "0",
          TESTS: "[]",
          BROWSER_TESTS: "[]",
          WEBKIT_TESTS: "[]",
          DESKTOP_BROWSER_TESTS: JSON.stringify(files),
          // Not a narrowed suite, whatever the job running this test was given.
          CHANGED_BASE: "",
          OPENBOT_APP_ENGINE: "",
        },
      },
    );
    const calls = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)) as {
      args: string[];
      cwd: string;
      browser: string;
      engine: string;
    }[];
    return {
      status: result.exitCode,
      calls,
      cwd: realpathSync(join(directory, "desktop")),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("changed desktop browser tests", () => {
  test("setup-window test-only edits retain the full job's WebKit scenario", () => {
    const result = runDesktopTests([
      SETUP_TEST,
      "desktop/src/other.browser.test.ts",
    ]);
    expect(result.status).toBe(0);
    // Each run retries a failed test once (scripts/flaky-tests.ts).
    expect(result.calls).toEqual([
      {
        args: [
          "test",
          "--retry=1",
          "./src/setupLayout.browser.test.ts",
          "./src/other.browser.test.ts",
        ],
        cwd: result.cwd,
        browser: "1",
        engine: "",
      },
      {
        args: [
          "test",
          "-t",
          "the key field and the tab row",
          "--retry=1",
          "./src/setupLayout.browser.test.ts",
        ],
        cwd: result.cwd,
        browser: "1",
        engine: "webkit",
      },
    ]);
  });

  test("a failed WebKit setup-window scenario fails the changed-tests job", () => {
    expect(runDesktopTests([SETUP_TEST], true).status).toBe(1);
  });

  test("other desktop browser tests do not add a WebKit run", () => {
    const result = runDesktopTests(["desktop/src/other.browser.test.ts"]);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(1);
  });

  test("the changed-tests job installs WebKit for the setup-window scenario", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps: { name?: string; if?: string }[] }> };
    const condition = workflow.jobs["changed-tests"].steps.find(
      (step) => step.name === "Install WebKit",
    )?.if;
    expect(condition).toBeDefined();
    const tree = new Parser(
      new Lexer(condition ?? "").lex().tokens,
      ["needs"],
      [],
    ).parse();
    const needed = (desktop: string[], webkit: string[] = []) => {
      const context = JSON.parse(
        JSON.stringify({
          needs: {
            changes: {
              outputs: {
                desktop_browser_tests: JSON.stringify(desktop),
                webkit_tests: JSON.stringify(webkit),
              },
            },
          },
        }),
        data.reviver,
      ) as data.Dictionary;
      return new Evaluator(tree, context).evaluate();
    };
    expect(needed([SETUP_TEST])).toEqual(new data.BooleanData(true));
    expect(needed(["desktop/src/other.browser.test.ts"])).toEqual(
      new data.BooleanData(false),
    );
    expect(needed([], ["app/tests/browser.test.tsx"])).toEqual(
      new data.BooleanData(true),
    );
  });
});
