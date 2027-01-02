import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  lineAt,
  linesOf,
  type Offence,
  offenceList,
} from "../../tests/support/offences";

// It reads directory trees, which grow with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A BROWSER TEST THAT STYLES THE PAGE ITSELF STYLES IT THROUGH ONE HELPER, AND READS BOXES THROUGH IT.
 *
 * Each browser test that bundled a fixture kept its own `style(page)`: it gathered the classes on
 * the page at that moment (`querySelectorAll("[class]")`) and compiled a stylesheet for those alone.
 * Whatever was drawn after it (a panel opened, a menu shown, a page changed) had no styles, and a
 * test that measured it read an unstyled box: a 16px radio measured 0x0, and the size check passed
 * or failed on nothing. Others built their sheet from a list of classes picked by hand, which missed
 * whatever the list left out.
 *
 * So the app's stylesheet is built in one place, `page-style.ts`, from every class the app's
 * sources name, as the app's build does; and in a file that styles through it, a box is read with
 * `drawnBox`, which styles first and throws on an empty box, never `boundingBox()` at once.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/tests", "tests"];
const HELPER = "app/tests/page-style.ts";

/** The classes on the page gathered, to build a stylesheet from. */
const GATHERS_PAGE_CLASSES = /querySelectorAll\(\s*["'`]\[class\]["'`]\s*\)/;
/** The app's own stylesheet compiled here, with Tailwind. */
const COMPILES_THE_APP = (source: string) =>
  /from\s+["']tailwindcss["']/.test(source) &&
  /["'`]styles\.css["'`]/.test(source);
/** Styles through the helper. */
const STYLES_THROUGH_THE_HELPER = /from\s+["']\.\/page-style["']/;
/** A box read as it is this moment, styled or not. */
const READS_A_BOX_AT_ONCE = /\.boundingBox\(/;
/**
 * A wrapper that calls itself where it meant the helper: a file's own `style(page)` whose body is
 * `style(page)`, the helper's name shadowed, so every call recursed until the stack ran out (the
 * app-presses tests, 1 January). The name it calls is the one it is, not the helper's.
 */
const CALLS_ITSELF =
  /function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)[^{]*\{\s*(?:return\s+)?(?:await\s+)?\1\s*\(/;

/**
 * The source without its comments, so a comment that names one is not counted. A comment's line
 * breaks stay, so a line found in what is left is the file's own line.
 */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** The line each match of `pattern` in `text` starts on. */
const at = (text: string, pattern: RegExp) =>
  linesOf(text, new RegExp(pattern.source, "g"));

/** What's wrong with a file's source, if anything, each with its line. */
function faults(source: string): { line: number; rule: string }[] {
  const text = code(source);
  const found: { line: number; rule: string }[] = [];
  for (const line of at(text, GATHERS_PAGE_CLASSES))
    found.push({
      line,
      rule: "gathers the page's classes: style(page) from ./page-style",
    });
  if (COMPILES_THE_APP(text))
    for (const line of at(text, /from\s+["']tailwindcss["']/))
      found.push({
        line,
        rule: "compiles the app's stylesheet: stylesheet() from ./page-style",
      });
  if (STYLES_THROUGH_THE_HELPER.test(text))
    for (const line of at(text, READS_A_BOX_AT_ONCE))
      found.push({
        line,
        rule: "reads boundingBox() at once: drawnBox(locator) from ./page-style",
      });
  const itself = CALLS_ITSELF.exec(text);
  if (itself)
    found.push({
      line: lineAt(text, itself.index),
      rule: `${itself[1]}() calls itself: import the helper under another name (style as styleApp)`,
    });
  return found;
}

function faulty(): string[] {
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
      for (const fault of faults(readFileSync(path, "utf8")))
        found.push({ file, ...fault });
    }
  }
  return offenceList(found);
}

test("every browser test styles the page and reads its boxes through page-style.ts", () => {
  expect(faulty()).toEqual([]);
});

test("the rule finds the old local style(page), and not a comment or the helper's way", () => {
  // As bot-settings-panel-layout.test.tsx styled its page, before.
  const before = `import { compile } from "tailwindcss";
    const entry = join(APP, "src", "styles.css");
    async function style(page: Page) {
      const classes = await page.evaluate(() =>
        [...document.querySelectorAll("[class]")].flatMap((element) => [...element.classList]),
      );
      await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
    }`;
  expect(faults(before)).toHaveLength(2);
  const readAtOnce = `import { style } from "./page-style";
    await style(page);
    const radio = await page.getByRole("radio").first().boundingBox();`;
  expect(faults(readAtOnce)).toHaveLength(1);
  const now = `import { drawnBox, style } from "./page-style";
    // It used querySelectorAll("[class]") and boundingBox() once.
    await style(page);
    const radio = await drawnBox(page.getByRole("radio").first());`;
  expect(faults(now)).toEqual([]);
  // A file's own style(page) that shadows the helper and calls itself, as app-presses-harness did.
  const shadowed = `async function style(page: Page) {
      await style(page);
    }`;
  expect(faults(shadowed)).toEqual([
    {
      line: 1,
      rule: "style() calls itself: import the helper under another name (style as styleApp)",
    },
  ]);
  const wrapped = `import { style as styleApp } from "./page-style";
    async function style(page: Page) {
      await styleApp(page);
    }`;
  expect(faults(wrapped)).toEqual([]);
});

test("it names every read of a box at once, with its line, past a comment over two lines", () => {
  const twice = `import { style } from "./page-style";
    /* styled
       first */
    const a = await page.getByRole("radio").boundingBox();
    const b = await page.getByRole("button").boundingBox();`;
  expect(faults(twice).map(({ line }) => line)).toEqual([4, 5]);
});
