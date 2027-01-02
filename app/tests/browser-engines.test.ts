import { describe, expect, test, setDefaultTimeout } from "bun:test";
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
        "linux",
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
        "linux",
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
        "linux",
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
  // CI's cross-browser list holds only files that open the engine their run selects, or run once:
  // scripts/browser-files.ts puts a file there by that, and scripts/browser-files.test.ts holds it.
});
