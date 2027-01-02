import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  linesOf,
  type Offence,
  offenceList,
} from "../../tests/support/offences";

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

/**
 * The source without its comments, so a comment that names one is not counted. A comment's line
 * breaks stay, so a line found in what is left is the file's own line.
 */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Each box a file reads at once, with its line, when the file presses at points. */
function boxesReadAtOnce(file: string, text: string): Offence[] {
  const source = code(text);
  if (!PRESSES_AT_A_POINT.test(source)) return [];
  return linesOf(source, /\.boundingBox\(/g).map((line) => ({
    file,
    line,
    rule: "reads boundingBox() at once in a file that presses at points: steadyBox(locator) from tests/support/steady-box.ts",
  }));
}

function readingBoxesAtOnce(): string[] {
  const found: Offence[] = [];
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
      found.push(...boxesReadAtOnce(file, readFileSync(path, "utf8")));
    }
  }
  return offenceList(found);
}

test("a test that presses at a point reads its boxes through steadyBox", () => {
  expect(readingBoxesAtOnce()).toEqual([]);
});

test("it names every box read at once, in every file, with its line, sorted", () => {
  const twice = `await page.touchscreen.tap(1, 2);
    /* read
       then pressed */
    const a = await one.boundingBox();
    const b = await two.boundingBox();`;
  expect(
    offenceList([
      ...boxesReadAtOnce("z.test.tsx", twice),
      ...boxesReadAtOnce("a.test.tsx", twice),
    ]).map((offence) => offence.split(": ")[0]),
  ).toEqual(["a.test.tsx:4", "a.test.tsx:5", "z.test.tsx:4", "z.test.tsx:5"]);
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
