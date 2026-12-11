import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowserEngines, ownBrowsersAsked } from "./browser-engines";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

describe("browser engine selection", () => {
  for (const [selection, expected] of [
    [undefined, ["chromium"]],
    ["chromium", ["chromium"]],
    ["webkit", ["webkit"]],
    ["chromium,webkit", ["chromium", "webkit"]],
    [" chromium, webkit ", ["chromium", "webkit"]],
  ] as const) {
    test(`${selection ?? "default"} launches only its selected engines`, async () => {
      const calls: { engine: string; options: unknown }[] = [];
      const factory = (engine: string) => ({
        launch: async (options?: { channel?: string }) => {
          calls.push({ engine, options });
          return { engine };
        },
      });
      const opened: [string, { engine: string }][] = [];
      await launchBrowserEngines(
        { chromium: factory("chromium"), webkit: factory("webkit") },
        selection,
        opened,
      );
      expect(calls).toEqual(
        expected.map((engine) => ({
          engine,
          options: engine === "chromium" ? { channel: "chromium" } : undefined,
        })),
      );
      expect(opened).toEqual(expected.map((engine) => [engine, { engine }]));
    });
  }

  test("the caller owns browsers already launched when a later engine fails", async () => {
    const opened: [string, { close: () => void }][] = [];
    let closed = false;
    const chromium = {
      close: () => {
        closed = true;
      },
    };
    await expect(
      launchBrowserEngines(
        {
          chromium: { launch: async () => chromium },
          webkit: {
            launch: async () => {
              throw new Error("WebKit launch failed");
            },
          },
        },
        "chromium,webkit",
        opened,
      ),
    ).rejects.toThrow("WebKit launch failed");
    expect(opened).toEqual([["chromium", chromium]]);
    for (const [, browser] of opened) browser.close();
    expect(closed).toBe(true);
  });

  test("an unsupported selection cannot silently run no browsers", async () => {
    let launched = false;
    const factory = {
      launch: async () => {
        launched = true;
        return {};
      },
    };
    await expect(
      launchBrowserEngines(
        { chromium: factory, webkit: factory },
        "unsupported",
        [],
      ),
    ).rejects.toThrow("Unsupported browser engine");
    expect(launched).toBe(false);
  });
});

/** Built, not written out: a file naming the variable outright is taken for a real-browser test. */
const ASK = ["OPENBOT", "APP", "BROWSER"].join("_");

describe("a file that opens its own browsers", () => {
  test("runs where Chromium is selected, and only when real-browser tests are asked for", () => {
    for (const [env, runs] of [
      [{}, false],
      [{ [ASK]: "1" }, true],
      [{ [ASK]: "1", OPENBOT_APP_ENGINES: "chromium" }, true],
      [{ [ASK]: "1", OPENBOT_APP_ENGINES: "chromium,webkit" }, true],
      [{ [ASK]: "1", OPENBOT_APP_ENGINES: "webkit" }, false],
    ] as const) {
      expect({ env, runs: ownBrowsersAsked(env) }).toEqual({ env, runs });
    }
    expect(() =>
      ownBrowsersAsked({
        [ASK]: "1",
        OPENBOT_APP_ENGINES: "firefox",
      }),
    ).toThrow("Unsupported browser engine: firefox");
  });

  test("CI's cross-browser list: every file opens only the engine its run selects, or runs once", () => {
    // The list runs once per engine. A file that ignored the selection ran in full in both runs:
    // artifacts-screens, the slowest file, twice. Each file must read OPENBOT_APP_ENGINES, launch
    // through launchBrowserEngines, or gate on ownBrowsersAsked.
    const root = join(import.meta.dir, "..", "..");
    const ci = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    const listed = (ci.jobs["app-browser-webkit"]?.steps ?? []).flatMap(
      (step) =>
        (step.run ?? "").match(/app\/tests\/[\w.-]+\.test\.tsx?/g) ?? [],
    );
    expect(listed.length).toBeGreaterThan(50);
    const ignoring = [...new Set(listed)].filter(
      (file) =>
        !/OPENBOT_APP_ENGINES|launchBrowserEngines|ownBrowsersAsked/.test(
          readFileSync(join(root, file), "utf8"),
        ),
    );
    expect(ignoring).toEqual([]);
  });
});
