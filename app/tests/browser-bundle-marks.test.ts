import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { browserBuild } from "./browser-bundle";

/*
 * Every bundle a browser test builds reaches the app's brand marks, whether or not the test asked
 * for them. The app reads the marks with Vite's `import.meta.glob`, which Bun.build leaves as a call
 * that throws in the browser, so a screen that started drawing a mark (a model's maker, a harness)
 * broke every layout test whose bundle didn't list the marks plugin: the page never drew, and the
 * test timed out waiting for its title. browserBuild now adds the plugin itself.
 */
describe("a browser test's bundle", () => {
  test("carries the brand marks without being asked", async () => {
    const built = await browserBuild({
      entrypoints: [join(import.meta.dir, "browser-bundle-marks.fixture.ts")],
      target: "browser",
      format: "esm",
    });
    expect(built.success).toBe(true);
    const code = (
      await Promise.all(built.outputs.map((output) => output.text()))
    ).join("\n");
    expect(code).not.toContain("import.meta.glob");
    expect(code).toContain("data:image/svg+xml;base64,");
  }, 60_000);
});
