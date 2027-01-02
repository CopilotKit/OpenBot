import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Offence, offenceList } from "../tests/support/offences";
import { readsOnce } from "./browser-settle";

/**
 * No assertion in code that drives a real browser judges a read of the page taken once, unless an
 * `// at once:` comment above it says one moment is the point (browser-settle.ts says why).
 */

// ci-reads: **/*.ts, **/*.tsx
// It starts git and parses every browser file (scripts/test-timeouts.ts): at least 15 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");

/** A file that drives a real browser: it names Playwright, or asks for a real browser. */
const DRIVES_A_BROWSER =
  /playwright-core|from "playwright"|@playwright\/test|OPENBOT_APP_BROWSER/;

/** Each unexplained read taken once in `text`. */
function unexplained(file: string, text: string): Offence[] {
  if (!DRIVES_A_BROWSER.test(text)) return [];
  return readsOnce(file, text)
    .filter((read) => !read.explained)
    .map((read) => ({
      file,
      line: read.line,
      rule: `${read.method}() read once and judged: await expectSettled(() => ...) reads until it holds, or say why one moment is the point on an "// at once:" comment above it`,
    }));
}

test("no assertion in browser code judges a read of the page taken once, unless it says why", () => {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "*.ts", "*.tsx"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && !file.startsWith("scripts/browser-settle"));
  const found: Offence[] = [];
  for (const file of tracked) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), "utf8");
    } catch {
      continue;
    }
    found.push(...unexplained(file, text));
  }
  expect(offenceList(found)).toEqual([]);
});

test("it names every read taken once, in every file, sorted", () => {
  const browser = `import { chromium } from "playwright-core";\n`;
  const twice = `${browser}expect(await a.count()).toBe(0);\nexpect(await b.isVisible()).toBe(true);\n`;
  expect(
    offenceList([
      ...unexplained("z.test.ts", twice),
      ...unexplained("a.test.ts", twice),
    ]).map((offence) => offence.split(" read once")[0]),
  ).toEqual([
    "a.test.ts:2: count()",
    "a.test.ts:3: isVisible()",
    "z.test.ts:2: count()",
    "z.test.ts:3: isVisible()",
  ]);
});

test("the rule, on the shapes it meets", () => {
  const browser = `import { chromium } from "playwright-core";\n`;
  const at = (body: string) =>
    readsOnce("x.test.ts", browser + body).map((read) => ({
      method: read.method,
      explained: read.explained,
    }));
  // The three that failed in CI: a count, and a count over several lines.
  expect(
    at(`expect(await page.getByText("The Bot's own page").count()).toBe(0);`),
  ).toEqual([{ method: "count", explained: false }]);
  expect(
    at(
      `expect(\n  await dialog\n    .getByRole("button")\n    .count(),\n).toBe(0);`,
    ),
  ).toEqual([{ method: "count", explained: false }]);
  // A state or words, inside a larger value too.
  expect(at(`expect(await button.isVisible()).toBe(true);`)).toEqual([
    { method: "isVisible", explained: false },
  ]);
  expect(at(`expect((await box.innerText()).trim()).toBe("Hi");`)).toEqual([
    { method: "innerText", explained: false },
  ]);
  expect(at(`expect(await link.getAttribute("href")).not.toBe("/");`)).toEqual([
    { method: "getAttribute", explained: false },
  ]);
  // One moment on purpose, said above it.
  expect(
    at(
      `// at once: the row is there before any request ends\nexpect(await row.count()).toBe(1);`,
    ),
  ).toEqual([{ method: "count", explained: true }]);
  // Read again until it holds, a read inside a function of its own, and a value already in hand.
  expect(
    at(`await expectSettled(() => page.getByRole("dialog").count()).toBe(0);`),
  ).toEqual([]);
  expect(
    at(`expect(items.map(async (x) => await x.count())).toHaveLength(2);`),
  ).toEqual([]);
  expect(at(`const n = 2;\nexpect(n).toBe(2);`)).toEqual([]);
  // A page.evaluate is not a read of a locator: what it reads, the test says.
  expect(at(`expect(await page.evaluate(() => 1)).toBe(1);`)).toEqual([]);
});
