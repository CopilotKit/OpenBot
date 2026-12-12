import { expect, setDefaultTimeout, test } from "bun:test";
import { parseBuildVariant, viteConfigs } from "../scripts/build";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

test("every build folds the variant in, so no e2e hook survives a release build", () => {
  for (const variant of ["release", "e2e"] as const) {
    const configs = viteConfigs({ variant, root: "/repo" });
    // The pages, the content script, the MAIN-world hook, and the mark on a Bot's tab.
    expect(configs).toHaveLength(4);
    for (const config of configs)
      expect(config.define?.["import.meta.env.RECORDER_VARIANT"]).toBe(
        JSON.stringify(variant),
      );
  }
});

test("the content script, the MAIN-world hook and the Bot's mark are classic IIFE builds", () => {
  const [, content, mainWorld, botMark] = viteConfigs({
    variant: "release",
    root: "/repo",
  });
  for (const config of [content, mainWorld, botMark]) {
    const lib = config?.build?.lib;
    expect(typeof lib === "object" ? lib.formats : undefined).toEqual(["iife"]);
  }
});

test("every IIFE build defines process.env.NODE_ENV so a dependency cannot crash the page", () => {
  const [, content, mainWorld, botMark] = viteConfigs({
    variant: "release",
    root: "/repo",
  });
  for (const config of [content, mainWorld, botMark]) {
    expect(config?.define?.["process.env.NODE_ENV"]).toBe(
      JSON.stringify("production"),
    );
    expect(config?.define?.["import.meta.env.RECORDER_VARIANT"]).toBe(
      JSON.stringify("release"),
    );
  }
});

test("parseBuildVariant accepts only release (default) or e2e", () => {
  expect(parseBuildVariant(undefined)).toBe("release");
  expect(parseBuildVariant("")).toBe("release");
  expect(parseBuildVariant("release")).toBe("release");
  expect(parseBuildVariant("e2e")).toBe("e2e");
  expect(parseBuildVariant("E2E")).toBeNull();
  expect(parseBuildVariant("prod")).toBeNull();
});
