/**
 * The CI-of-CI set is derived (scripts/ci-of-ci.ts): every test file that reads a workflow, an
 * action or a CI script, itself or through a helper, in any folder. A hand-picked list
 * (`grep -rl '\.github' tests scripts`) missed a test that pins a workflow's runners, and main went
 * red on a CI-only change; here it would miss app/ and desktop/.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checks, ciOfCi, pullRequestTextCheck, runSet } from "./ci-of-ci";
import { staleTools } from "./installed-tools";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1,345 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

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
    // app/tests/browser-engines.test.ts read ci.yml's cross-browser list until the lists were found
    // in the tree (scripts/browser-files.ts); scripts/browser-files.test.ts holds that list now.
    for (const file of [
      "desktop/scripts/signing-workflows.test.ts",
      "scripts/browser-files.test.ts",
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
 * change touched: an admin merge once landed a test file that biome then failed on main.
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
    const types = results.find((check) => check.name === "types");
    expect(types?.output).toContain("scripts/new.ts");
    expect(types?.output).not.toContain("scripts/old.ts");
  });

  test("a clean change passes", () => {
    const root = change({}, { "scripts/clean.ts": "export const a = 1;\n" });
    expect(failed(checks(root, "base"))).toEqual([]);
  });

  // A package that installs alone imported a package only the root lists. It passed locally, where the
  // root's node_modules answered, and failed in CI, where the package installs alone.
  test("a changed file in a package that installs alone fails when it imports what only the root lists, and runs that package's typecheck", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        // The root's install, which answers any import beneath it on this machine.
        "node_modules/yaml/package.json": JSON.stringify({
          name: "yaml",
          types: "index.d.ts",
        }),
        "node_modules/yaml/index.d.ts":
          "export declare function parse(text: string): unknown;\n",
        "package.json": JSON.stringify({
          name: "repo",
          workspaces: ["server"],
          devDependencies: { yaml: "2.9.0" },
        }),
        "server/package.json": JSON.stringify({ name: "server" }),
        "e2e/package.json": JSON.stringify({
          name: "e2e",
          scripts: { typecheck: "echo e2e-typecheck-ran && exit 3" },
        }),
      },
      {
        "e2e/runners.test.ts":
          'import { parse } from "yaml";\n\nexport const runners = parse("a: 1");\n',
        "server/uses-root.ts":
          'import { parse } from "yaml";\n\nexport const ok = parse("a: 1");\n',
      },
    );
    const results = checks(root, "base");
    expect(failed(results)).toEqual(["dependencies", "typecheck (e2e)"]);
    const dependencies = results.find((c) => c.name === "dependencies");
    expect(dependencies?.output).toContain("e2e/runners.test.ts");
    expect(dependencies?.output).toContain("yaml");
    // The root's workspaces install with it: the server may use what the root lists.
    expect(dependencies?.output).not.toContain("server/uses-root.ts");
    expect(results.find((c) => c.name === "typecheck (e2e)")?.output).toContain(
      "e2e-typecheck-ran",
    );
  });

  test("the same change passes once the package lists what it imports", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        // The root's install, which answers any import beneath it on this machine.
        "node_modules/yaml/package.json": JSON.stringify({
          name: "yaml",
          types: "index.d.ts",
        }),
        "node_modules/yaml/index.d.ts":
          "export declare function parse(text: string): unknown;\n",
        "package.json": JSON.stringify({
          name: "repo",
          devDependencies: { yaml: "2.9.0" },
        }),
        "e2e/package.json": JSON.stringify({
          name: "e2e",
          scripts: { typecheck: "exit 0" },
          devDependencies: { yaml: "2.9.0" },
        }),
      },
      {
        "e2e/runners.test.ts":
          'import { parse } from "yaml";\n\nexport const runners = parse("a: 1");\n',
      },
    );
    const results = checks(root, "base");
    expect(results.map((c) => c.name)).toContain("typecheck (e2e)");
    expect(failed(results)).toEqual([]);
  });

  // scripts/downloads-rollout.test.ts writes a pretend `cloudfront` module's import into a string.
  test("an import written inside a string is not the file's own", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        "package.json": JSON.stringify({ name: "repo" }),
      },
      {
        "scripts/fixture.test.ts":
          "export const source = 'import cf from \"cloudfront\";';\n",
      },
    );
    expect(failed(checks(root, "base"))).toEqual([]);
  });

  // app/tests/artifacts-kit.test.ts writes a page's source, imports at the start of its lines, in a
  // template literal: those imports are the page's, not the test's.
  test("an import starting a line of a template literal is not the file's own", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        "package.json": JSON.stringify({ name: "repo" }),
      },
      {
        "scripts/page.test.ts":
          'export const page = `\nimport { Button } from "@openbot/ui";\nexport default Button;\n`;\n',
      },
    );
    expect(failed(checks(root, "base"))).toEqual([]);
  });

  test("an import of the file's own outside a template literal still fails when nothing lists it", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        "package.json": JSON.stringify({ name: "repo" }),
      },
      {
        "scripts/page.test.ts":
          'import { Button } from "@openbot/ui";\nexport const page = [`page`, Button];\n',
      },
    );
    // Types fail too: nothing installs the package. What matters here is that dependencies does.
    expect(failed(checks(root, "base"))).toContain("dependencies");
  });

  // A comment sweep across many files failed `run` on warnings and formatting already on main.
  const debt =
    "export const kept = 1;\nexport  const  messy =2\nfunction unusedHelper() {}\n";

  test("a file's older warnings and formatting do not fail a change to another of its lines", () => {
    const root = change(
      { "scripts/old.ts": debt },
      { "scripts/old.ts": `${debt}export const added = 3;\n` },
    );
    expect(failed(checks(root, "base"))).toEqual([]);
  });

  test("a line the change wrote unformatted fails, and is named", () => {
    const root = change(
      { "scripts/old.ts": debt },
      { "scripts/old.ts": `${debt}export  const  added =3\n` },
    );
    const results = checks(root, "base");
    expect(failed(results)).toEqual(["format and lint"]);
    expect(results[0]?.output).toContain("scripts/old.ts: lines 4");
  });

  test("a warning on a line the change wrote fails", () => {
    const root = change(
      { "scripts/old.ts": debt },
      { "scripts/old.ts": `${debt}function anotherUnused() {}\n` },
    );
    const results = checks(root, "base");
    expect(failed(results)).toEqual(["format and lint"]);
    expect(results[0]?.output).toContain("scripts/old.ts:4");
  });

  // Biome 2.6 names files by their absolute, resolved path. On a Mac the temporary folder is a link
  // (/var -> /private/var), so its warnings matched no changed file and were dropped: the test above
  // failed on every Mac and passed on CI's Linux. A checkout reached through a link shows it anywhere.
  test("a checkout reached through a link still fails on a warning and a type error the change wrote", () => {
    const root = change(
      { "scripts/old.ts": debt },
      {
        "scripts/old.ts": `${debt}function anotherUnused() {}\nexport const wrong: number = "x";\n`,
      },
    );
    // The link sits in the real temp folder (on a Mac, /private/var), so tsc, run from the checkout's
    // real folder, names the file through `..`, as it does on Linux.
    const links = mkdtempSync(join(realpathSync(tmpdir()), "ci-of-ci-link-"));
    try {
      const link = join(links, "checkout");
      symlinkSync(root, link);
      const results = checks(link, "base");
      expect(failed(results)).toEqual(["format and lint", "types"]);
      expect(results[0]?.output).toContain("scripts/old.ts:4");
      expect(results.find((c) => c.name === "types")?.output).toContain(
        "scripts/old.ts",
      );
    } finally {
      rmSync(links, { recursive: true, force: true });
    }
  });

  test("a package the change's package lists but this machine has not installed is reported, not failed", () => {
    const root = change(
      {
        "package.json": JSON.stringify({
          name: "repo",
          devDependencies: { yaml: "2.9.0" },
        }),
      },
      {
        "scripts/uses.ts":
          'import { parse } from "yaml";\n\nexport const value = parse("a: 1");\n',
      },
    );
    const results = checks(root, "base");
    expect(failed(results)).toEqual([]);
    expect(results.find((c) => c.name === "types")?.notes).toEqual([
      "not checked here: install yaml (bun install)",
    ]);
  });

  // A check never writes: it reports, and the person runs the fix it names.
  test("the checks change no file in the tree", () => {
    const root = change(
      {
        ".gitignore": "node_modules\n",
        "package.json": JSON.stringify({ name: "repo" }),
        "scripts/untouched.ts": "export  const  untouched =1\n",
      },
      {
        "scripts/changed.ts": "export  const  changed =2\nvar unused = 3;\n",
        "e2e/package.json": JSON.stringify({
          name: "e2e",
          scripts: { typecheck: "exit 0" },
        }),
        "e2e/x.ts": "export  const  x =3\n",
      },
    );
    const snapshot = () =>
      Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], {
        cwd: root,
      }).stdout.toString() +
      Bun.spawnSync(["git", "diff", "HEAD"], { cwd: root }).stdout.toString();
    const before = snapshot();
    checks(root, "base");
    expect(snapshot()).toBe(before);
    expect(before).toBe("");
  });

  // A run stopped part way left its type-check config at the root, and the next run failed on it as a
  // changed, unformatted file (11 December 2026).
  test("a type-check config left behind by a stopped run is not part of the change", () => {
    const root = change(
      { "package.json": JSON.stringify({ name: "repo" }) },
      { "scripts/clean.ts": "export const a = 1;\n" },
    );
    writeFileSync(
      join(root, "tsconfig.ci-of-ci.json"),
      '{"extends":"x","files":["/a.ts"],"include":[]}',
    );
    expect(failed(checks(root, "base"))).toEqual([]);
  });
});

/**
 * A checkout whose node_modules predates a bump runs the old tool: a Mac still on Biome 2.5.10 after
 * main pinned 2.6.10 checked something other than CI. The tools `run` and the repo's Biome scripts
 * use must be the ones package.json pins.
 */
describe("the tools a checkout runs are the ones it pins", () => {
  const pinned = (installed: Record<string, string>) =>
    tree({
      "package.json": JSON.stringify({
        devDependencies: {
          "@biomejs/biome": "2.6.10",
          "@typescript/native": "npm:typescript@^7.0.2",
        },
      }),
      ...Object.fromEntries(
        Object.entries(installed).map(([name, version]) => [
          `node_modules/${name}/package.json`,
          JSON.stringify({ version }),
        ]),
      ),
    });

  test("an older installed Biome, or one not installed, is named with what to run", () => {
    const root = pinned({ "@biomejs/biome": "2.5.10" });
    expect(staleTools(root, ["@biomejs/biome", "@typescript/native"])).toEqual([
      "@biomejs/biome: node_modules has 2.5.10, package.json asks for 2.6.10 (run bun install)",
      "@typescript/native: not installed (run bun install)",
    ]);
  });

  test("tools installed at what package.json pins, an alias's range included, pass", () => {
    const root = pinned({
      "@biomejs/biome": "2.6.10",
      "@typescript/native": "7.0.2",
    });
    expect(staleTools(root, ["@biomejs/biome", "@typescript/native"])).toEqual(
      [],
    );
  });

  test("this checkout runs the Biome and tsc it pins", () => {
    expect(staleTools(ROOT, ["@biomejs/biome", "@typescript/native"])).toEqual(
      [],
    );
  });
});

/**
 * `run` also runs every test that scans the repository: a public-text check reads every tracked file,
 * not .github/, so the CI-of-CI set alone missed it, and a CI-only change merged text it refuses.
 */
describe("`run` runs the repository-wide scanners too", () => {
  test("a new scanner in tests/ or scripts/ is in what `run` runs, found by what it does", () => {
    const root = tree({
      "tests/walks-tracked.test.ts":
        'Bun.spawnSync(["git", "ls-files", "-z"]);\ntest("x", () => {});\n',
      "scripts/walks-dirs.test.ts": 'readdirSync(".");\ntest("x", () => {});\n',
      "scripts/globs.test.ts":
        'new Bun.Glob("**/*.ts");\ntest("x", () => {});\n',
      "tests/plain.test.ts": 'test("nothing of the tree", () => 1);\n',
      "tests/mentions.test.ts":
        '// Not a scanner: it only says readdirSync( in a comment.\ntest("x", () => 1);\n',
      "server/tests/fixtures.test.ts":
        'readdirSync("fixtures");\ntest("x", () => {});\n',
    });
    expect(runSet(root)).toEqual([
      "scripts/globs.test.ts",
      "scripts/walks-dirs.test.ts",
      "tests/walks-tracked.test.ts",
    ]);
  });

  test("this repository's run set holds its tree-wide guards", () => {
    const set = runSet(ROOT);
    for (const file of [
      "scripts/public-text.test.ts",
      "scripts/runner-class.test.ts",
      "scripts/ci-of-ci.test.ts",
      ...ciOfCi(ROOT),
    ])
      expect(set).toContain(file);
  });
});

describe("`run` checks the pull request's own text where the repository does", () => {
  const withCheck = () =>
    tree({
      // CI's contract: the event names the pull request, and the check exits 1 on a mention.
      "scripts/public-text.ts": [
        'import { readFileSync } from "node:fs";',
        'const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"));',
        'if (process.argv[2] !== "text" || !process.env.GITHUB_REPOSITORY) process.exit(2);',
        'if (event.pull_request.number === 7) { console.log("names something that is not public"); process.exit(1); }',
        "",
      ].join("\n"),
    });

  test("a pull request whose title or description the check refuses fails it", () => {
    const check = pullRequestTextCheck(withCheck(), {
      number: 7,
      repository: "o/r",
    });
    expect([check?.ok, check?.output]).toEqual([
      false,
      "names something that is not public",
    ]);
  });

  test("one the check accepts passes; without a pull request it says so and passes", () => {
    const root = withCheck();
    expect(
      pullRequestTextCheck(root, { number: 8, repository: "o/r" })?.ok,
    ).toBe(true);
    expect(pullRequestTextCheck(root, undefined)).toEqual({
      name: "pull request text",
      ok: true,
      output: "",
      notes: ["not checked here: no pull request for this branch yet"],
    });
  });

  test("a repository without the check has nothing to run", () => {
    expect(
      pullRequestTextCheck(tree({ "README.md": "x\n" }), {
        number: 7,
        repository: "o/r",
      }),
    ).toBeUndefined();
  });
});
