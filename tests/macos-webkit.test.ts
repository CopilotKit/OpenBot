import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { BrowserType } from "playwright-core";
import {
  guardWebkit,
  isWebkitGuarded,
  windowServerKeepsSurfaces,
} from "./support/macos-webkit";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * WebKit tests on a Mac must not film a window.
 *
 * David's Mac crashed three times in two days (Dec 6 23:12, Dec 7 13:50 and 17:23 PT): WindowServer
 * aborted at its IOSurface limit and logged him out, ending every session. While every display is
 * asleep, each picture Playwright's WebKit takes of a window through WindowServer (a trace's
 * screenshots, a video, page.screencast) is kept by WindowServer until a display wakes, about 25 a
 * second (microsoft/playwright#43066, Apple FB25101947). A plain page.screenshot() is drawn by the
 * page itself and keeps nothing.
 *
 * So on a Mac outside CI, the WebKit that `bun test` hands every test file refuses each of those, and
 * keeps the display awake while it runs (`caffeinate -d -i`, what Playwright's maintainers advise).
 * CI runs on Linux and is left exactly as it was. Nothing here starts a browser: the fakes stand in
 * for playwright-core's BrowserType, Browser, BrowserContext and Page with the same shapes and the
 * same calls (Browser.newPage goes through this.newContext, as playwright-core's does).
 */

const repositoryRoot = resolve(import.meta.dir, "..");

/**
 * What `promise` was refused with, as a function that throws it, for `toThrow`. Awaited here rather
 * than with `expect(promise).rejects` (scripts/browser-matchers.test.ts says why).
 */
async function rejection(promise: Promise<unknown>): Promise<() => void> {
  try {
    await promise;
  } catch (error) {
    return () => {
      throw error;
    };
  }
  return () => {};
}

function fakeWebkit() {
  const made: string[] = [];
  const page = () => ({
    screencast: {
      start: async () => {
        made.push("screencast");
      },
    },
  });
  const context = () => {
    const pages: ReturnType<typeof page>[] = [];
    const onPage: ((opened: ReturnType<typeof page>) => void)[] = [];
    const self = {
      tracing: {
        start: async (options: object = {}) => {
          made.push(`trace ${JSON.stringify(options)}`);
        },
      },
      pages: () => [...pages],
      on(event: string, listener: (opened: ReturnType<typeof page>) => void) {
        if (event === "page") onPage.push(listener);
        return self;
      },
      async newPage() {
        const opened = page();
        pages.push(opened);
        for (const listener of onPage) listener(opened);
        return opened;
      },
    };
    return self;
  };
  const browser = {
    async newContext(options: object = {}) {
      made.push(`context ${JSON.stringify(options)}`);
      return context();
    },
    async newPage(options: object = {}) {
      const opened = await this.newContext(options);
      return opened.newPage();
    },
  };
  const webkit = {
    launch: async () => browser,
    connect: async () => browser,
    launchPersistentContext: async (_dir: string, options: object = {}) => {
      made.push(`persistent ${JSON.stringify(options)}`);
      return context();
    },
  };
  return { made, webkit: webkit as unknown as BrowserType };
}

describe("where WindowServer keeps the windows WebKit films", () => {
  test("a Mac outside CI, and nowhere else", () => {
    expect(windowServerKeepsSurfaces({}, "darwin")).toBe(true);
    expect(windowServerKeepsSurfaces({ CI: "true" }, "darwin")).toBe(false);
    expect(windowServerKeepsSurfaces({}, "linux")).toBe(false);
    expect(windowServerKeepsSurfaces({ CI: "true" }, "linux")).toBe(false);
  });
});

describe("the guarded WebKit", () => {
  test("refuses a video, a trace's screenshots and a screencast, and lets the rest through", async () => {
    const { made, webkit } = fakeWebkit();
    const spawned: string[][] = [];
    guardWebkit(webkit, {
      spawn: (command) => spawned.push(command),
      pid: 4242,
    });
    expect(isWebkitGuarded(webkit)).toBe(true);

    const browser = await webkit.launch();
    const video = { recordVideo: { dir: "videos" } };
    expect(await rejection(browser.newContext(video))).toThrow(
      "WebKit cannot record a video on this Mac",
    );
    expect(await rejection(browser.newPage(video))).toThrow(
      "WebKit cannot record a video on this Mac",
    );
    expect(
      await rejection(webkit.launchPersistentContext("profile", video)),
    ).toThrow("WebKit cannot record a video on this Mac");

    const context = await browser.newContext({ viewport: null });
    expect(
      await rejection(context.tracing.start({ screenshots: true })),
    ).toThrow("WebKit cannot take a trace's screenshots on this Mac");
    await context.tracing.start({ snapshots: true, sources: true });

    const page = await context.newPage();
    expect(
      await rejection(page.screencast.start({ path: "film.webm" })),
    ).toThrow("WebKit cannot film a page on this Mac");
    const opened = await browser.newPage();
    expect(await rejection(opened.screencast.start())).toThrow(
      "WebKit cannot film a page on this Mac",
    );
    const persistent = await webkit.launchPersistentContext("profile", {});
    expect(
      await rejection(persistent.tracing.start({ screenshots: true })),
    ).toThrow("WebKit cannot take a trace's screenshots on this Mac");

    // Only what was let through reached the browser.
    expect(made).toEqual([
      'context {"viewport":null}',
      'trace {"snapshots":true,"sources":true}',
      "context {}",
      "persistent {}",
    ]);
  });

  test("keeps the display awake from its first launch until the test process ends, once", async () => {
    const { webkit } = fakeWebkit();
    const spawned: string[][] = [];
    guardWebkit(webkit, {
      spawn: (command) => spawned.push(command),
      pid: 4242,
    });
    expect(spawned).toEqual([]);
    await webkit.launch();
    await webkit.connect("ws://webkit.test");
    await webkit.launchPersistentContext("profile", {});
    guardWebkit(webkit, {
      spawn: (command) => spawned.push(command),
      pid: 4242,
    });
    await webkit.launch();
    expect(spawned).toEqual([
      ["caffeinate", "-u", "-t", "5"],
      ["caffeinate", "-d", "-i", "-w", "4242"],
    ]);
  });
});

const PRELOAD = resolve(
  repositoryRoot,
  "tests/support/webkit-guard-preload.ts",
);

/**
 * playwright-core's own WebKit, after the preload ran in a process that says it is a Mac. A process
 * of its own, so this run's playwright-core is never touched, and nothing is launched.
 */
function webkitAfterPreload(env: Record<string, string>) {
  const scratch = mkdtempSync(join(tmpdir(), "macos-webkit-"));
  try {
    const probe = join(scratch, "probe.ts");
    writeFileSync(
      probe,
      [
        'Object.defineProperty(process, "platform", { value: "darwin" });',
        `await import(${JSON.stringify(PRELOAD)});`,
        `const { isWebkitGuarded } = await import(${JSON.stringify(join(repositoryRoot, "tests/support/macos-webkit.ts"))});`,
        `const playwright = await import(${JSON.stringify(require.resolve("playwright-core"))});`,
        "console.log(JSON.stringify({ webkit: isWebkitGuarded(playwright.webkit), chromium: isWebkitGuarded(playwright.chromium) }));",
      ].join("\n"),
    );
    const { CI: _ci, ...rest } = process.env;
    const run = Bun.spawnSync([process.execPath, probe], {
      cwd: repositoryRoot,
      env: { ...rest, NO_COLOR: "1", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = run.stdout.toString().trim();
    if (run.exitCode !== 0)
      throw new Error(`The probe failed:\n${output}\n${run.stderr.toString()}`);
    return JSON.parse(output.split("\n").pop() ?? "") as {
      webkit: boolean;
      chromium: boolean;
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe("every `bun test` run on a Mac", () => {
  // Bun reads bunfig.toml from the directory `bun test` runs in, so each of these needs it.
  for (const directory of [".", "app", "desktop", "extension"]) {
    test(`from ${directory === "." ? "the repository root" : `${directory}/`}, preloads the guard`, () => {
      const bunfig = resolve(repositoryRoot, directory, "bunfig.toml");
      const parsed = Bun.TOML.parse(readFileSync(bunfig, "utf8")) as {
        test?: { preload?: string[] };
      };
      const preloads = (parsed.test?.preload ?? []).map((entry) =>
        resolve(dirname(bunfig), entry),
      );
      expect(preloads).toContain(PRELOAD);
    });
  }

  test("the preload guards playwright-core's WebKit outside CI, and leaves it alone in CI", () => {
    expect(webkitAfterPreload({})).toEqual({ webkit: true, chromium: false });
    expect(webkitAfterPreload({ CI: "true" })).toEqual({
      webkit: false,
      chromium: false,
    });
  }, 30_000);
});
