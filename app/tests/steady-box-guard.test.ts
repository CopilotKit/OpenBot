import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads directory trees, which grow with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A BROWSER TEST THAT PRESSES AT A POINT READS THE POINT ONCE ITS ELEMENT HAS STOPPED MOVING.
 *
 * A finger or a pointer sent to a point (`page.touchscreen`, `page.mouse`, Chromium's
 * `Input.dispatchTouchEvent` or `Input.dispatchMouseEvent`) skips the wait Playwright's own actions
 * make for their element to hold still (https://playwright.dev/docs/actionability, "Stable"). Read
 * from `boundingBox()` while a popup or a pane is still being placed, the point is where the element
 * was: the model picker's touch test (#3602) sent its finger outside the popup that had just moved,
 * which closed it, forty times in a hundred under CI's load. So in a file that presses at points,
 * every box is read through `steadyBox` (tests/support/steady-box.ts), never `boundingBox()`.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/tests", "tests", "desktop/src", "desktop/workbench"];
const HELPER = "tests/support/steady-box.ts";

/** Input sent to a point, with no element for Playwright to wait on. */
const PRESSES_AT_A_POINT =
  /touchscreen\.tap\(|mouse\.(move|down|up|click|dblclick|wheel)\(|Input\.dispatch(Touch|Mouse)Event/;
/** A box read as it is this moment. */
const READS_A_BOX_AT_ONCE = /\.boundingBox\(/;

/** The source without its comments, so a comment that names one is not counted. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function readingBoxesAtOnce(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    const dir = join(REPO, root);
    for (const name of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!/\.tsx?$/.test(name) || name.includes("node_modules")) continue;
      const path = join(dir, name);
      const file = relative(REPO, path);
      if (file === HELPER || path === import.meta.path) continue;
      const source = code(readFileSync(path, "utf8"));
      if (PRESSES_AT_A_POINT.test(source) && READS_A_BOX_AT_ONCE.test(source))
        found.push(file);
    }
  }
  return found.sort();
}

test("a test that presses at a point reads its boxes through steadyBox", () => {
  expect(readingBoxesAtOnce()).toEqual([]);
});

test("the rule finds the touch test's old reading, and not a comment or the helper's way", () => {
  // As model-picker-touch.test.tsx read the stop it then pressed, before.
  const before = `const dot = await shown.locator("[data-slot=slider-stop]").nth(index).boundingBox();
    await page.touchscreen.tap(dot.x, dot.y);`;
  expect(
    PRESSES_AT_A_POINT.test(code(before)) &&
      READS_A_BOX_AT_ONCE.test(code(before)),
  ).toBe(true);
  const now = `const dot = await steadyBox(shown.locator("[data-slot=slider-stop]").nth(index));
    // boundingBox() read it once
    await page.touchscreen.tap(dot.x, dot.y);`;
  expect(READS_A_BOX_AT_ONCE.test(code(now))).toBe(false);
});
