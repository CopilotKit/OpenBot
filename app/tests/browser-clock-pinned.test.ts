import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A REAL-BROWSER TEST WHOSE PAGE MAKES ITS TIMES OFF THE REAL CLOCK PINS THE PAGE'S CLOCK.
 *
 * A fixture that makes its data off the page's clock ("a look 2 hours ago", `new Date(Date.now() -
 * 2 * HOUR).toISOString()`) keeps "2 hours ago" true any day, but not which day each time falls on:
 * at midday every time is today's ("10:30 AM"); late in the evening a look in three hours is
 * tomorrow's ("Fri 12:30 AM"), and the screen draws other words. A test drawn on the real clock
 * meets those words only when CI happens to run at that hour. On 11 Dec 2026
 * schedule-clock-layout.test.tsx went red on main with nothing changed, at 04:47 UTC, because the
 * Tasks tab's "Fri 12:15 AM" broke across lines (a real bug, which a run at midday had never drawn).
 *
 * So a browser test whose fixture makes a time off the real clock pins the page's clock to a stated
 * moment, as Playwright recommends (`page.clock.setFixedTime(...)`, or `page.clock.install({ time })`
 * for a test that moves it on: https://playwright.dev/docs/clock), and draws the moments that matter
 * (schedule-clock-layout.test.tsx's midday, late evening and just after midnight).
 *
 * THE ALLOW-LIST is what was on main when this landed, checked both ways: a new test on the real
 * clock fails, and so does a listed one that has since been pinned, so the list only shrinks.
 */
const TESTS = import.meta.dir;

/**
 * A time made off the real clock: `Date.now()` or `new Date()`, written out as a time with
 * `toISOString`, or a moment counted from now (`Date.now() + 165 * 60_000`). The second is how
 * reconnecting-line-layout.fixture.tsx made a usage limit's reset, which the screen says as a time of
 * day ("continuing at 2:03 AM", or "Wed 2:03 AM" past midnight); its test went red on CI at 23:18 UTC
 * on 15 Dec 2026, when the reset fell tomorrow, and the rule's first shape didn't see it.
 */
const REAL_CLOCK = /\bDate\.now\(\)|\bnew Date\(\)/;
const MAKES_A_TIME = /\.toISOString\(\)|\bDate\.now\(\)\s*[+-]/;
/** The page's clock pinned to a moment the test states. */
const PINNED =
  /\.clock\.setFixedTime\(|\.clock\.install\(\s*\{[^}]*\btime\b|\.clock\.setSystemTime\(/;

const ALLOWED = new Set([
  "access-requests-layout.test.tsx",
  "admin-history-sync-layout.test.tsx",
  "admin-request-notify-layout.test.tsx",
  "board-row-layout.test.tsx",
  "bug-reports-layout.test.tsx",
  "chief-of-staff-layout.test.tsx",
  "generated-image-browser.test.tsx",
  "member-rows-long-names.test.tsx",
  "plan-notices-layout.test.tsx",
  "plan-notices-people-layout.test.tsx",
  "plan-notices-trial-layout.test.tsx",
  "proactivity-page-layout.test.tsx",
  "routine-run-now-layout.test.tsx",
  "routines-welcome-layout.test.tsx",
  "sidebar-current-row.test.tsx",
  "tasks-list-layout.test.tsx",
  "too-many-follow-ups.test.tsx",
  "workspace-snapshots-layout.test.tsx",
]);

/**
 * The source without its comments, so a comment that names the clock is not counted. A block
 * comment is one that opens a line: a route's glob in a string (`${ORIGIN}/**`) also reads `/*`,
 * and taken for a comment it hid the clock pinned after it (reconnecting-line-layout.test.tsx,
 * 15 Dec 2026).
 */
function code(text: string): string {
  return text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function onTheRealClock(): string[] {
  const names = readdirSync(TESTS);
  const fixtures = names.filter((name) => {
    if (!/\.fixture\.tsx?$/.test(name)) return false;
    const text = code(readFileSync(join(TESTS, name), "utf8"));
    return REAL_CLOCK.test(text) && MAKES_A_TIME.test(text);
  });
  const found = new Set<string>();
  const self = import.meta.file;
  for (const name of names.filter(
    (one) => /\.test\.tsx?$/.test(one) && one !== self,
  )) {
    const text = readFileSync(join(TESTS, name), "utf8");
    const draws = fixtures.some(
      (fixture) =>
        text.includes(`"${fixture}"`) || text.includes(`'${fixture}'`),
    );
    if (draws && !PINNED.test(code(text))) found.add(name);
  }
  return [...found].sort();
}

test("a browser test whose page makes its times off the real clock pins the page's clock", () => {
  const found = onTheRealClock();
  expect({
    new: found.filter((name) => !ALLOWED.has(name)),
    pinnedSinceListed: [...ALLOWED].filter((name) => !found.includes(name)),
  }).toEqual({ new: [], pinnedSinceListed: [] });
});

test("the rule finds a page on the real clock, and not one pinned", () => {
  // schedule-clock.fixture.tsx makes its times off the page's clock; its test pins it.
  const fixture = code(
    readFileSync(join(TESTS, "schedule-clock.fixture.tsx"), "utf8"),
  );
  expect(REAL_CLOCK.test(fixture) && MAKES_A_TIME.test(fixture)).toBe(true);
  const pinned = readFileSync(
    join(TESTS, "schedule-clock-layout.test.tsx"),
    "utf8",
  );
  expect(PINNED.test(code(pinned))).toBe(true);
  expect(PINNED.test(code(pinned.replaceAll("setFixedTime", "x")))).toBe(false);
});

test("a glob in a string is not a comment: the clock pinned after it is seen", () => {
  const routed = [
    "/** The page. */",
    "async function open() {",
    '  await page.route("http://openbot.test/**", (route) => route.fulfill({}));',
    "  await page.clock.setFixedTime(at);",
    "}",
    // A later comment's close, which the glob's `/*` used to run to.
    "/** The next. */",
  ].join("\n");
  expect(PINNED.test(code(routed))).toBe(true);
  // A comment that only names the pin still doesn't count.
  expect(
    PINNED.test(code("  /*\n   * page.clock.setFixedTime(at)\n   */\n")),
  ).toBe(false);
});
