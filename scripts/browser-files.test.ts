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
import {
  BROWSER_JOBS,
  browserFilesAt,
  browserJobOf,
  CHROMIUM_ONLY,
  IN_NO_JOB,
} from "./browser-files";
import { LONG_BY_DESIGN } from "./browser-timings";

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
    for (const file of lists["app-browser-webkit"]) {
      const source = read(file) ?? "";
      expect({
        file,
        selects:
          /OPENBOT_APP_ENGINES|launchBrowserEngines|ownBrowsersAsked/.test(
            source,
          ),
        retries:
          file === "app/tests/renderer-crash.test.ts" ||
          /^import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"\.\/renderer-crash";/m.test(
            source,
          ),
      }).toEqual({ file, selects: true, retries: true });
    }
  });

  test("Chromium only holds files that are here and could choose their engines, so it only shrinks", () => {
    for (const file of CHROMIUM_ONLY) {
      expect({ file, job: browserJobOf(file, read) }).toEqual({
        file,
        job: "app-browser",
      });
      expect({
        file,
        selects:
          /OPENBOT_APP_ENGINES|launchBrowserEngines|ownBrowsersAsked/.test(
            read(file) ?? "",
          ),
      }).toEqual({ file, selects: true });
    }
    expect(CHROMIUM_ONLY.size).toBeLessThanOrEqual(25);
    for (const file of Object.keys(IN_NO_JOB))
      expect({ file, job: browserJobOf(file, read) }).toEqual({
        file,
        job: undefined,
      });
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
