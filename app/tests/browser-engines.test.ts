import { describe, expect, test } from "bun:test";
import { launchBrowserEngines } from "./browser-engines";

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
