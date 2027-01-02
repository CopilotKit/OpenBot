import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Offence, offenceList } from "../tests/support/offences";
import {
  BROWSER_JOBS,
  browserFilesAt,
  browserJobOf,
  CHROMIUM_ONLY,
  crossBrowserOffences,
  harnessClockOffences,
  IN_NO_JOB,
  listedJobOffences,
} from "./browser-files";
import { LONG_BY_DESIGN } from "./browser-timings";
import { resolver } from "./ci-affected";
import { isBunTest } from "./ci-changes";

// It starts real processes (scripts/test-timeouts.ts): git and the CLI, at least 15 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => {
  try {
    return readFileSync(join(ROOT, path), "utf8");
  } catch {
    return undefined;
  }
};

describe("each real-browser job's files, found in this tree", () => {
  const lists = Object.fromEntries(
    BROWSER_JOBS.map((job) => [job, browserFilesAt(job, ROOT)]),
  ) as Record<(typeof BROWSER_JOBS)[number], string[]>;
  const fromRoot = (job: (typeof BROWSER_JOBS)[number]) =>
    lists[job].map((file) =>
      job === "app-browser-desktop" ? `desktop/${file}` : file,
    );

  test("are every job's own, none run twice, and as many as the written lists held", () => {
    // On 11 December, before the lists were found rather than written: 49 in Chromium (one more,
    // composer-keeps-draft, ran in both lists), 250 in both engines, the memory soak on its own,
    // 3 for the desktop window. Then 47 in Chromium: the new onboarding (14 December) took out the
    // old wizard's orb-room, reels and window-buttons files with the screens they tested.
    expect(lists["app-browser"].length).toBeGreaterThanOrEqual(47);
    expect(lists["app-browser-webkit"].length).toBeGreaterThanOrEqual(250);
    expect(lists["app-browser-soak"]).toEqual(
      Object.keys(LONG_BY_DESIGN).sort(),
    );
    expect(lists["app-browser-desktop"].length).toBeGreaterThanOrEqual(3);
    const all = BROWSER_JOBS.flatMap(fromRoot);
    expect(all.length).toBe(new Set(all).size);
    expect(lists["app-browser-webkit"]).toContain(
      "app/tests/composer-keeps-draft-browser.test.tsx",
    );
  });

  test("the cross-browser list: every file opens only the engine its run selects, and retries a crashed renderer", () => {
    // The list runs once per engine. A file that ignored the selection ran in full in both runs:
    // artifacts-screens, the slowest file, twice. And WebKit on Linux crashes its own renderer under
    // CI's load: every file it runs takes `test` from renderer-crash.ts, which runs such a test again.
    expect(
      offenceList(crossBrowserOffences(lists["app-browser-webkit"], read)),
    ).toEqual([]);
  });

  test("every job's file runs its tests on the harness's clock: `test` and `setDefaultTimeout` from it, never from bun:test", () => {
    // FOUND ON 16 December 2026 (main run 49897857435): a browser test bun ended for its time left a
    // Playwright wait running, which failed its whole file later as "Unhandled error between tests".
    // tests/support/browser-test.ts (and renderer-crash.ts, built on it) keeps every test's limit
    // itself and gives bun more, so bun's clock never ends a browser test first, and closes what the
    // test had open when its time is up. A file on bun's own `test`, or whose default limit is set
    // with bun's `setDefaultTimeout`, which the harness cannot read, is back on bun's clock.
    const EXEMPT: Record<string, string> = {
      "app/tests/renderer-crash.test.ts":
        "proves the harness, by running its fixtures in processes of their own",
    };
    // The browser extension's tests are left on bun's own `test`: that extension is not worked on.
    const leftAsTheyAre = (file: string) => file.startsWith("extension/");
    const checked = BROWSER_JOBS.flatMap(fromRoot).filter(
      (file) => !(file in EXEMPT) && !leftAsTheyAre(file),
    );
    expect(checked.length).toBeGreaterThan(300);
    expect(offenceList(harnessClockOffences(checked, read))).toEqual([]);
    // Each exemption is a file a job runs.
    const all = BROWSER_JOBS.flatMap(fromRoot);
    expect(Object.keys(EXEMPT).filter((file) => !all.includes(file))).toEqual(
      [],
    );
  });

  test("Chromium only holds files that are here and could choose their engines, so it only shrinks", () => {
    expect(offenceList(listedJobOffences(read))).toEqual([]);
    expect(CHROMIUM_ONLY.size).toBeLessThanOrEqual(25);
  });

  test("a test that runs through the browser switch is found as a browser test", () => {
    // FOUND ON #3688 (12 December 2026): a test that took `asked` and `test` from the shared browser
    // helpers, and never named OPENBOT_APP_BROWSER itself, was found in no browser job. It ran only
    // in the suite, where the switch is off, and every test in it skipped, with every check green.
    // Tests that import a module reading the switch, but open no browser themselves, say why here.
    const NOT_BROWSER: Record<string, string> = {
      "app/tests/browser-bundle-marks.test.ts":
        "builds a bundle with browserBuild and reads its code; opens no browser",
      "app/tests/browser-engines.test.ts":
        "checks how the switch and the engines are read; opens no browser",
      "app/tests/page-bundle-budget.test.ts":
        "builds pages with browserBuild and weighs what loads with their entry; opens no browser, so the suite's shards run it",
      "app/tests/mark-read-in-background.test.ts":
        "takes `deferred` from press-at-once.harness, whose stylesheet helper's module bundles with browserBuild; opens no browser",
    };
    const readsSwitch =
      /\benv(?:\.OPENBOT_APP_BROWSER\b|\[\s*["']OPENBOT_APP_BROWSER["']\s*\])/;
    const resolve = resolver(ROOT);
    const transpilers = {
      ts: new Bun.Transpiler({ loader: "ts" }),
      tsx: new Bun.Transpiler({ loader: "tsx" }),
    };
    /** The repository modules a file imports; none for one that does not parse as its kind. */
    const importsOf = (path: string) => {
      try {
        return transpilers[path.endsWith(".tsx") ? "tsx" : "ts"]
          .scanImports(read(path) ?? "")
          .flatMap(({ path: specifier }) => {
            const module = resolve(specifier, path)?.path;
            return module === undefined ? [] : [module];
          });
      } catch {
        return [];
      }
    };
    const reaching = new Map<string, boolean>();
    const reachesSwitch = (path: string, seen: Set<string>): boolean => {
      const known = reaching.get(path);
      if (known !== undefined) return known;
      // CI's own scripts name the switch in the fixtures their tests write, and open no browser.
      if (
        seen.has(path) ||
        path.startsWith("scripts/") ||
        path.split("/").includes("node_modules")
      )
        return false;
      seen.add(path);
      const found =
        readsSwitch.test(read(path) ?? "") ||
        importsOf(path).some((module) => reachesSwitch(module, seen));
      reaching.set(path, found);
      return found;
    };
    const tests = Bun.spawnSync(
      ["git", "ls-files", "-z", "--", "*.test.ts", "*.test.tsx"],
      { cwd: ROOT },
    )
      .stdout.toString()
      .split("\0")
      .filter((file) => file && isBunTest(file));
    const missed = tests.filter(
      (file) =>
        browserJobOf(file, read) === undefined &&
        !(file in IN_NO_JOB) &&
        !(file in NOT_BROWSER) &&
        importsOf(file).some((module) => reachesSwitch(module, new Set())),
    );
    // Name the switch where the file says how to run it, as every browser test does:
    //   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test <file>
    const offences: Offence[] = missed.map((file) => ({
      file,
      rule: "runs through the browser switch but no browser job runs it: name OPENBOT_APP_BROWSER where it says how to run it, or list it in NOT_BROWSER with why",
    }));
    for (const file of Object.keys(NOT_BROWSER)) {
      const job = browserJobOf(file, read);
      if (job !== undefined)
        offences.push({
          file,
          rule: `is listed in NOT_BROWSER but runs in ${job}: take it off the list`,
        });
    }
    expect(offenceList(offences)).toEqual([]);
  });
});

describe("each rule names every file that breaks it, not only the first", () => {
  // Two files break each rule: a loop that asserted file by file stopped at the first.
  const onBun = `import { expect, setDefaultTimeout, test } from "bun:test";\n`;
  const fixtures: Record<string, string> = {
    "app/tests/a-card.test.tsx": `${onBun}process.env.OPENBOT_APP_BROWSER;\n`,
    "app/tests/b-card.test.tsx": `${onBun}process.env.OPENBOT_APP_BROWSER;\n`,
  };
  const fixture = (path: string) => fixtures[path];
  const files = Object.keys(fixtures);

  test("the cross-browser list", () => {
    const found = offenceList(crossBrowserOffences(files, fixture));
    expect(found.filter((o) => o.includes("opens every engine"))).toHaveLength(
      2,
    );
    expect(found.filter((o) => o.includes("renderer-crash"))).toHaveLength(2);
    expect(found.map((o) => o.split(":")[0])).toEqual([
      "app/tests/a-card.test.tsx",
      "app/tests/a-card.test.tsx",
      "app/tests/b-card.test.tsx",
      "app/tests/b-card.test.tsx",
    ]);
  });

  test("the harness's clock, with the line each takes bun's from", () => {
    const found = offenceList(harnessClockOffences(files, fixture));
    expect(
      found
        .filter((o) => o.includes(" from bun:test:"))
        .map((o) => o.split(" from bun:test:")[0]),
    ).toEqual([
      "app/tests/a-card.test.tsx:1: takes setDefaultTimeout, test",
      "app/tests/b-card.test.tsx:1: takes setDefaultTimeout, test",
    ]);
    expect(found).toHaveLength(4);
  });

  test("the written lists", () => {
    const found = offenceList(listedJobOffences(fixture, files, files));
    // Listed as Chromium only, neither could choose its engines; listed in no job, both run in one.
    expect(found.filter((o) => o.includes("cannot choose"))).toHaveLength(2);
    expect(found.filter((o) => o.includes("IN_NO_JOB"))).toHaveLength(2);
    expect(found).toHaveLength(4);
  });
});

describe("the CLI, in a checkout", () => {
  let repo: string | undefined;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
    repo = undefined;
  });

  const run = (cwd: string, job: string) => {
    const result = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "browser-files.ts"), job],
      { cwd, stdout: "pipe", stderr: "pipe" },
    );
    return { code: result.exitCode, out: result.stdout.toString() };
  };

  test("a browser test added to the tree joins its job with no workflow edit", () => {
    repo = mkdtempSync(join(tmpdir(), "browser-files-"));
    const files: Record<string, string> = {
      "app/tests/old-layout.test.tsx": "process.env.OPENBOT_APP_BROWSER;\n",
      "app/tests/unit.test.ts": 'test("plain", () => {});\n',
      "extension/tests/worker.browser.test.ts": "\n",
      "desktop/src/setup.browser.test.ts": "\n",
      "desktop/workbench/ui.browser.test.ts": "\n",
    };
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(repo as string, path)), { recursive: true });
      writeFileSync(join(repo as string, path), text);
    };
    for (const [path, text] of Object.entries(files)) write(path, text);
    const git = (...args: string[]) =>
      Bun.spawnSync(["git", "-C", repo as string, ...args]);
    git("init", "-q");
    git("add", "-A");
    expect(run(repo, "app-browser-webkit")).toEqual({ code: 1, out: "" });
    expect(run(repo, "app-browser").out).toBe(
      "app/tests/old-layout.test.tsx\nextension/tests/worker.browser.test.ts\n",
    );
    expect(run(repo, "app-browser-desktop").out).toBe(
      "src/setup.browser.test.ts\n",
    );

    // A pull request adds one test that chooses its engines, and one that doesn't.
    write(
      "app/tests/new-card.test.tsx",
      "process.env.OPENBOT_APP_BROWSER; process.env.OPENBOT_APP_ENGINES;\n",
    );
    write(
      "app/tests/new-layout.test.tsx",
      "process.env.OPENBOT_APP_BROWSER;\n",
    );
    git("add", "-A");
    expect(run(repo, "app-browser-webkit")).toEqual({
      code: 0,
      out: "app/tests/new-card.test.tsx\n",
    });
    expect(run(repo, "app-browser").out).toBe(
      "app/tests/new-layout.test.tsx\napp/tests/old-layout.test.tsx\nextension/tests/worker.browser.test.ts\n",
    );
    expect(run(repo, "no-such-job").code).toBe(2);
  });
});
