#!/usr/bin/env bun
// scripts/real-clock-bounds.ts
//
// THE REAL-CLOCK GUARD, kept once, here (.github/shared-ci.json, "modules"):
// tests/real-clock-bounds.test.ts holds this repository to it, and another repository that carries
// this one as a submodule imports it from there, at its pin, and holds itself to it the same way.
// Each repository says what it scans and what it allows in its own .github/real-clock-bounds.json:
//
//   { "roots": ["."], "atLeast": { "app/": 1000 }, "present": ["desktop/", "tests/"],
//     "allow": [{ "file", "context", "expression", "reason" }] }
//
//   bun scripts/real-clock-bounds.ts [--root <repository>]   prints what fails, and exits 1 if any
/**
 * NO TEST MAY BOUND A REAL CLOCK THE WAY LOAD CAN BREAK, read off the source rather than run.
 *
 * It walks every test in this repository: the web app, OpenBot Desktop, OpenBot Mobile, shared code,
 * the management agent, the engines, scripts and the root tests.
 *
 * On 10 Dec 2026 a voice-call test went red in the merge queue reading 3,059 seconds against a 3,060
 * minimum. The code was right. The test read the real clock, the call read it again a millisecond
 * later when it started, and the test then pinned Bun's clock at its own reading plus 51 minutes, so
 * the call was a millisecond short of 51 minutes. The code was not wrong; the test asserted a
 * number read off a clock it did not control.
 *
 * Two facts decide which of those numbers can be bounded:
 *
 *   - LOAD ONLY MAKES ELAPSED TIME BIGGER, and only makes the time remaining to a deadline SMALLER.
 *     So `Date.now() - started` may be bounded from below (a real wait never ends early) but an
 *     upper bound on it fails whenever the machine is slow.
 *   - A TIME THE CODE SCHEDULED, read back against `Date.now()`, depends on how long the test took
 *     to read it, and on WHICH clock scheduled it. So `scheduledAt - Date.now()` may not be bounded
 *     either way.
 *
 * What a test does instead, as Bun's, Vitest's and Testing Library's guidance all say: move a fake
 * clock (`jest.useFakeTimers()` / `setSystemTime()` from `bun:test`, https://bun.com/docs/test/dates-times),
 * inject the clock, bracket the action exactly (`before <= scheduledAt - delay <= after`, on the
 * clock that scheduled it), or assert the delay the code asked for and the path that ended the wait
 * rather than how long it took. A test that proves "does not hang" lets a hang meet the test's own
 * timeout instead of measuring it.
 *
 * WHAT IS FLAGGED. A bound matcher (`toBeLessThan`, `toBeLessThanOrEqual`, `toBeGreaterThan`,
 * `toBeGreaterThanOrEqual`, `toBeCloseTo`) on a value derived from a real clock read (`Date.now()`,
 * `performance.now()`, `new Date().getTime()`, `Bun.nanoseconds()`, `process.hrtime`), inline or
 * through a variable assigned in the same file, in brackets scaled or rounded (`(Date.now() -
 * started) / 1000`, `Math.round(performance.now() - t0)`), or as an object's property read back
 * under its key (`return { seconds: (Date.now() - started) / 1000 }`, then `run.seconds`):
 *   - REMAINING (a clock read on the spot is subtracted: `at - Date.now()`): every bound. Against a
 *     clock the test read into a name before acting (`at - before`) it is the exact bracket, and
 *     is not flagged.
 *   - ELAPSED (the clock comes first: `Date.now() - started`): upper bounds and `toBeCloseTo`.
 *   - Inside `Math.abs(…)`: every bound, as it bounds both sides.
 *   - Carried where no binding shows it (`carriedTimes`): handed back by a helper (`return
 *     performance.now() - started`, `return { ms: … }`), kept under an object's key, pushed into
 *     a collection, and read back through `seen.ms`, `Math.max(...samples)` or a `map`. On 11 Dec
 *     2026 a test bounded the slowest of a run of requests that way, and a loaded runner read
 *     172 ms against 158 on pull requests that never touched it.
 * A file that runs on Bun's fake clock (`useFakeTimers(` or `setSystemTime(`) is not scanned for
 * these: there `Date.now()` is the test's own.
 *
 * THE SAME LIMIT BY ANOTHER NAME: A PROMISE RACED AGAINST A TIMER. `Promise.race([work,
 * Bun.sleep(2_000)])` asks "did the work finish within two seconds of real time", which is the
 * bound above with the clock hidden inside a timer, and a loaded runner loses it the same way. It
 * is flagged in two shapes:
 *   - RACE: `Promise.race(…)` or `Promise.any(…)` with a timer among its arms (`Bun.sleep(`,
 *     `setTimeout(`, `scheduler.wait(`), inline or through a name bound to one in the same file
 *     (`const stuck = new Promise((r) => setTimeout(r, 1_000))`). That includes a race only used
 *     to bound a cleanup: a stop that can hang is a bug the hook's own timeout should show.
 *   - WATCHDOG: a hand-made `new Promise((resolve, reject) => …)` that a timer settles AND that
 *     something else settles too (`setTimeout(() => resolve(false), 5_000)` beside
 *     `socket.onopen = () => resolve(true)`): the same race, written out by hand.
 * A promise only a timer settles is a plain sleep, and is not flagged unless it is raced.
 * What a test does instead: await the thing the code does or says (an event, a log line, a state
 * change, a latch the test releases), and let a hang meet the test's own timeout. "Not yet" is
 * asserted on a flag the promise sets when it settles, read after the work it would follow.
 *
 * TWO CLOCKS IN ONE TEST: A FAKE CLOCK PINNED FROM A REAL READ. `setSystemTime()` freezes
 * `Date.now()`. A test that reads the real clock (`const started = Date.now()`), lets the code read
 * it again, then pins the clock at `started + 51 * 60_000` gives the code a start a millisecond or
 * more after `started`, so the code sees less time than the test meant: the voice call's 3,059. It
 * is flagged as CROSS-CLOCK: `setSystemTime(…)` whose argument reads the real clock, inline or
 * through a name bound to one, in a file not on `jest.useFakeTimers()` (where `Date.now()` is
 * already the test's own). What a test does instead: pin the clock to a constant before the code
 * reads it (`setSystemTime(START)`, then `setSystemTime(START + 51 * 60_000)`), or use fake timers
 * and `jest.advanceTimersByTime(…)`.
 *
 * A SCREEN'S WORDS FOR A FIXED DATE, ON THE REAL CLOCK. A screen says a date relative to now ("last
 * used 2 days ago"). A test whose data writes its dates out (`"2026-12-04T10:00:00.000Z"`, in the
 * test or a module it imports from beside it) and asserts those words without pinning the clock
 * passes on the day it is written and fails a week later, when the screen says "last week": on 10
 * Dec 2026, app/tests/settings-tool-cards-mine.test.tsx (fixed by #3438). It is flagged as DATED:
 * a query by a screen's words, or its text read off, that says "ago", "yesterday", "tomorrow", "last
 * week", "in 3 hours" and the like, in a file (with what it imports beside it) that writes a date
 * out, makes none off the real clock, pins no clock, and does not give those words as data itself.
 * What a test does instead: pin the clock near the data's dates (`setSystemTime(NOW)`), or make the
 * data off the clock the screen reads (`new Date(Date.now() - 2 * DAY)`).
 *
 * A TIME MADE OFF THE REAL CLOCK, WRITTEN OUT. Made relative to now ("two hours ago"), a time's
 * words still hang on where now falls: two hours before 01:00 is yesterday, nine days back another
 * week. app/tests/time-text.test.ts (#3409) read `new Date()`, made times off it, and asserted on what
 * its formatters wrote; main went red every night from 00:00 to 02:00 UTC (fixed by #3450). It is
 * flagged as AROUND-NOW: inside a test that asserts something, a formatter of ours (a time word whole
 * at either end of its name: `relativeTime`, `sayClock`, `shortWhen`) given the real clock or a name
 * made from it, in a file that pins no clock. What a test does instead: pin the clock at each point
 * that matters, or hand the formatter a fixed `now`.
 *
 * A START OFF THE REAL CLOCK, ASSUMED TO STAY ON ITS DAY. A start read off the real clock keeps the
 * real time of day, so "a minute later is the same day" holds except in the last minute before
 * midnight. A test of a certificate warning said once a day started an injected clock at
 * `Date.now()`, stepped it a minute and asserted "once a day"; at 23:58 UTC on 11 Dec 2026 the step
 * crossed midnight and CI went red twice. It is flagged as SAME-DAY:
 * in a test that counts days and pins no clock, a move by less than a day of an injected clock
 * (`clock.now = at + 60_000`, `clock.now += 60_000`) the test started from such a name. What a test
 * does instead: start at a named time of day (`Math.floor(Date.now() / DAY) * DAY + DAY / 2`), and
 * give the minute before midnight a case of its own.
 *
 * A RECORDED ANSWER'S END DATES, ON THE REAL CLOCK. A provider's answer recorded for the tests (a
 * model listing whose models each carry a `shutdown_date`) holds dates that were ahead on the day it
 * was recorded. Code that judges them against the real clock (a model past its shutdown date is not
 * offered) is right, and a test that feeds it the recording raw passes until the first of those
 * dates comes, then fails with no change to any code: on 11 Dec 2026 at 00:00 UTC a recorded
 * listing's `"shutdown_date": "2026-12-11"` came due, three tests that picked those models went
 * red, and the same recording held five more such dates. It is flagged as FIXTURE-DATE: a test that
 * reads a recorded file (under a `fixtures`, `testdata` or `recordings` folder) holding an end date
 * (a field naming a retirement, expiry, deprecation, deadline, shutdown, sunset or end of life,
 * given as a date) raw, and hands what it read to code whole or reads that field itself, in a file
 * that pins no clock and gives that code no fixed date to judge by. A test that only picks other
 * fields out of it (`listing.data.map((m) => m.id)`) is not flagged. What a test does instead: pin
 * the clock (`setSystemTime(RECORDED_ON)`), hand the code a fixed "as of" (`classify(listing, id,
 * NOW)` with `NOW` a date written out), or read the recording through a loader that moves its end
 * dates with the clock (`asOfRecording(listing)`: a name that says "as of").
 *
 * A WAIT WITH A DEADLINE OF ITS OWN. On 11 Dec 2026 a test's wait gave up after 5 s of real time and
 * threw, inside a test whose own limit was also 5 s: Bun ended the test first, and the throw landed
 * in the next one as "Unhandled error between tests". A wait's deadline is a second clock racing the
 * test's own limit: shorter, and a loaded runner fails a test that would have passed; the same or
 * longer, and its failure lands after the test, on whatever runs next. It is flagged as DEADLINE, in
 * a test file or a helper beside it:
 *   - `while`/`for`: a loop whose condition compares a real clock read (`while (Date.now() <
 *     deadline)`, `for (; performance.now() < until; )`).
 *   - `if…throw`/`if…return`/`if…break`: an `if` inside a loop that compares one and leaves the loop
 *     (`if (Date.now() > deadline) throw …`).
 * What a test does instead: a shared wait with no clock of its own (tests/support/wait-until.ts:
 * `waitUntil`), which the test's own limit ends, as Playwright's `expect(…).toPass()` does by default
 * (timeout 0, https://playwright.dev/docs/test-assertions). A loop where the time is the behaviour
 * (a hold proving nothing changes for a while, an idle limit under test, a start at a file's top
 * level where no test limit applies) says so in a `// Clock-bound on purpose:` comment and is listed.
 *
 * A CLOCK IN ANOTHER PROCESS. Everything above reads this test's code. A test that starts a process
 * can race the real clock in that process instead, where none of it shows: on 12 Dec 2026 a test of
 * a CI script racing an image's build against its pull handed the script a 1-second grace and a poll
 * every 1, 2, 4 and 8 s, and a stand-in build that slept, then asserted what happened after the
 * race; on a loaded runner a poll landed on
 * the other side of the build's end and the test counted a request too many, and another timed out
 * at its limit. Nothing here saw it, because the clock was in the shell. Two shapes:
 *   - CHILD-TIMER: a length of time handed to a child in its environment (a setting named for one:
 *     `…_SECONDS`, `…_MS`, `…_TIMEOUT`, `…_GRACE`, `…_DELAY`, `…_INTERVAL`, `…_SCHEDULE`, `…_POLL`,
 *     `…_WAIT`), written in the file, that can end inside the test: more than nothing, and less than
 *     the file's own limit (`setDefaultTimeout`, or bun's 5 s).
 *   - SHELL-TIMER: shell the test writes (a stand-in's script, a step it runs) that waits a length of
 *     real time the test can live to see: a bare `sleep`, one in a counted `for` loop, a `timeout`,
 *     or one whose length the test cannot read (`sleep "$DELAY"`). A `sleep` inside a `while` or
 *     `until` is a poll on a condition and is not flagged.
 * What a test does instead, as the leaders' guidance on sleeps in tests says (Salesforce's flaky-test
 * study, Playwright's auto-waiting, Cypress's no-unnecessary-waiting rule, Awaitility): set the order
 * with events. A stand-in that is held until the test lets it go (a file it waits for), a timer of
 * nothing (it fires at once) or of longer than the test (it never fires), and a wait on what the
 * child says. A test whose subject is the timer itself (a give-up after N seconds of a stand-in held
 * forever, the only real time in the test) says so on the line, or the line before it or its
 * object or script: `// Timed on purpose: <why>` (in shell, `# Timed on purpose: <why>`).
 *
 * A CLOCK IN THE CODE UNDER TEST. A test can hand the code it tests a short lifetime and then sleep
 * real time beside it: on 12 Dec 2026 a test gave a sign-in request `ttlMs: 40`, slept 25 ms, then
 * took it over and expected it still open. On a loaded runner the sleep and the work around it
 * passed 40 ms, the request had ended, and the test failed with no change to any code. Nothing above
 * saw it: no clock is read, no promise is raced, and the timer is in this process, not a child. It
 * is flagged as CODE-TIMER: a real sleep (`Bun.sleep(n)`, `new Promise((r) => setTimeout(r, n))`, a
 * helper that sleeps for the length it is given, `setTimeout(n)` from node:timers/promises) shorter
 * than a lifetime the same test hands to code (a key named for a length of time, `ttlMs`, `leaseMs`,
 * `handoverTimeoutMs`, `TTL_MS`, in an object given to a call, written out and shorter than the
 * test's own limit) and no less than a quarter of it. The test needs the sleep and everything
 * around it to end before the lifetime does, and load decides. A sleep longer than the lifetime is
 * not flagged (load only makes it longer, so it still outlasts it), nor a runner's own limit (a
 * `timeout` given to `test`, `waitFor` or `toPass`). What a test does instead: set the clock the code
 * reads (`setSystemTime(START)`, then `setSystemTime(START + 25)`, https://bun.com/docs/test/dates-times),
 * move fake timers (`jest.advanceTimersByTime`), or hand the code a clock; where no fake clock reaches
 * (a database's own `now()`), give the code a lifetime that cannot end inside the test (none, or
 * longer than the test) and wait on what it does. A sleep that is the subject says so: `// Timed on
 * purpose: <why>`.
 *
 * A TIME THE DATABASE STAMPED, AGAINST THIS PROCESS'S CLOCK. A row's `createdAt` is the database's
 * `now()`, on the database's clock; `new Date()` and `Date.now()` are this process's. They are two
 * clocks: Postgres in a container or a VM runs behind its host after the host sleeps (the VM's clock
 * is not kept in step while it is suspended, https://blog.podman.io/?p=182), and in CI it shares the
 * runner's. On 1 Jan 2027 a test that read its trail row back with `createdAt >= since`, `since` a
 * `new Date()` taken just before the change, found nothing on every local run against a database in
 * a VM and passed in CI. A second of slack (`Date.now() - 1000`) only moves the line. It is
 * flagged as DB-CLOCK: a database-stamped time (a row's `createdAt` or `created_at`, or `now()`,
 * `clock_timestamp()` and `current_timestamp` in SQL; not `updatedAt`, which code often sets on its
 * own clock) compared with this process's clock
 * (`new Date()` or `Date.now()`, inline or through a name bound to one in the same file):
 *   - in a query's comparison (`gte(`, `gt(`, `lte(`, `lt(`, `between(`) whose column is such a time;
 *   - in SQL written in a template (`${table.createdAt} >= ${since}`, `created_at > ${since}`);
 *   - as a bound in an assertion (`expect(row.createdAt).toBeGreaterThanOrEqual(before)`).
 * What a test does instead: read the bound on the database's own clock (`select clock_timestamp()`,
 * as a shared `databaseNow(database)` helper does), or find its rows by what it wrote (their ids)
 * rather than by when. A time handed to a helper in another file is not followed.
 *
 * THE ALLOW-LIST is checked both ways: a new offence fails, and so does a listed one that has since
 * been fixed, so the list only shrinks.
 */
import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Role =
  | "elapsed"
  | "remaining"
  | "two-sided"
  | "race"
  | "watchdog"
  | "cross-clock"
  | "dated"
  | "around-now"
  | "same-day"
  | "fixture-date"
  | "deadline"
  | "child-timer"
  | "shell-timer"
  | "code-timer"
  | "db-clock";
export type Offence = {
  file: string;
  line: number;
  role: Role;
  matcher: string;
  expression: string;
  context: string[];
};

const CLOCK =
  /Date\.now\(\)|performance\.now\(\)|new Date\(\)\.(?:getTime|valueOf)\(\)|Bun\.nanoseconds\(\)|process\.hrtime(?:\.bigint)?\(/;
const UPPER = new Set(["toBeLessThan", "toBeLessThanOrEqual", "toBeCloseTo"]);
const LOWER = new Set(["toBeGreaterThan", "toBeGreaterThanOrEqual"]);
const FAKE_CLOCK = /\b(?:useFakeTimers|setSystemTime)\s*\(/;
const FAKE_TIMERS = /\buseFakeTimers\s*\(/;

/**
 * Line and block comments blanked, every other byte position left alone, so line numbers are those
 * of the real file. Strings are copied through, so a `"// not a comment"` survives.
 */
function stripComments(text: string): string {
  // Built from slices of the text, not a byte at a time: the walk is the same, and a file's code is
  // copied in runs (the guard reads a few thousand files, each once).
  const out: string[] = [];
  let kept = 0; // Everything before this is in `out`.
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === c) {
          j++;
          break;
        }
        if (c !== "`" && text[j] === "\n") break;
        j++;
      }
      // A string is copied through; an escape at the very end can step past it.
      i = Math.min(j, text.length);
    } else if (c === "/" && text[i + 1] === "/") {
      out.push(text.slice(kept, i));
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      out.push(" ".repeat(stop - i));
      i = kept = stop;
    } else if (c === "/" && text[i + 1] === "*") {
      out.push(text.slice(kept, i));
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out.push(text.slice(i, stop).replace(/[^\n]/g, " "));
      i = kept = stop;
    } else i++;
  }
  out.push(text.slice(kept));
  return out.join("");
}

/** String and template contents blanked (holes kept), so a clock named in a message is not code. */
function blankLiterals(text: string): string {
  // Built from slices, as `stripComments` is: code outside a literal is copied in runs.
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let next = i;
    while (
      next < text.length &&
      text[next] !== '"' &&
      text[next] !== "'" &&
      text[next] !== "`"
    )
      next++;
    out.push(text.slice(i, next));
    if (next >= text.length) break;
    const quote = text[next];
    out.push(quote);
    let j = next + 1;
    while (j < text.length && text[j] !== quote) {
      if (quote !== "`" && text[j] === "\n") break;
      if (text[j] === "\\") {
        out.push("  ");
        j += 2;
        continue;
      }
      if (quote === "`" && text[j] === "$" && text[j + 1] === "{") {
        const end = closerOf(text, j + 1);
        const stop = end < 0 ? text.length : end + 1;
        out.push(text.slice(j, stop));
        j = stop;
        continue;
      }
      out.push(text[j] === "\n" ? "\n" : " ");
      j++;
    }
    if (text[j] === quote) {
      out.push(quote);
      j++;
    }
    i = j;
  }
  return out.join("");
}

/**
 * One file as every scanner reads it: comments blanked, then literals, and its tests' spans. Each
 * scanner used to make these itself, eleven times a file, and that was most of the guard's time
 * (17 Dec 2026: 12 s of CPU over this repository and 26 s over one that carries it, which a 2-core
 * runner beside other tests took past the whole-tree test's 60 s). Made once per file now, as ESLint
 * parses a file once and runs every rule over that one tree
 * (https://eslint.org/docs/latest/contribute/architecture/). The last file is kept, so the scanners
 * `scanTree` runs over one file in turn share it; a different source makes it again.
 */
type Prepared = {
  source: string;
  stripped: string;
  code: string;
  contexts?: Context[];
  /** Each bracket's closer in `code`, as `closerOf` finds it (-1 for none); found in one pass. */
  closers?: Int32Array;
};
let prepared: Prepared | undefined;
function prepare(source: string): Prepared {
  if (prepared?.source !== source) {
    const stripped = stripComments(source);
    prepared = { source, stripped, code: blankLiterals(stripped) };
  }
  return prepared;
}
/** The tests' spans of a prepared file, found once. */
const contextsFor = (file: Prepared) =>
  (file.contexts ??= contextsOf(file.code, file.stripped));

const OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * Every bracket's closer in a file's code, in one pass: what `closerOf` would find from each, -1
 * where it finds none. A wrong closer ends every bracket still open (from each of them, `closerOf`
 * meets it before its own), and a bracket never closed has none.
 */
function closersIn(code: string): Int32Array {
  const closers = new Int32Array(code.length).fill(-1);
  const open: number[] = [];
  for (let i = 0; i < code.length; i++) {
    const c = code[i] as string;
    if (OPEN[c]) open.push(i);
    else if (c === ")" || c === "]" || c === "}") {
      if (open.length === 0) continue;
      const at = open[open.length - 1] as number;
      if (OPEN[code[at] as string] === c) {
        open.pop();
        closers[at] = i;
      } else open.length = 0;
    }
  }
  return closers;
}

/**
 * Where a bracket of the prepared file's own code closes, read off its table, or undefined for any
 * other text. Scanning to the closer from every assignment, call and test of a file made the guard
 * quadratic in how deep a file nests (17 Dec 2026).
 */
function knownCloser(code: string, open: number): number | undefined {
  if (prepared === undefined || code !== prepared.code) return undefined;
  if (!OPEN[code[open] as string]) return undefined;
  prepared.closers ??= closersIn(code);
  return prepared.closers[open];
}

function closerOf(code: string, open: number): number {
  const known = knownCloser(code, open);
  if (known !== undefined) return known;
  const stack: string[] = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (OPEN[c]) stack.push(OPEN[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

function lineOf(code: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (code[i] === "\n") n++;
  return n;
}

/** The top-level `a - b` of an expression, if it has one: [left, right]. */
function topLevelMinus(expr: string): [string, string] | null {
  // Something before it, not only spaces: found once, not by trimming all before each `-`.
  const first = expr.search(/\S/);
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (OPEN[c]) depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (
      c === "-" &&
      depth === 0 &&
      expr[i + 1] !== "-" &&
      expr[i - 1] !== "-" &&
      expr[i + 1] !== "=" &&
      first !== -1 &&
      first < i
    )
      return [expr.slice(0, i), expr.slice(i + 1)];
  }
  return null;
}

/** The end of the expression that starts at `from`: the first top-level `;` or `,`, or its closer. */
function expressionEnd(code: string, from: number): number {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (OPEN[c]) {
      // A bracket that closes cleanly holds no top-level `;` or `,`, and leaves the depth as it was:
      // step over it.
      const close = knownCloser(code, i);
      if (close !== undefined && close >= 0) {
        i = close;
        continue;
      }
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === ",")) return i;
  }
  return code.length;
}

/** Formatting is not identity: whitespace and a trailing comma before a closer go. */
const squash = (s: string) => s.replace(/\s+/g, "").replace(/,([)\]}])/g, "$1");

const word = (name: string) =>
  new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`);

const ASSIGNMENT =
  /(?:\b(?:const|let|var)\s+|(?<![\w$.=!<>])(?=[A-Za-z_$][\w$]*\s*=[^=>]))([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=(?!=|>)/g;

/** Names bound to a bare real-clock read: `const started = Date.now()`. */
function clockNamesIn(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    const expr = code.slice(from, expressionEnd(code, from));
    if (new RegExp(`^\\s*(?:${CLOCK.source})[^-+*/]*$`).test(expr))
      names.add(m[1]);
  }
  return names;
}

/** The top-level items of a list: `a, f(b, c), ...d` is `a`, `f(b, c)` and `...d`. */
function topLevelItems(list: string): string[] {
  const items: string[] = [];
  for (let from = 0; from < list.length; ) {
    const end = expressionEnd(list, from);
    items.push(list.slice(from, end));
    if (end >= list.length || list[end] !== ",") break;
    from = end + 1;
  }
  return items.filter((item) => item.trim() !== "");
}

/** An expression cut at each top-level operator given: `a * 3 + 30` by `+` is `a * 3` and `30`. */
function topLevelOperands(expr: string, ops: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  // Whether anything but spaces has come since `from`: kept as it goes, not by trimming each time.
  let something = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (OPEN[c]) depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (
      depth === 0 &&
      ops.includes(c) &&
      !"=*/+-".includes(expr[i + 1] ?? "") &&
      !"=*/+-".includes(expr[i - 1] ?? "") &&
      something
    ) {
      out.push(expr.slice(from, i));
      from = i + 1;
      something = false;
      continue;
    }
    if (!something && /\S/.test(c)) something = true;
  }
  out.push(expr.slice(from));
  return out;
}

/**
 * A function declaration's body, given its parameters' `(`: the `{ … }` after them and after any
 * return type, which may hold braces of its own (`: Promise<{ ms: number }>`).
 */
function functionBody(code: string, paramsOpen: number): string | null {
  const paramsClose = closerOf(code, paramsOpen);
  if (paramsClose < 0) return null;
  // Its body, or a return type and then its body: anything else was a call, not a declaration.
  if (!/^\s*[{:]/.test(code.slice(paramsClose + 1))) return null;
  let angles = 0;
  for (let i = paramsClose + 1; i < code.length; i++) {
    const c = code[i];
    if (c === "<") angles++;
    else if (c === ">" && code[i - 1] !== "=") angles--;
    else if (c === "(" || c === "[") {
      const close = closerOf(code, i);
      if (close < 0) return null;
      i = close;
    } else if (c === "{") {
      const close = closerOf(code, i);
      if (close < 0) return null;
      // A type's braces are followed by more of the type, or by the body itself.
      const next = code.slice(close + 1).trimStart()[0];
      if (angles > 0 || (next !== undefined && "{|&[>".includes(next))) {
        i = close;
        continue;
      }
      return code.slice(i, close + 1);
    } else if (angles === 0 && ";,)}".includes(c)) return null;
  }
  return null;
}

/** A cast at the end of a value: ` as const`, ` satisfies Timing[]`. */
const CAST = /\s+(?:as|satisfies)\s+[\w$.<>[\]\s|]+$/;
const CAST_CHAR = /[\w$.<>[\]\s|]/;
/**
 * The value without a cast at its end. Every character of a cast is one a cast's type may hold, so
 * the cast lies in the run of those at the value's end, and only that run is searched: the regex over
 * a whole long value tried it at every space (17 Dec 2026: over half of the guard's time on a large
 * test file).
 */
function withoutCast(value: string): string {
  let tail = value.length;
  while (tail > 0 && CAST_CHAR.test(value[tail - 1] as string)) tail--;
  return value.slice(0, tail) + value.slice(tail).replace(CAST, "");
}

/** A function as a value, up to its body: `async (path) => `, `({ took }) => `, `function () `. */
const FUNCTION_VALUE =
  /^\s*(?:async\s*)?(?:function\b[^(]*\([^)]*\)[^{]*|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]*)?=>)/;
/** Calls that hand back what they were given, or one of its items, or the biggest or smallest. */
const KEEPS =
  /^(?:Math\s*\.\s*(?:max|min|round|floor|ceil|trunc)|Number|Promise\s*\.\s*all)$/;
/** A collection's methods that hand back its own items. */
const ITEMS = new Set([
  "sort",
  "toSorted",
  "slice",
  "filter",
  "at",
  "reverse",
  "toReversed",
  "concat",
  "find",
  "findLast",
  "flat",
  "pop",
  "shift",
]);

/**
 * HOW LONG SOMETHING TOOK, CARRIED WHERE A NAME'S BINDING DOESN'T SHOW IT. On 11 Dec 2026 a test
 * bounded the slowest of a run of requests at three times their usual time plus 30 ms, and a
 * loaded runner read 172 ms against 158, twice in a day, on pull requests that never touched it.
 * Its elapsed time came back from a helper (`async function request() { … return
 * performance.now() - started }`), into an object (`during.push({ at, took: await request() })`),
 * and out through `Math.max(...during.map(({ took }) => took))`: no name in the test was bound to
 * a clock difference, so nothing here saw it.
 *
 * So a value is followed, to a fixed point, through:
 *   - a helper, by what it hands back: `function timed() { … return performance.now() - t }`, the
 *     same bound to a name, or a method of that name (`server.timed()`);
 *   - an object's key, by its value: `return { response, ms: performance.now() - started }`, then
 *     `seen.ms`, `const { ms: took } = …`, or `({ took }) => took`;
 *   - a collection, by what is pushed into it (`samples.push(await timed())`), its items
 *     (`samples[3]`, `samples.sort()`, `for (const s of samples)`), and what a `map` makes of them;
 *   - `Math.max`, `Math.min`, rounding, `Number(…)`, `Promise.all(…)`, arithmetic, `await`, `as`,
 *     and the left of a `??` or `||`.
 * Only a value that IS the time is followed: a helper whose body merely uses one, or an object that
 * holds one among other things, is not a time itself, and neither is a count of a collection
 * (`samples.length`). A clock less a constant (`Date.now() - 60_000`) is a time an hour back, not
 * how long something took, and is not carried.
 *
 * Returns the role of a value, as an expression in this file. Names are learned afresh here, not
 * taken from the bindings above, which take a clock less a constant for elapsed time.
 */
function carriedTimes(
  code: string,
  clockNames: Set<string>,
): (value: string) => Role | null {
  const names = new Map<string, Role>();
  const keys = new Map<string, Role>();
  const helpers = new Map<string, Role>();
  /** Every function this file defines by a name of its own. */
  const ours = new Set<string>();
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    if (FUNCTION_VALUE.test(code.slice(from, expressionEnd(code, from))))
      ours.add(m[1]);
  }
  for (const f of code.matchAll(
    /(?<![\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
  ))
    ours.add(f[1]);

  const strip = (value: string): string => {
    let e = value.trim();
    for (let again = true; again; ) {
      again = false;
      const before = e;
      e = withoutCast(
        e.replace(/^(?:await\b|\.\.\.|\+(?!\+))\s*/, "").replace(/!$/, ""),
      ).trim();
      if (e.startsWith("(") && closerOf(e, 0) === e.length - 1)
        e = e.slice(1, -1).trim();
      // The left of a fallback: `ping?.atMs ?? Infinity`.
      if (/\?\?|\|\|/.test(e)) {
        // Each two-character operator as one mark and a space, so positions stay those of `e`.
        const at = topLevelOperands(
          e.replace(/\?\?|\|\|/g, "\u0001 "),
          "\u0001",
        );
        if (at.length > 1) e = e.slice(0, at[0].length).trim();
      }
      again = e !== before;
    }
    return e;
  };

  /** What a function hands back, given what follows its head: a `{ … }` body or an expression. */
  const handsBack = (body: string, depth: number): Role | null => {
    const b = body.trim();
    if (!b.startsWith("{")) return valueRole(b, depth);
    for (const r of b.matchAll(/(?<![\w$.])return\b/g)) {
      const from = (r.index as number) + r[0].length;
      const role = valueRole(b.slice(from, expressionEnd(b, from)), depth);
      if (role) return role;
    }
    return null;
  };

  const valueRole = (value: string, depth = 0): Role | null => {
    if (depth > 12) return null;
    const e = strip(value);
    if (e === "" || e.startsWith("{")) return null;
    const minus = topLevelMinus(e);
    if (minus) {
      const [left, right] = minus;
      if (CLOCK.test(left) || clockNames.has(left.trim()))
        return /[a-z]/.test(right) ? "elapsed" : null;
      if (CLOCK.test(right)) return "remaining";
      return valueRole(left, depth + 1);
    }
    for (const ops of ["+", "*/"]) {
      const operands = topLevelOperands(e, ops);
      if (operands.length > 1) {
        for (const operand of operands) {
          const role = valueRole(operand, depth + 1);
          if (role) return role;
        }
        return null;
      }
    }
    const fn = FUNCTION_VALUE.exec(e);
    if (fn) return null;
    // A list of them: `[...pausedAfter, ...resumedAfter]`.
    if (e.startsWith("[") && closerOf(e, 0) === e.length - 1) {
      for (const item of topLevelItems(e.slice(1, -1))) {
        const role = valueRole(item, depth + 1);
        if (role) return role;
      }
      return null;
    }

    // A name, or a bracketed value, then reads of it: `took`, `seen.ms`, `samples[3]`,
    // `timed(path)`, `xs.map(cb)`, `(await timed(path)).ms`.
    let at: number;
    /** The role of what has been read so far. */
    let role: Role | null;
    /** The name a call at this point calls, and the dotted path to it while it is only names. */
    let callee: string | null;
    let path: string | null;
    const head = /^(?:new\s+)?([A-Za-z_$][\w$]*)/.exec(e);
    if (head) {
      at = head[0].length;
      role = names.get(head[1]) ?? keys.get(head[1]) ?? null;
      callee = head[1];
      path = head[1];
    } else if (e.startsWith("(")) {
      const close = closerOf(e, 0);
      if (close < 0) return null;
      at = close + 1;
      role = valueRole(e.slice(1, close), depth + 1);
      callee = null;
      path = null;
    } else return null;
    /** Whether what has been read so far is something with items: a call's `this`. */
    let held: Role | null = null;
    for (;;) {
      const rest = e.slice(at);
      const prop = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(rest);
      if (prop) {
        at += prop[0].length;
        held = role;
        callee = prop[1];
        path = path === null ? null : `${path}.${prop[1]}`;
        role = prop[1] === "length" ? null : (keys.get(prop[1]) ?? null);
        continue;
      }
      const open = /^\s*(?:\?\.)?([[(])/.exec(rest);
      if (!open) break;
      const openAt = at + open[0].length - 1;
      const close = closerOf(e, openAt);
      if (close < 0) return null;
      const inside = e.slice(openAt + 1, close);
      at = close + 1;
      const name = callee;
      const dotted = path;
      callee = null;
      path = null;
      // An item of it keeps its role: `samples[3]`.
      if (open[1] === "[") continue;
      // A call.
      const args = topLevelItems(inside);
      if (dotted !== null && KEEPS.test(dotted)) {
        role = null;
        for (const arg of args) role ??= valueRole(arg, depth + 1);
      } else if (name === "map" || name === "flatMap") {
        const cb = args[0] ? FUNCTION_VALUE.exec(args[0]) : null;
        role = cb ? handsBack(args[0].slice(cb[0].length), depth + 1) : null;
      } else if (dotted === "Array.from") {
        const cb = args[1] ? FUNCTION_VALUE.exec(args[1]) : null;
        role = cb
          ? handsBack(args[1].slice(cb[0].length), depth + 1)
          : valueRole(args[0] ?? "", depth + 1);
      } else if (name !== null && ITEMS.has(name) && held !== null) {
        // `samples.sort(…)`, `samples.at(-1)`: its own items.
        role = held;
      } else if (name !== null && helpers.has(name))
        role = helpers.get(name) ?? null;
      else if (name !== null && dotted === name && ours.has(name)) {
        // A helper of this file's own handed one, and handing back what it makes of it:
        // `p95(during.map((each) => each.ms))`.
        role = null;
        for (const arg of args) role ??= valueRole(arg, depth + 1);
      } else role = null;
      held = null;
    }
    return e.slice(at).trim() === "" ? role : null;
  };

  const learn = (into: Map<string, Role>, name: string, role: Role | null) => {
    if (!role || into.has(name)) return false;
    into.set(name, role);
    return true;
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of code.matchAll(ASSIGNMENT)) {
      const from = (m.index as number) + m[0].length;
      const value = code.slice(from, expressionEnd(code, from));
      const fn = FUNCTION_VALUE.exec(value);
      if (fn)
        grew =
          learn(helpers, m[1], handsBack(value.slice(fn[0].length), 0)) || grew;
      else grew = learn(names, m[1], valueRole(value)) || grew;
    }
    for (const f of code.matchAll(
      /(?<![\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^()]*?>)?\s*\(/g,
    )) {
      const body = functionBody(code, (f.index as number) + f[0].length - 1);
      if (body) grew = learn(helpers, f[1], handsBack(body, 0)) || grew;
    }
    // A method of an object, by its name: `{ async timed(path) { … return performance.now() - t } }`.
    for (const f of code.matchAll(
      /(?<=[{,;]\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/g,
    )) {
      if (/^(?:if|for|while|switch|catch|function|return)$/.test(f[1]))
        continue;
      const body = functionBody(code, (f.index as number) + f[0].length - 1);
      if (body) grew = learn(helpers, f[1], handsBack(body, 0)) || grew;
    }
    // An object's key, by its value, and a key set on an object.
    for (const k of code.matchAll(
      /(?<=[{,]\s*)([A-Za-z_$][\w$]*)\s*:(?![:=])|(?<![\w$])[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/g,
    )) {
      const from = (k.index as number) + k[0].length;
      const value = code.slice(from, expressionEnd(code, from));
      const fn = FUNCTION_VALUE.exec(value);
      if (fn)
        grew =
          learn(
            helpers,
            k[1] ?? k[2],
            handsBack(value.slice(fn[0].length), 0),
          ) || grew;
      else grew = learn(keys, k[1] ?? k[2], valueRole(value)) || grew;
    }
    // A collection, by what is pushed into it.
    for (const p of code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*(?:push|unshift)\s*\(/g,
    )) {
      const open = (p.index as number) + p[0].length - 1;
      const close = closerOf(code, open);
      if (close < 0) continue;
      for (const item of topLevelItems(code.slice(open + 1, close)))
        grew = learn(names, p[1], valueRole(item)) || grew;
    }
    // Its items, one at a time.
    for (const f of code.matchAll(
      /\bfor\s*(?:await\s*)?\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\b/g,
    )) {
      const close = closerOf(code, code.indexOf("(", f.index as number));
      const from = (f.index as number) + f[0].length;
      if (close > from)
        grew = learn(names, f[1], valueRole(code.slice(from, close))) || grew;
    }
    // A key taken out under a name of its own: `const { ms: took } = …`.
    for (const d of code.matchAll(/\b(?:const|let|var)\s*\{([^{}]*)\}\s*=/g))
      for (const item of topLevelItems(d[1])) {
        const pair = /^\s*([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)/.exec(
          item,
        );
        if (pair)
          grew = learn(names, pair[2], keys.get(pair[1]) ?? null) || grew;
      }
  }
  return (value) => valueRole(value);
}

export function offencesIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_CLOCK.test(stripped)) return [];
  if (!CLOCK.test(code)) return [];

  // Names bound to a bare clock read (`const started = Date.now()`), and names bound to a
  // difference involving one, with its role.
  const clockNames = new Set<string>();
  const derived = new Map<string, Role>();
  const mentions = (s: string) =>
    CLOCK.test(s) || [...clockNames].some((n) => word(n).test(s));
  /**
   * `nested`: the expression sits inside brackets of a larger one, where only a difference between
   * two clock readings counts (`(Date.now() - started) / 1000`), not a time made off one
   * (`iso(NOW - 60_000)`, a fixture's date).
   */
  const roleOf = (expr: string, nested = false): Role | null => {
    const e = expr.trim();
    if (/\bMath\.abs\s*\(/.test(e) && CLOCK.test(e)) return "two-sided";
    let inner = e;
    while (inner.startsWith("(") && closerOf(inner, 0) === inner.length - 1)
      inner = inner.slice(1, -1).trim();
    const parts = topLevelMinus(inner);
    if (parts) {
      const [left, right] = parts;
      if (mentions(left) && (!nested || mentions(right))) return "elapsed";
      // `at - Date.now()` read after the fact is remaining time. `at - before`, against a clock
      // read the test took BEFORE the action, is the exact bracket and is left alone.
      if (CLOCK.test(right)) return "remaining";
    }
    // The same difference inside brackets, scaled or handed to a call: `(Date.now() - started) /
    // 1000`, `Math.round(performance.now() - from)`, `(at.getTime() - Date.now()) / 60_000`. Load
    // moves it just the same. FOUND (12 Dec 2026): `(Date.now() - started) / 1000`, carried out as
    // `readySeconds` and bounded below 4, went red on a busy runner, and no rule here saw it.
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] !== "(" && inner[i] !== "[") continue;
      const close = closerOf(inner, i);
      if (close < 0) break;
      const role = roleOf(inner.slice(i + 1, close), true);
      if (role) return role;
      i = close;
    }
    if (nested) return null;
    // A name derived from one, used again: `took / 1000`, `wait`, or carried out in an object
    // under its own name and read back as a property (`return { answerMs }`, `opening.answerMs`).
    for (const [name, role] of derived)
      if (
        new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(e)
      )
        return role;
    return null;
  };
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    const expr = code.slice(from, expressionEnd(code, from));
    if (new RegExp(`^\\s*(?:${CLOCK.source})[^-+*/]*$`).test(expr)) {
      clockNames.add(m[1]);
      continue;
    }
    const role = roleOf(expr);
    if (role) derived.set(m[1], role);
  }
  // And a property an object literal gives one, read back under its key: `return { seconds:
  // (Date.now() - started) / 1000 }`, then `expect(run.seconds)`. Only a difference between two
  // clock readings, as inside brackets: a fixture's `{ startedAt: now - 2_000 }` is a date.
  for (const m of code.matchAll(/[{,]\s*([A-Za-z_$][\w$]*)\s*:(?!:)/g)) {
    const from = (m.index as number) + m[0].length;
    const role = roleOf(code.slice(from, expressionEnd(code, from)), true);
    if (role) derived.set(m[1], role);
  }
  // And a time carried through a helper's return, a collection, Math.max or a destructuring, which
  // no binding shows (`carriedTimes`).
  const carried = carriedTimes(code, clockNames);

  const contexts = contextsFor(read);

  const found: Offence[] = [];
  for (const m of code.matchAll(/\bexpect\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const chain = /^((?:\s*\.\s*[A-Za-z_$][\w$]*)+)\s*\(/.exec(
      code.slice(close + 1),
    );
    if (!chain) continue;
    const parts = chain[1]
      .split(".")
      .map((p) => p.trim())
      .filter(Boolean);
    const matcher = parts[parts.length - 1];
    if (!UPPER.has(matcher) && !LOWER.has(matcher)) continue;
    const subject = code.slice(open + 1, close).split(",")[0];
    const role =
      roleOf(subject) ??
      carried(topLevelItems(code.slice(open + 1, close))[0] ?? "");
    if (!role) continue;
    if (role === "elapsed" && LOWER.has(matcher)) continue;
    const argClose = closerOf(code, close + chain[0].length);
    found.push({
      file,
      line: lineOf(code, m.index as number),
      role,
      matcher,
      expression: squash(
        stripped.slice(
          m.index as number,
          argClose < 0 ? close + 1 : argClose + 1,
        ),
      ),
      context: contextAt(contexts, m.index as number),
    });
  }
  return found;
}

type Context = { start: number; end: number; name: string };
/** Each `describe`/`test`/`it` block's span and its name, as written. */
function contextsOf(code: string, stripped: string): Context[] {
  const contexts: Context[] = [];
  for (const m of code.matchAll(
    /(?<![.\w$])(?:describe|test|it)(?:\s*\.\s*\w+)*\s*\(/g,
  )) {
    const open = (m.index as number) + m[0].length - 1;
    const end = closerOf(code, open);
    if (end < 0) continue;
    // The first argument, cut where the blanked code has its first top-level comma, so a comma
    // inside the quoted name does not cut it short.
    const firstEnd = expressionEnd(code, open + 1);
    const name = stripped
      .slice(open + 1, firstEnd)
      .trim()
      .replace(/\s+/g, " ");
    contexts.push({ start: m.index as number, end, name });
  }
  return contexts;
}
const contextAt = (contexts: Context[], at: number) =>
  contexts.filter((c) => c.start <= at && c.end >= at).map((c) => c.name);

/** A real timer: Bun's sleep, a `setTimeout` (global or `node:timers/promises`), or `scheduler.wait`. */
const TIMER =
  /\bBun\s*\.\s*sleep\s*\(|\bsetTimeout\s*\(|\bscheduler\s*\.\s*wait\s*\(/;

/** Promises raced against a timer, and hand-made promises a timer settles beside something else. */
export function racesIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (!TIMER.test(code)) return [];
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const offence = (
    at: number,
    end: number,
    role: Role,
    matcher: string,
  ): Offence => ({
    file,
    line: lineOf(code, at),
    role,
    matcher,
    expression: squash(stripped.slice(at, end + 1)),
    context: contextAt(contexts, at),
  });

  // Names bound to a timer, or to something built on one: `const stuck = new Promise((r) =>
  // setTimeout(r, 1_000))`, `const closeOf = (closed) => Promise.race([closed, Bun.sleep(5_000)])`.
  const timerNames = new Set<string>();
  for (const m of code.matchAll(
    /(?:\b(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=(?!=|>)/g,
  )) {
    const from = (m.index as number) + m[0].length;
    if (TIMER.test(code.slice(from, expressionEnd(code, from))))
      timerNames.add(m[1]);
  }
  const timed = (text: string) =>
    TIMER.test(text) || [...timerNames].some((n) => word(n).test(text));

  for (const m of code.matchAll(/\bPromise\s*\.\s*(race|any)\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    if (timed(code.slice(open + 1, close)))
      found.push(offence(m.index as number, close, "race", `Promise.${m[1]}`));
  }

  for (const m of code.matchAll(/\bnew\s+Promise\b/g)) {
    // Past its type argument, whatever it holds: `new Promise<(string | Uint8Array)[]>(…)`.
    let open = (m.index as number) + m[0].length;
    while (/\s/.test(code[open] ?? "")) open++;
    if (code[open] === "<") {
      let depth = 0;
      for (; open < code.length; open++) {
        if (code[open] === "<") depth++;
        else if (code[open] === ">" && code[open - 1] !== "=") depth--;
        if (depth === 0) break;
      }
      open++;
      while (/\s/.test(code[open] ?? "")) open++;
    }
    if (code[open] !== "(") continue;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const executor = code.slice(open + 1, close);
    const head =
      /^\s*(?:async\s*)?(?:\(\s*([A-Za-z_$][\w$]*)?\s*(?::[^,)]*)?(?:,\s*([A-Za-z_$][\w$]*))?[^)]*\)|([A-Za-z_$][\w$]*))\s*(?::[^=]*)?=>/.exec(
        executor,
      );
    if (!head) continue;
    const settlers = [head[1] ?? head[3], head[2]].filter(
      (n): n is string => !!n,
    );
    if (settlers.length === 0) continue;
    const body = executor.slice(head[0].length);
    const bodyAt = open + 1 + head[0].length;
    const settles = (text: string) => settlers.some((n) => word(n).test(text));
    let rest = body;
    const timers: [number, number][] = [];
    for (const t of body.matchAll(/\bsetTimeout\s*\(/g)) {
      const tOpen = (t.index as number) + t[0].length - 1;
      const tClose = closerOf(body, tOpen);
      if (tClose < 0) continue;
      // Only the callback: `setTimeout(resolve, ms, "waited")` or `setTimeout(() => reject(…), ms)`.
      const callback = body.slice(tOpen + 1, expressionEnd(body, tOpen + 1));
      if (!settles(callback)) continue;
      timers.push([t.index as number, tClose]);
      rest =
        rest.slice(0, t.index as number) +
        " ".repeat(tClose + 1 - (t.index as number)) +
        rest.slice(tClose + 1);
    }
    if (timers.length === 0 || !settles(rest)) continue;
    for (const [from, to] of timers)
      found.push(offence(bodyAt + from, bodyAt + to, "watchdog", "setTimeout"));
  }
  return found.sort((a, b) => a.line - b.line);
}

/** A frozen clock pinned at a real reading: `setSystemTime(started + 51 * 60_000)`. */
export function crossClocksIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_TIMERS.test(stripped)) return [];
  if (!/\bsetSystemTime\s*\(/.test(code)) return [];
  const names = clockNamesIn(code);
  const real = (text: string) =>
    CLOCK.test(text) || [...names].some((n) => word(n).test(text));
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  for (const m of code.matchAll(/\bsetSystemTime\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0 || !real(code.slice(open + 1, close))) continue;
    found.push({
      file,
      line: lineOf(code, m.index as number),
      role: "cross-clock",
      matcher: "setSystemTime",
      expression: squash(stripped.slice(m.index as number, close + 1)),
      context: contextAt(contexts, m.index as number),
    });
  }
  return found;
}

/** This process's clock read as data: `new Date()`, `Date.now()`. */
const PROCESS_NOW = /\bDate\s*\.\s*now\s*\(\s*\)|\bnew\s+Date\s*\(\s*\)/;
/**
 * A query's column the database stamps as a row is made: `auditEvents.createdAt`, defaulted to its
 * `now()`. Not `updatedAt`, which code often sets itself (`updatedAt: new Date()`), on its own clock.
 */
const STAMPED_COLUMN = /\.\s*createdAt\s*$/;
/** The same in SQL written in a template, or the database's own clock read there. */
const STAMPED_SQL = String.raw`(?:\$\{[^{}]*\.\s*createdAt\s*\}|\bcreated_at\b|(?<![\w$.])now\s*\(\s*\)|\bclock_timestamp\s*\(\s*\)|\bcurrent_timestamp\b)`;
const SQL_HOLE = String.raw`\$\{([^{}]*)\}`;
const SQL_COMPARE = String.raw`\s*(?:::\s*\w+\s*)?(?:>=|<=|>|<)\s*`;
const STAMPED_AGAINST_HOLE = new RegExp(
  `${STAMPED_SQL}${SQL_COMPARE}${SQL_HOLE}|${SQL_HOLE}(?:\\s*::\\s*\\w+)?${SQL_COMPARE}${STAMPED_SQL}`,
  "gi",
);
const STAMPED_ANYWHERE =
  /\b(?:createdAt|created_at|clock_timestamp|current_timestamp)\b|(?<![\w$.])now\s*\(/i;

/** Names bound to this process's clock in any way: `const since = new Date(Date.now() - 1000)`. */
function processClockNamesIn(code: string): Set<string> {
  const names = new Set<string>();
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    if (PROCESS_NOW.test(code.slice(from, expressionEnd(code, from))))
      names.add(m[1] as string);
  }
  return names;
}

/** A time the database stamped, compared with this process's clock: `gte(t.createdAt, since)`. */
export function dbClocksIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (!STAMPED_ANYWHERE.test(stripped)) return [];
  const names = processClockNamesIn(code);
  const onProcessClock = (text: string) =>
    PROCESS_NOW.test(text) || [...names].some((n) => word(n).test(text));
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const offence = (from: number, to: number, matcher: string) =>
    found.push({
      file,
      line: lineOf(code, from),
      role: "db-clock",
      matcher,
      expression: squash(stripped.slice(from, to)),
      context: contextAt(contexts, from),
    });
  // A query's comparison on a stamped column.
  for (const m of code.matchAll(/(?<![\w$.])(gte|gt|lte|lt|between)\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const [column, ...bounds] = topLevelItems(code.slice(open + 1, close));
    if (!column || !STAMPED_COLUMN.test(column.trim())) continue;
    if (bounds.some(onProcessClock))
      offence(m.index as number, close + 1, m[1] as string);
  }
  // A bound in an assertion on a stamped time.
  for (const m of code.matchAll(/(?<![\w$.])expect\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    if (!/\.\s*createdAt\b/.test(code.slice(open + 1, close))) continue;
    const bound =
      /^\s*(?:\.\s*not\s*)?\.\s*(toBeGreaterThan|toBeGreaterThanOrEqual|toBeLessThan|toBeLessThanOrEqual)\s*\(/.exec(
        code.slice(close + 1),
      );
    if (!bound) continue;
    const argOpen = close + bound[0].length;
    const argClose = closerOf(code, argOpen);
    if (argClose < 0 || !onProcessClock(code.slice(argOpen + 1, argClose)))
      continue;
    offence(m.index as number, argClose + 1, bound[1] as string);
  }
  // SQL written in a template: the template's words are in `stripped`, its holes in both.
  for (const m of stripped.matchAll(STAMPED_AGAINST_HOLE)) {
    const hole = m[1] ?? m[2] ?? "";
    if (onProcessClock(hole))
      offence(m.index as number, (m.index as number) + m[0].length, "sql");
  }
  return found.sort((a, b) => a.line - b.line);
}

/**
 * Words that say a time relative to now: "2 days ago", "yesterday", "last week", "in 3 hours". A
 * screen says these off the real clock, so the words for a fixed date change as the days go by.
 */
const RELATIVE =
  /\b(?:ago|yesterday|tomorrow|(?:last|next) (?:week|month|year)|in (?:\d+|an?) (?:seconds?|minutes?|hours?|days?|weeks?|months?|years?))\b/i;
/**
 * A line that asserts what a screen says: a query by its words, or its text read off. Not a
 * formatter called with the `now` the test hands it (`relativeTime(at, now)`), which is the test's
 * own clock.
 */
const ASSERTS =
  /\b(?:get|find|query)(?:All)?By(?:Text|Role|Label|LabelText|Title|DisplayValue|PlaceholderText)\s*\(|\b(?:textContent|innerText)\b|\btoHaveTextContent\s*\(/;
/** Data written relative to the clock the screen reads: `new Date(Date.now() - 5 * 60_000)`. */
const DATA_FROM_CLOCK = /\bDate\s*\.\s*now\s*\(\s*\)|\bnew\s+Date\s*\(\s*\)/;
/** A date written out: "2026-12-05T22:00:00.000Z", "2026-12-05", `Date.UTC(2026, …)`, `new Date(2026, …)`. */
const FIXED_DATE =
  /["'`]\d{4}-[01]\d-[0-3]\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?["'`]|\bDate\s*\.\s*UTC\s*\(\s*\d{4}\b|\bnew\s+Date\s*\(\s*\d{4}\s*,/;
/** The modules a file imports from beside it: `./calls`, `../support/clock`. */
const RELATIVE_IMPORT = /\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/**
 * What `datedIn` asks of a module beside a test, worked out once for its text however many tests
 * import it. A shared helper is imported by hundreds of tests, and blanking it for each of them was
 * half the guard's time over a repository that carries it (17 Dec 2026: 5.6 s of 10.5).
 */
type Beside = {
  pinsClock: boolean;
  writesDate: boolean;
  datesFromClock: boolean;
};
const besideSeen = new Map<string, Beside>();
function besideFacts(text: string): Beside {
  let facts = besideSeen.get(text);
  if (!facts) {
    const stripped = stripComments(text);
    facts = {
      pinsClock: FAKE_CLOCK.test(stripped),
      writesDate: FIXED_DATE.test(stripped),
      datesFromClock: DATA_FROM_CLOCK.test(blankLiterals(stripped)),
    };
    besideSeen.set(text, facts);
  }
  return facts;
}

/**
 * DATED: a screen's words for a fixed date, asserted on the real clock. The test's data carries dates
 * written out (in the test or a module it imports from beside it), the screen says them relative to
 * now ("last used 2 days ago"), and the test asserts those words without pinning the clock. On the
 * day it was written it passed; a week later the screen said "last week" and nothing matched
 * (app/tests/settings-tool-cards-mine.test.tsx, 10 Dec 2026, fixed by #3438). What a test does
 * instead: pin the clock near the data's dates (`setSystemTime(NOW)`), or write the data relative
 * to the clock the screen reads.
 *
 * `imported` is the source of each module the file imports from beside it: the dates are often in
 * a calls or fixture file, and a helper there may pin the clock for it.
 */
export function datedIn(
  file: string,
  source: string,
  imported: string[] = [],
): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  const beside = imported.map(besideFacts);
  if (FAKE_CLOCK.test(stripped) || beside.some((b) => b.pinsClock)) return [];
  if (!FIXED_DATE.test(stripped) && !beside.some((b) => b.writesDate))
    return [];
  // Its dates are made off the same clock the screen reads, so their words hold any day.
  if (DATA_FROM_CLOCK.test(code) || beside.some((b) => b.datesFromClock))
    return [];
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const lines = stripped.split("\n");
  /*
   * Words the test puts in its data itself are the data, read back: a conversation titled "Last
   * year" is shown as it is, any day.
   */
  const given = (phrase: string) =>
    lines.some(
      (line) =>
        !ASSERTS.test(line) &&
        line.toLowerCase().includes(phrase.toLowerCase()),
    );
  let at = 0;
  for (const [index, line] of lines.entries()) {
    const said = RELATIVE.exec(line);
    if (said && ASSERTS.test(line) && !given(said[0]))
      found.push({
        file,
        line: index + 1,
        role: "dated",
        matcher: said[0].toLowerCase(),
        expression: squash(line),
        context: contextAt(contexts, at + said.index),
      });
    at += line.length + 1;
  }
  return found;
}

/** A call of a function by its name: `sayClock(`, not `x.sayClock(`. */
const NAMED_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
/**
 * A formatter of ours, by its name: a time word whole at either end of it (`relativeTime`,
 * `sayClock`, `shortWhen`, `formatDate`, `dayAndTime`, `timeOfDay`, `sayMoment`), not one that only
 * holds the letters (`refusedThreeTimes`, `utimes`) or gets and sets a date's parts. The platform's
 * own `toLocale…String` is not one: a test that writes a time with it builds what it expects the
 * same way, at the same moment, as the code it checks.
 */
const WRITES_TIME = (name: string) =>
  !/^(?:get|set|to)[A-Z]/.test(name) &&
  name !== "Date" &&
  (/^(?:time|clock|when|date|day|moment)[A-Z]/.test(name) ||
    /[a-z](?:Time|Clock|When|Date|Day|Moment|Ago)$/.test(name));
/** A bare read of the real clock: `new Date()`, `Date.now()`. */
const NOW_READ = /\bnew\s+Date\s*\(\s*\)|\bDate\s*\.\s*now\s*\(\s*\)/;

/**
 * AROUND NOW: a time made off the real clock, written out by a formatter, and asserted on. Made
 * relative to now ("two hours before now"), its words still change with where now falls: two hours
 * before 01:00 is yesterday, nine days back is another week, forty another year. So a test of the
 * words passes most of the day and fails around a boundary: app/tests/time-text.test.ts (#3409) read
 * `new Date()`, built "earlier" two hours back, asserted on `sayClock(earlier, { now })`,
 * `shortWhen` and others, and turned main red every night from 00:00 to 02:00 UTC (fixed by #3450,
 * which pins the clock at midday and just after midnight).
 *
 * Flagged: inside a test that asserts something, a call that writes a time out (`WRITES_TIME`)
 * given the real clock, or a name made from it (`const now = new Date()`, `const earlier = new
 * Date(now.getTime() - 2 * HOUR)`), in a file that pins no clock. What a test does instead: pin the
 * clock (`setSystemTime(...)`) at each point that matters, or hand the formatter a fixed `now`.
 */
export function aroundNowIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_CLOCK.test(stripped)) return [];
  if (!NOW_READ.test(code)) return [];
  const contexts = contextsFor(read);
  /** The innermost test or group a position is in, or none. */
  const innermost = (at: number) =>
    contexts
      .filter((c) => c.start <= at && c.end >= at)
      .sort((a, b) => b.start - a.start)[0];
  const bindings: { at: number; name: string; expr: string }[] = [];
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    bindings.push({
      at: m.index as number,
      name: m[1],
      expr: code.slice(from, expressionEnd(code, from)),
    });
  }
  /**
   * The names made off the real clock that a call at `at` can see: those bound in a block around it
   * or outside every block, then every name made from one of them, until none is added. A `now`
   * pinned in one test is not the `now` another test read off the clock.
   */
  const fromNowAt = (at: number) => {
    const around = contexts.filter((c) => c.start <= at && c.end >= at);
    const seen = bindings.filter((b) => {
      const home = innermost(b.at);
      return home === undefined || around.includes(home);
    });
    const names = new Set<string>();
    const reads = (text: string) =>
      NOW_READ.test(text) || [...names].some((n) => word(n).test(text));
    for (let grew = true; grew; ) {
      grew = false;
      for (const b of seen)
        if (!names.has(b.name) && reads(b.expr)) {
          names.add(b.name);
          grew = true;
        }
    }
    // A later binding of the same name in a nearer block hides one read off the clock.
    for (const b of seen)
      if (names.has(b.name) && !reads(b.expr) && innermost(b.at) !== undefined)
        names.delete(b.name);
    return reads;
  };
  /*
   * What a test expects, written the same way as the screen and off the same clock (`toBe(\`… on
   * ${formatDate(at, …)}\`)`) holds whatever the day: the test and the code ask the same question at
   * the same moment. A formatter whose words are only that, inside a matcher or kept in a name used
   * only there, is not the thing checked.
   */
  const matchers: [number, number][] = [];
  for (const m of code.matchAll(/\.\s*to[A-Z]\w*\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close >= 0) matchers.push([open, close]);
  }
  const inMatcher = (at: number) =>
    matchers.some(([open, close]) => open < at && at < close);
  const onlyExpected = (at: number, close: number) => {
    if (inMatcher(at)) return true;
    const bound =
      /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*$/.exec(
        code.slice(Math.max(0, at - 80), at),
      );
    if (!bound) return false;
    // Its uses after the call: an option of the call's own (`day: "numeric"`) is not one.
    const after = close + 1;
    const uses = [
      ...code.slice(after).matchAll(new RegExp(word(bound[1]), "g")),
    ];
    return (
      uses.length > 0 &&
      uses.every((use) => inMatcher(after + (use.index as number)))
    );
  };
  const found: Offence[] = [];
  for (const m of code.matchAll(NAMED_CALL)) {
    if (!WRITES_TIME(m[1])) continue;
    const at = m.index as number;
    const open = at + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    if (onlyExpected(at, close)) continue;
    // A constructor builds a value, and a declaration names one: neither writes a time out.
    const before = code.slice(Math.max(0, at - 10), at);
    if (/\b(?:new|function)\s+$/.test(before)) continue;
    /*
     * A clock handed over as a function (`now: () => new Date(now)`) is the injected clock this
     * guard asks for: the code reads the test's own time through it, not the real one. Only a time
     * passed as a value is a time made off the clock.
     */
    const given = code
      .slice(open + 1, close)
      .replace(/(?:async\s*)?\(\s*\)\s*=>\s*(?:\{[^}]*\}|[^,})\]]+)/g, "")
      // An option's name (`{ now: … }`) is not a value, whatever it shares a name with.
      .replace(/([{,]\s*)[A-Za-z_$][\w$]*\s*:(?!:)/g, "$1");
    if (!fromNowAt(at)(given)) continue;
    // Only in a test that asserts something.
    const inTest = contexts.filter((c) => c.start <= at && c.end >= at);
    if (
      inTest.length === 0 ||
      !inTest.some((c) => /\bexpect\s*\(/.test(code.slice(c.start, c.end)))
    )
      continue;
    found.push({
      file,
      line: lineOf(code, at),
      role: "around-now",
      matcher: m[1],
      expression: squash(stripped.slice(at, close + 1)),
      context: inTest.map((c) => c.name),
    });
  }
  return found;
}

/** A day's length: `DAY`, `ONE_DAY`, `MS_PER_DAY`, `DAY_MS`, `86_400_000`, `24 * 60 * 60`, `24 * HOUR`. */
const DAY_UNIT =
  /\b[A-Z_]*DAYS?(?:_MS)?\b|\b86_?400_?000\b|\b24\s*\*\s*(?:60\s*\*\s*60\b|[A-Z_]*HOURS?(?:_MS)?\b)/;
/** A start floored to a whole day, or set to a time of day: `Math.floor(Date.now() / DAY) * DAY`, `setUTCHours(12)`. */
const DAY_ALIGNED = new RegExp(
  String.raw`/\s*\(?\s*(?:${DAY_UNIT.source})|\bset(?:UTC)?Hours\s*\(|\bstartOf\s*\(`,
);
/** Less than a day: a fraction of one (`DAY / 2`), a number, or seconds, minutes or hours. */
const subDay = (term: string) =>
  DAY_UNIT.test(term)
    ? /\//.test(term)
    : /^\(?\s*\d/.test(term) ||
      /\b[A-Z_]*(?:SECONDS?|MINUTES?|HOURS?)(?:_MS)?\b/.test(term);

/** The top-level terms of a sum or difference: `at + 10 * DAY - 60_000` is `at`, `10 * DAY`, `60_000`. */
function topLevelTerms(expr: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (OPEN[c]) depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (
      (c === "+" || c === "-") &&
      depth === 0 &&
      expr[i + 1] !== c &&
      expr[i - 1] !== c &&
      expr.slice(from, i).trim() !== ""
    ) {
      terms.push(expr.slice(from, i).trim());
      from = i + 1;
    }
  }
  terms.push(expr.slice(from).trim());
  return terms.filter(Boolean);
}

/** An injected clock moved: `clock.now = …`, `issuer.clock.now += …`. */
const CLOCK_MOVE = /\.\s*now\s*([+-]?)=(?![=>])/g;

/**
 * SAME DAY: a start read off the real clock, moved on by less than a day, in a test that counts
 * days. The start keeps the real time of day, so a minute later is the same day except in the last
 * minute before midnight: a test of a certificate warning said once a day read `Date.now()`,
 * started the issuer's injected clock there, stepped it a minute and asserted "once a day"; at
 * 23:58 UTC on 11 Dec 2026 the minute crossed midnight and CI went red twice (fixed by starting at
 * a named time of day).
 *
 * Flagged: inside a test that asserts something, in a file that counts days (`DAY_UNIT`) and pins
 * no clock, each move of an injected clock (`x.now = …`, `x.now += …`) by less than a day, once the
 * test has set that clock from a name read off the real clock that keeps its time of day. A start
 * floored to the day (`Math.floor(Date.now() / DAY) * DAY + DAY / 2`) names its time of day, and a
 * clock moved by whole days only keeps the start's, so neither is flagged. What a test does
 * instead: start at a named time of day, and give the moment before midnight a case of its own.
 *
 * Not seen: a time passed straight to the code (`issue(at + 60_000)`), with no clock object moved.
 * The nightly Date bomb's time-of-day legs (scripts/date-bomb.ts, `--at`) start every test at
 * 23:58:30, 23:59:59 and 00:00:01 UTC, and catch that shape by running it.
 */
export function sameDayIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_CLOCK.test(stripped)) return [];
  if (!DAY_UNIT.test(code) || !CLOCK.test(code)) return [];
  const contexts = contextsFor(read);
  const innermost = (at: number) =>
    contexts
      .filter((c) => c.start <= at && c.end >= at)
      .sort((a, b) => b.start - a.start)[0];
  const bindings: { at: number; name: string; expr: string }[] = [];
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    bindings.push({
      at: m.index as number,
      name: m[1],
      expr: code.slice(from, expressionEnd(code, from)),
    });
  }
  const reading = (names: Set<string>) => (text: string) =>
    [...names].some((n) => word(n).test(text));
  /** The names a move at `at` can see that were read off the real clock and keep its time of day. */
  const unalignedAt = (at: number) => {
    const around = contexts.filter((c) => c.start <= at && c.end >= at);
    const seen = bindings.filter((b) => {
      const home = innermost(b.at);
      return home === undefined || around.includes(home);
    });
    const aligned = new Set<string>();
    const unaligned = new Set<string>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const b of seen) {
        if (aligned.has(b.name) || unaligned.has(b.name)) continue;
        if (DAY_ALIGNED.test(b.expr) || reading(aligned)(b.expr)) {
          aligned.add(b.name);
          grew = true;
        } else if (CLOCK.test(b.expr) || reading(unaligned)(b.expr)) {
          unaligned.add(b.name);
          grew = true;
        }
      }
    }
    // A later binding of the same name in a nearer block, not off the clock, hides it.
    for (const b of seen)
      if (
        unaligned.has(b.name) &&
        innermost(b.at) !== undefined &&
        !CLOCK.test(b.expr) &&
        !reading(unaligned)(b.expr)
      )
        unaligned.delete(b.name);
    return unaligned;
  };
  type Move = { at: number; end: number; op: string; expr: string };
  const byTest = new Map<Context, Move[]>();
  for (const m of code.matchAll(CLOCK_MOVE)) {
    const from = (m.index as number) + m[0].length;
    const end = expressionEnd(code, from);
    // The clock's own name, back to the start of `a.b.now`.
    let at = m.index as number;
    while (
      at > 0 &&
      /[\w$.\s]/.test(code[at - 1] ?? "") &&
      code[at - 1] !== "\n"
    )
      at--;
    while (/\s/.test(code[at] ?? "")) at++;
    const test = innermost(at);
    if (!test || !/\bexpect\s*\(/.test(code.slice(test.start, test.end)))
      continue;
    const moves = byTest.get(test) ?? [];
    moves.push({ at, end, op: m[1], expr: code.slice(from, end) });
    byTest.set(test, moves);
  }
  const found: Offence[] = [];
  for (const [, moves] of byTest) {
    const fromReal = (move: Move) =>
      move.op === "" && reading(unalignedAt(move.at))(move.expr);
    if (!moves.some(fromReal)) continue;
    for (const move of moves) {
      const real = unalignedAt(move.at);
      const terms = topLevelTerms(move.expr).filter(
        (t) => !reading(real)(t) && !/\.\s*now\b/.test(t),
      );
      if (move.op === "" && !fromReal(move)) continue;
      if (!terms.some(subDay)) continue;
      found.push({
        file,
        line: lineOf(code, move.at),
        role: "same-day",
        matcher: ".now",
        expression: squash(stripped.slice(move.at, move.end)),
        context: contextAt(contexts, move.at),
      });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Folders that hold answers recorded for the tests to read. */
const RECORDED_DIRS = new Set([
  "fixtures",
  "__fixtures__",
  "testdata",
  "recordings",
  "__recordings__",
  "cassettes",
]);
/** A recorded answer's file: JSON, YAML, or one JSON value a line. */
const DATA_FILE = /^[\w.-]+\.(?:json|jsonc|ya?ml|jsonl|ndjson)$/;
/**
 * A field that says when something ends (it retires, expires, is deprecated, shuts down, sunsets,
 * reaches end of life, falls due), given an absolute date: `"shutdown_date": "2026-12-11"`,
 * `"retires_at": "2027-01-22T00:00:00Z"`, `expires_at: 2027-03-01`, `"expires": 1796083200`.
 */
const ENDS_ON =
  /(?:retir|expir|deprecat|deadline|shutdown|sunset|end[_-]?of[_-]?life)[\w$-]*["']?\s*[:=]\s*["']?(?:\d{4}-[01]\d-[0-3]\d|\d{10}(?:\d{3})?(?!\d))/gi;

/** The fields in a recorded file's text that give an end date, by name. */
export function endFields(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(ENDS_ON)) {
    // The key's start, before the word that matched: `shutdown_date`, `model_retires_at`.
    let start = m.index as number;
    while (start > 0 && /[\w$-]/.test(text[start - 1] as string)) start--;
    names.add(
      text.slice(
        start,
        (m.index as number) + (/^[\w$-]*/.exec(m[0])?.[0].length ?? 0),
      ),
    );
  }
  return [...names];
}

/** A recorded file, and the fields in it that give an end date (read when first asked). */
export type Recorded = { path: string; readonly ends: string[] };
const recordedUnder = new Map<string, Map<string, Recorded[]>>();

/** Every recorded answer under `root`, by its file name, found once per root. */
export function recordedData(root: string): Map<string, Recorded[]> {
  const known = recordedUnder.get(root);
  if (known) return known;
  const byName = new Map<string, Recorded[]>();
  const walk = (dir: string, inside: boolean) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (SKIP.has(entry.name) && !RECORDED_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory())
        walk(full, inside || RECORDED_DIRS.has(entry.name));
      else if (inside && DATA_FILE.test(entry.name)) {
        let ends: string[] | undefined;
        byName.set(entry.name, [
          ...(byName.get(entry.name) ?? []),
          {
            path: full,
            get ends() {
              ends ??= endFields(readFileSync(full, "utf8"));
              return ends;
            },
          },
        ]);
      }
    }
  };
  walk(root, false);
  recordedUnder.set(root, byName);
  return byName;
}

/** The text inside each string and template literal (a template's holes cut out). */
function literalsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(
    /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g,
  ))
    if (m[3] !== undefined) out.push(...m[3].split(/\$\{[^}]*\}/));
    else out.push(m[1] ?? m[2] ?? "");
  return out;
}

/** A name that says "as of": `asOfRecording`, `LISTINGS_AS_OF`, `readAsOf`, an option `asOf`. */
const AS_OF_NAME = (name: string) =>
  /(?:^|_)as_?of(?:_|$)/i.test(name) ||
  /^asOf(?:[A-Z0-9]|$)/.test(name) ||
  /[a-z0-9]AsOf(?:[A-Z0-9]|$)/.test(name);

/** A read of a file the code names: Bun's, Node's, a `require` or an `import()`. */
const FILE_READ =
  /\bBun\s*\.\s*file\s*\(|(?<![\w$.])(?:readFileSync|readFile|require)\s*\(|(?<![\w$.])import\s*\(/g;
/** A static import of a data file: `import listing from "./fixtures/models.json"`. */
const DATA_IMPORT =
  /\bimport\s+(?:\*\s*as\s+)?([A-Za-z_$][\w$]*)\s+from\s*(["'])([^"']+)\2/g;

/**
 * The calls around a position, innermost first: each one's name and argument span. Object and array
 * literals are looked through (`make({ listing, now: NOW })`); a function's body is not.
 */
function callsAround(code: string, at: number, levels = 3) {
  const out: { name: string; open: number; close: number }[] = [];
  let from = at;
  while (out.length < levels) {
    let parens = 0;
    let braces = 0;
    let open = -1;
    for (let j = from - 1; j >= 0; j--) {
      const c = code[j];
      if (c === ")") parens++;
      else if (c === "(") {
        if (parens === 0) {
          open = j;
          break;
        }
        parens--;
      } else if (c === "}") braces++;
      else if (c === "{") {
        if (braces > 0) braces--;
        // A function's body: what is inside it is not an argument of the call around it.
        else if (/(?:=>|\))\s*$/.test(code.slice(Math.max(0, j - 40), j)))
          break;
      } else if (c === ";" && parens === 0 && braces === 0) break;
    }
    if (open < 0) break;
    const close = closerOf(code, open);
    if (close < 0) break;
    const name =
      /([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*$/.exec(
        code.slice(Math.max(0, open - 80), open),
      )?.[1] ?? "";
    out.push({ name, open, close });
    from = open;
  }
  return out;
}

/**
 * FIXTURE-DATE: a recorded answer's end dates, read raw and judged on the real clock. A provider's
 * answer recorded for the tests carries the dates that were ahead the day it was recorded (a model
 * listing's `shutdown_date`); the code rightly treats a date the clock has passed as past, so a
 * test that feeds it the recording raw goes red on the first of those dates with no change to any
 * code (a recorded listing's `"shutdown_date": "2026-12-11"`, red at 00:00 UTC that day).
 *
 * Flagged: a read of a recorded file (`Bun.file(…)`, `readFileSync(…)`, `require(…)`, `import(…)`,
 * or a static `import … from "….json"`), named in the call, through names bound in the file, or by
 * the callers of a helper the read is in, whose file holds an end date, where what was read is handed
 * on whole (inline, from a helper, or a name used as a value) or its end-date field is read by name,
 * in a file that pins no clock, and with no fixed date or "as of" handed to the calls it goes into.
 * A name used only for other fields (`listing.data.map((m) => m.id)`) is not flagged.
 *
 * `recorded` gives the recorded files under the repository, by file name: read lazily, as most test
 * files read none.
 */
export function fixtureDatesIn(
  file: string,
  source: string,
  recorded: () => Map<string, Recorded[]>,
): Offence[] {
  // Most test files name no recorded file that holds an end date: nothing to read here.
  const mentioned = source.match(
    /[\w.-]+\.(?:json|jsonc|ya?ml|jsonl|ndjson)\b/g,
  );
  if (
    !mentioned?.some((name) =>
      recorded()
        .get(name)
        ?.some((r) => r.ends.length > 0),
    )
  )
    return [];
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_CLOCK.test(stripped)) return [];
  if (
    !new RegExp(FILE_READ.source).test(code) &&
    !/\bimport\s[^;]*\.(?:json|jsonc|ya?ml|jsonl|ndjson)["']/.test(stripped)
  )
    return [];

  const bindings: { name: string; at: number; from: number; end: number }[] =
    [];
  for (const m of code.matchAll(ASSIGNMENT)) {
    const from = (m.index as number) + m[0].length;
    bindings.push({
      name: m[1],
      at: m.index as number,
      from,
      end: expressionEnd(code, from),
    });
  }
  for (const m of code.matchAll(
    /\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\b/g,
  )) {
    const open = code.indexOf("(", m.index as number);
    const close = closerOf(code, open);
    if (close < 0) continue;
    const from = (m.index as number) + m[0].length;
    bindings.push({ name: m[1], at: m.index as number, from, end: close });
  }
  for (const m of code.matchAll(
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{]*)?\{/g,
  )) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close >= 0)
      bindings.push({
        name: m[1],
        at: m.index as number,
        from: open,
        end: close,
      });
  }

  /*
   * Values only: a function's or a callback's body is not what a name it is bound to holds. Each
   * value's text, with what the names in it hold, is worked out once.
   */
  const values = new Map<string, (typeof bindings)[number][]>();
  for (const b of bindings)
    if (
      !code.startsWith("function", b.at) &&
      !/=>/.test(code.slice(b.from, b.end))
    )
      values.set(b.name, [...(values.get(b.name) ?? []), b]);
  const held = new Map<(typeof bindings)[number], string>();
  /** A span's text, with what each name it uses is bound to, a few names deep. */
  const expand = (from: number, to: number, depth = 0): string => {
    let out = stripped.slice(from, to);
    if (depth > 3) return out;
    const names = new Set(
      code.slice(from, to).match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [],
    );
    for (const name of names)
      for (const b of values.get(name) ?? []) {
        if (b.from < to && b.end > from) continue;
        let text = held.get(b);
        if (text === undefined) {
          text = expand(b.from, b.end, depth + 1);
          held.set(b, text);
        }
        out += `\n${text}`;
      }
    return out;
  };
  /** The recorded files a text names that hold an end date, and those fields. */
  const endsNamedIn = (text: string) => {
    const literals = literalsIn(text);
    const segments = new Set(
      literals.flatMap((l) => l.split(/[\\/]/)).filter(Boolean),
    );
    const out = new Map<string, string[]>();
    for (const literal of literals) {
      const name = literal.split(/[\\/]/).pop() ?? "";
      if (!DATA_FILE.test(name) || out.has(name)) continue;
      const all = recorded().get(name) ?? [];
      const near = all.filter((r) =>
        r.path
          .split(/[\\/]/)
          .some((s) => segments.has(s) && !RECORDED_DIRS.has(s) && s !== name),
      );
      const ends = (near.length > 0 ? near : all).flatMap((r) => r.ends);
      if (ends.length > 0) out.set(name, [...new Set(ends)]);
    }
    return out;
  };

  const fixedNames = new Set(
    bindings
      .filter((b) => {
        const text = stripped.slice(b.from, b.end);
        return (
          FIXED_DATE.test(text) && !NOW_READ.test(code.slice(b.from, b.end))
        );
      })
      .map((b) => b.name),
  );
  /** Handed a fixed date or an "as of" by a call it goes into, a few calls out. */
  const judgedAsOf = (at: number) =>
    callsAround(code, at).some(({ name, open, close }) => {
      if (AS_OF_NAME(name)) return true;
      const args = stripped.slice(open + 1, close);
      const blank = code.slice(open + 1, close);
      return (
        FIXED_DATE.test(args) ||
        [...fixedNames].some((n) => word(n).test(blank)) ||
        [...blank.matchAll(/[A-Za-z_$][\w$]*/g)].some((m) => AS_OF_NAME(m[0]))
      );
    });

  /**
   * Where what a read gave is handed on, or its end-date field read: the positions it is judged
   * at. Empty when it is only picked apart for other fields.
   */
  const usesOf = (name: string, after: number, ends: string[]) => {
    const at: number[] = [];
    for (const m of code.slice(after).matchAll(new RegExp(word(name), "g"))) {
      const p = after + (m.index as number);
      if (!/^\s*(?:\?\.|\.|\[)/.test(code.slice(p + m[0].length))) at.push(p);
    }
    for (const field of ends)
      for (const m of code.matchAll(
        new RegExp(`\\.\\s*${field.replace(/[$-]/g, "\\$&")}(?![\\w$])`, "g"),
      ))
        at.push(m.index as number);
    for (const field of ends)
      for (const m of stripped.matchAll(
        new RegExp(
          `\\[\\s*["'\`]${field.replace(/[$-]/g, "\\$&")}["'\`]\\s*\\]`,
          "g",
        ),
      ))
        at.push(m.index as number);
    return at;
  };

  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const flag = (at: number, end: number, dated: Map<string, string[]>) => {
    for (const name of dated.keys())
      found.push({
        file,
        line: lineOf(code, at),
        role: "fixture-date",
        matcher: name,
        expression: squash(stripped.slice(at, end)),
        context: contextAt(contexts, at),
      });
  };

  /** The innermost binding around a position, and whether the position is its value or a body in it. */
  const homeOf = (at: number) => {
    const home = bindings
      .filter((b) => b.from <= at && at < b.end)
      .sort((a, b) => b.from - a.from)[0];
    if (home === undefined) return { kind: "inline" as const };
    if (code.startsWith("function", home.at))
      // Read in the function's own body, or in a callback or a method inside it.
      return /=>|\)\s*(?::[^{;]*)?\{/.test(code.slice(home.from + 1, at))
        ? { kind: "inline" as const }
        : { kind: "helper" as const, home };
    const before = code.slice(home.from, at);
    if (
      /^\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]*)?=>/.test(
        before,
      )
    )
      return { kind: "helper" as const, home };
    // Inside a callback or a method in the value: neither the value itself nor a helper of ours.
    if (/=>|\)\s*(?::[^{;]*)?\{/.test(before))
      return { kind: "inline" as const };
    return { kind: "value" as const, home };
  };
  /** Whether what was read reaches code unjudged: from the value's uses, or at the spot. */
  const unjudgedAt = (at: number, ends: string[]) => {
    // Moved with the clock as it is read: `asOfRecording(await Bun.file(…).json())`.
    if (judgedAsOf(at)) return false;
    const where = homeOf(at);
    if (where.kind !== "value") return true;
    const uses = usesOf(where.home.name, where.home.end, ends);
    return uses.length > 0 && !uses.every(judgedAsOf);
  };

  for (const m of code.matchAll(FILE_READ)) {
    const at = m.index as number;
    const open = at + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const where = homeOf(at);
    const named = endsNamedIn(expand(open + 1, close));
    const dated = new Map<string, string[]>();
    if (where.kind === "helper") {
      // A helper (`const fixture = (name) => Bun.file(FIXTURES + name).json()`): judged where each
      // caller that names a recorded file puts what it got.
      for (const call of code.matchAll(
        new RegExp(`(?<![\\w$.])${where.home.name}\\s*\\(`, "g"),
      )) {
        const callAt = call.index as number;
        if (callAt >= where.home.from && callAt < where.home.end) continue;
        if (/\bfunction\s*$/.test(code.slice(Math.max(0, callAt - 12), callAt)))
          continue;
        const callOpen = callAt + call[0].length - 1;
        const callClose = closerOf(code, callOpen);
        if (callClose < 0) continue;
        const names = new Map([
          ...named,
          ...endsNamedIn(expand(callOpen + 1, callClose)),
        ]);
        for (const [name, ends] of names)
          if (unjudgedAt(callAt, ends)) dated.set(name, ends);
      }
    } else if (named.size > 0 && unjudgedAt(at, [...named.values()].flat()))
      for (const [name, ends] of named) dated.set(name, ends);
    if (dated.size === 0) continue;
    flag(at, close + 1, dated);
  }

  for (const m of stripped.matchAll(DATA_IMPORT)) {
    const at = m.index as number;
    // An import in the code, not one written inside a string.
    if (!code.startsWith("import", at)) continue;
    const dated = endsNamedIn(`"${m[3]}"`);
    if (dated.size === 0) continue;
    const end = at + m[0].length;
    const uses = usesOf(m[1], end, [...dated.values()].flat());
    if (uses.length === 0 || uses.every(judgedAsOf)) continue;
    flag(at, end, dated);
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Whether a condition compares a real clock read: `Date.now() < deadline`, `until > performance.now()`. */
function comparesClock(condition: string): boolean {
  // Each operand of a top-level `&&` / `||` on its own, so `Date.now()` in one and `<` in another
  // (`seen < 3 && started === Date.now()`) is not a comparison of the clock.
  const operands: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < condition.length; i++) {
    const c = condition[i];
    if (OPEN[c]) depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (
      depth === 0 &&
      (condition.startsWith("&&", i) || condition.startsWith("||", i))
    ) {
      operands.push(condition.slice(from, i));
      from = i + 2;
      i++;
    }
  }
  operands.push(condition.slice(from));
  return operands.some((operand) => {
    let inner = operand.trim().replace(/^!+/, "").trim();
    while (inner.startsWith("(") && closerOf(inner, 0) === inner.length - 1)
      inner = inner.slice(1, -1).trim();
    if (
      inner !== operand.trim() &&
      (inner.includes("&&") || inner.includes("||"))
    )
      return comparesClock(inner);
    return (
      CLOCK.test(inner) &&
      /(?<![<>=!])(?:<=?|>=?)(?![<>])/.test(inner.replace(/=>/g, "  "))
    );
  });
}

/** The statement that starts at `from`: a `{ … }` block, or everything to its `;`. */
function statementAt(code: string, from: number): [number, number] {
  let at = from;
  while (/\s/.test(code[at] ?? "")) at++;
  if (code[at] === "{") return [at, closerOf(code, at)];
  return [at, expressionEnd(code, at)];
}

/**
 * DEADLINE: a loop bounded by a real-clock deadline of its own. A `while`/`for` whose condition
 * compares a clock read, or an `if` inside a loop's body that compares one and leaves the loop
 * (`throw`, `return`, `break`). A file on Bun's fake clock is not read: there the clock is the test's.
 */
export function deadlineLoopsIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (FAKE_CLOCK.test(stripped)) return [];
  if (!CLOCK.test(code)) return [];
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const offence = (at: number, end: number, matcher: string): Offence => ({
    file,
    line: lineOf(code, at),
    role: "deadline",
    matcher,
    expression: squash(stripped.slice(at, end + 1)),
    context: contextAt(contexts, at),
  });

  const bodies: [number, number][] = [];
  /** Where each `do { … }` block closes: the `while (…)` after it is its tail, not a loop of its own. */
  const doCloses = new Set<number>();
  for (const m of code.matchAll(/\bdo\s*\{/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    bodies.push([open, close]);
    doCloses.add(close);
  }
  for (const m of code.matchAll(/\b(while|for)\s*\(/g)) {
    const at = m.index as number;
    const open = at + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const header = code.slice(open + 1, close);
    let condition = header;
    if (m[1] === "for") {
      const parts: string[] = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < header.length; i++) {
        const c = header[i];
        if (OPEN[c]) depth++;
        else if (c === ")" || c === "]" || c === "}") depth--;
        else if (c === ";" && depth === 0) {
          parts.push(header.slice(start, i));
          start = i + 1;
        }
      }
      parts.push(header.slice(start));
      // `for (… of …)` and `for (… in …)` have no condition.
      if (parts.length !== 3) continue;
      condition = parts[1];
    }
    if (comparesClock(condition)) found.push(offence(at, close, m[1]));
    // A `do { … } while (…)` has its body before the `while`; any other loop, after its header.
    const before = code.slice(0, at).trimEnd();
    if (m[1] === "while" && doCloses.has(before.length - 1)) continue;
    const [bodyFrom, bodyTo] = statementAt(code, close + 1);
    if (bodyTo > bodyFrom) bodies.push([bodyFrom, bodyTo]);
  }

  for (const m of code.matchAll(/\bif\s*\(/g)) {
    const at = m.index as number;
    if (!bodies.some(([from, to]) => at > from && at < to)) continue;
    const open = at + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0 || !comparesClock(code.slice(open + 1, close))) continue;
    const [thenFrom, thenTo] = statementAt(code, close + 1);
    const exit = /\b(throw|return|break)\b/.exec(
      code.slice(thenFrom, thenTo + 1),
    );
    if (exit) found.push(offence(at, close, `if…${exit[1]}`));
  }
  return found.sort((a, b) => a.line - b.line);
}

/** A test's own limit, in ms: its file's `setDefaultTimeout(…)`, or bun's 5 s. */
function testLimitMs(code: string): number {
  const set = /\bsetDefaultTimeout\s*\(\s*([\d_]+)\s*\)/.exec(code);
  return set ? Number((set[1] as string).replaceAll("_", "")) : 5_000;
}

/** A clock read meant to say "this is on purpose", on a line: `// Timed on purpose: <why>` or `# …`. */
const TIMED_ON_PURPOSE = /(?:\/\/|#)\s*Timed on purpose:\s*\S/;

/**
 * Whether one of these lines of the original source (1-based) says the timing is on purpose, or the
 * comment it ends does (a note over more than one line).
 */
function saysOnPurpose(lines: string[], ...at: number[]): boolean {
  return at.some((n) => {
    if (n < 1) return false;
    if (TIMED_ON_PURPOSE.test(lines[n - 1] ?? "")) return true;
    for (
      let up = n;
      up >= 1 && /^\s*(?:\/\/|#|\*)/.test(lines[up - 1] ?? "");
      up--
    )
      if (TIMED_ON_PURPOSE.test(lines[up - 1] ?? "")) return true;
    return false;
  });
}

/** A test file that starts a process: Bun's spawn, node:child_process, Bun's shell, our groups. */
const STARTS_CHILD =
  /\bBun\s*\.\s*spawn(?:Sync)?\s*\(|(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|execSync|exec|spawnGroup)\s*\(|\$`/;

/** An environment setting's name that says it is a length of time. */
const DURATION_NAME =
  /^[A-Z][A-Z0-9_]*(?:SECONDS|SECS|_SEC|_S|_MS|MILLIS|MINUTES|TIMEOUT|GRACE|DELAY|INTERVAL|SCHEDULE|DEADLINE|POLL|WAIT)(?:_[A-Z0-9]+)*$/;

/**
 * The lengths of time, in ms, a value written for a setting gives: each number of a literal string or
 * number (`"1"`, `"1 2 4 8"`, `250`), or of a name bound in the file to one or to an array of them
 * (`SCHEDULE.join(" ")`, `String(GRACE)`). Null when it is not written out in the file.
 */
function durationsOf(
  name: string,
  value: string,
  code: string,
  stripped: string,
): number[] | null {
  const scale = /_MS(?:_|$)|MILLIS/.test(name)
    ? 1
    : /MINUTES/.test(name)
      ? 60_000
      : 1_000;
  const numbers = (text: string): number[] | null => {
    const t = text.trim();
    const quoted = /^["'`]\s*([\d._]+(?:\s+[\d._]+)*)\s*["'`]$/.exec(t);
    if (quoted)
      return (quoted[1] as string)
        .split(/\s+/)
        .map((n) => Number(n.replaceAll("_", "")));
    if (/^[\d._]+$/.test(t)) return [Number(t.replaceAll("_", ""))];
    const list = /^\[\s*([\d._]+(?:\s*,\s*[\d._]+)*)\s*,?\s*\]$/.exec(t);
    if (list)
      return (list[1] as string)
        .split(/\s*,\s*/)
        .map((n) => Number(n.replaceAll("_", "")));
    return null;
  };
  let found = numbers(value);
  if (!found) {
    const named =
      /^(?:String\s*\(\s*)?([A-Za-z_$][\w$]*)(?:\s*\)|\s*\.\s*join\s*\([^)]*\))?$/.exec(
        value.trim(),
      );
    if (named) {
      const bound = new RegExp(
        `\\b(?:const|let|var)\\s+${named[1]}\\s*(?::[^=]*)?=`,
      ).exec(code);
      if (bound) {
        const from = bound.index + bound[0].length;
        found = numbers(stripped.slice(from, expressionEnd(code, from)));
      }
    }
  }
  return found?.map((n) => n * scale) ?? null;
}

/**
 * CHILD-TIMER: a test that starts a process and hands it a length of time that can end inside the
 * test (`E2E_STOP_GRACE_SECONDS: "1"`, `POLL_SCHEDULE: "1 2 4 8"`, more than nothing and less than
 * the file's own limit), in the environment it gives the child or its own (`process.env.X = …`).
 * The child's timer runs on the real clock, so what the test sees depends on whether that timer or
 * something else (the test's own events, a stand-in's work, the test's limit) comes first, and a
 * loaded runner changes the answer.
 */
export function childTimersIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (!STARTS_CHILD.test(stripped)) return [];
  const lines = source.split("\n");
  const limit = testLimitMs(code);
  const contexts = contextsFor(read);
  /** Objects handed over as an environment: `env: {…}`, `env = {…}`, or one spreading process.env. */
  const objects: [number, number][] = [];
  for (const m of code.matchAll(/\benv\s*[:=]\s*\{/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close > 0) objects.push([open, close]);
  }
  for (const m of code.matchAll(/\.\.\.\s*process\s*\.\s*env\b/g)) {
    let depth = 0;
    for (let at = m.index as number; at >= 0; at--) {
      const c = code[at];
      if (c === "}" || c === ")" || c === "]") depth++;
      else if (c === "(" || c === "[") depth--;
      else if (c === "{") {
        if (depth === 0) {
          const close = closerOf(code, at);
          if (close > 0) objects.push([at, close]);
          break;
        }
        depth--;
      }
    }
  }
  const found: Offence[] = [];
  const consider = (
    name: string,
    at: number,
    from: number,
    end: number,
    objectStart?: number,
  ) => {
    if (!DURATION_NAME.test(name)) return;
    const value = stripped.slice(from, end).trim();
    const lengths = durationsOf(name, value, code, stripped);
    if (!lengths?.some((ms) => ms > 0 && ms < limit)) return;
    const line = lineOf(code, at);
    if (
      saysOnPurpose(
        lines,
        line,
        line - 1,
        objectStart === undefined ? 0 : lineOf(code, objectStart) - 1,
      )
    )
      return;
    found.push({
      file,
      line,
      role: "child-timer",
      matcher: name,
      expression: squash(`${name}:${value}`),
      context: contextAt(contexts, at),
    });
  };
  for (const m of code.matchAll(/(?<![\w$.])([A-Z][A-Z0-9_]{2,})\s*:(?!:)/g)) {
    const at = m.index as number;
    const object = objects.find(([open, close]) => at > open && at < close);
    if (!object) continue;
    const from = at + m[0].length;
    consider(m[1] as string, at, from, expressionEnd(code, from), object[0]);
  }
  for (const m of code.matchAll(
    /\bprocess\s*\.\s*env\s*\.\s*([A-Z][A-Z0-9_]{2,})\s*=(?!=)/g,
  )) {
    const from = (m.index as number) + m[0].length;
    consider(
      m[1] as string,
      m.index as number,
      from,
      expressionEnd(code, from),
    );
  }
  return found;
}

/**
 * SHELL-TIMER: shell a test writes for a stand-in or a step to run (a string or template in the
 * test) that waits a length of real time the test can live to see: a bare `sleep 1` (a stand-in
 * "that takes a while"), a `sleep` inside a counted `for` loop (a deadline by another name), or a
 * `timeout 3 …`, or one whose length is a variable the test cannot see (`sleep "$DELAY"`). Each makes
 * the order of what happens depend on the real clock. A `sleep` inside a `while`/`until` loop is a
 * poll on a condition, and a length of nothing, or no shorter than the file's own limit (a stand-in
 * meant to run until it is stopped), is not a race the test can lose.
 */
export function shellTimersIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  const lines = source.split("\n");
  const limit = testLimitMs(code);
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  for (const literal of stripped.matchAll(
    /`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
  )) {
    // An escaped newline or tab is a separator in the shell it becomes (same length, so each match's
    // place in the file is its place here).
    const text = (literal[0] as string)
      .replace(/\\n/g, "\n ")
      .replace(/\\t/g, "  ");
    if (!/(?<![\w$.-])(?:sleep|timeout)\s/.test(text)) continue;
    const start = literal.index as number;
    const loops: string[] = [];
    let opening: string | null = null;
    for (const t of text.matchAll(
      /(?<![\w$.-])(while|until|for|do|done|sleep|timeout)(?![\w-])(?:\s+(?:--?[\w=.-]+\s+)*("?\$\{?\w+\}?"?|\d+(?:\.\d+)?[smh]?)(?![\w$]))?/g,
    )) {
      const word = t[1] as string;
      if (word === "while" || word === "until" || word === "for")
        opening = word;
      else if (word === "do") {
        loops.push(opening ?? "do");
        opening = null;
      } else if (word === "done") loops.pop();
      else if (t[2]) {
        // Only where shell runs a command: at the start of the script or a line, after `;`, `&&`,
        // `||`, `|`, `(`, `{`, `!`, a loop's or branch's keyword, or a command that runs the next
        // (`exec`, `nohup`). In the middle of a sentence or a remote command's arguments (an error
        // message quoting `ssh host timeout 3 …`) it is words, not a wait this test makes.
        const before = text.slice(1, t.index as number);
        if (
          !/(?:^|[\n;&|({!]|\b(?:do|then|else|elif|if|while|until|exec|nohup|time)\s)\s*$/.test(
            before,
          )
        )
          continue;
        const length = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(t[2]);
        if (length) {
          const ms =
            Number(length[1]) *
            (length[2] === "m"
              ? 60_000
              : length[2] === "h"
                ? 3_600_000
                : 1_000);
          if (ms === 0 || ms >= limit) continue;
        }
        const inner = loops[loops.length - 1];
        if (word === "sleep" && (inner === "while" || inner === "until"))
          continue;
        const at = start + (t.index as number);
        const line = lineOf(code, at);
        if (saysOnPurpose(lines, line, line - 1, lineOf(code, start) - 1))
          continue;
        found.push({
          file,
          line,
          role: "shell-timer",
          matcher: inner === "for" ? `${word} in a for loop` : word,
          expression: `${word} ${t[2]}`,
          context: contextAt(contexts, at),
        });
      }
    }
  }
  return found;
}

/**
 * A name that says it is a length of time handed to code: a lifetime, a limit or a pace (`ttlMs`,
 * `leaseMs`, `timeout`, `expiresInSeconds`, `idleWindowMs`, `TTL_MS`). Not the test runner's own
 * limit: a `timeout` given to `test(…)`, `waitFor(…)` or `toPass(…)` is the test's clock, which
 * the other rules here read.
 */
const CODE_DURATION =
  /^(?:[a-z][\w$]*(?:Ms|Millis|Milliseconds|Seconds|Secs|Sec|Minutes)|(?:ttl|timeout|expiry|expiresIn|expiresAfter|lease|grace|delay|interval|window|idle|deadline|maxAge|lifetime|debounce|throttle|staleAfter|lingerMs)\w*|[a-z][\w$]*(?:Ttl|TTL|Timeout|Expiry|Lease|Grace|Delay|Interval|Window|Deadline|MaxAge|Lifetime|Debounce|Throttle))$/;
const RUNNER_OPTIONS =
  /^(?:test|it|describe|each|only|skip|todo|if|beforeAll|beforeEach|afterAll|afterEach|waitFor|waitForElementToBeRemoved|findBy\w+|findAllBy\w+|toPass|poll|waitForSelector|waitForURL|waitForEvent|waitForFunction|waitForResponse|waitForRequest|waitForLoadState|waitUntil|toBeVisible|toBeHidden|toHaveText|toHaveURL|toHaveCount|toBeAttached|click|fill|press|goto|reload|check|hover|type|spawn|spawnSync|exec|execSync|execFile|execFileSync|end|close|stop|shutdown|disconnect|terminate|kill)$/;

/** A length of time in ms, written out or bound in the file to one: `40`, `"2"` for seconds, `TTL`. */
function writtenMs(
  value: string,
  scale: number,
  code: string,
  stripped: string,
  depth = 0,
): number | null {
  const t = value.trim().replace(/\s+as\s+const$/, "");
  if (/^\d[\d_]*(?:\.\d+)?$/.test(t))
    return Number(t.replaceAll("_", "")) * scale;
  const product = /^(\d[\d_]*(?:\.\d+)?)\s*\*\s*(\d[\d_]*(?:\.\d+)?)$/.exec(t);
  if (product)
    return (
      Number((product[1] as string).replaceAll("_", "")) *
      Number((product[2] as string).replaceAll("_", "")) *
      scale
    );
  if (depth > 2 || !/^[A-Za-z_$][\w$]*$/.test(t)) return null;
  const bound = new RegExp(
    `\\b(?:const|let|var)\\s+${t.replace(/\$/g, "\\$")}\\s*(?::[^=]*)?=(?!=|>)`,
  ).exec(code);
  if (!bound) return null;
  const from = bound.index + bound[0].length;
  return writtenMs(
    stripped.slice(from, expressionEnd(code, from)),
    scale,
    code,
    stripped,
    depth + 1,
  );
}

/**
 * The name of the call a key at `at` is handed to, as an object argument (`f({ k: 1 })`,
 * `f(a, { o: { k: 1 } })`, `new F({ k: 1 })`): the callee's last name, or null when the key is not
 * in an object given to a call (a block, a constant, a parameter's default, an `env` object).
 */
function objectArgumentOf(code: string, at: number): string | null {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = code[i];
    if (c === ")" || c === "]" || c === "}") depth++;
    else if (c === "(" || c === "[") {
      if (depth > 0) {
        depth--;
        continue;
      }
      return null;
    } else if (c === "{") {
      if (depth > 0) {
        depth--;
        continue;
      }
      // An object literal is after `(`, `,` or `:`; anything else opens a block.
      const before = code.slice(0, i).trimEnd();
      const prev = before[before.length - 1];
      if (prev === ":") {
        const key = /([A-Za-z_$][\w$]*)\s*$/.exec(before.slice(0, -1));
        if (key?.[1] === "env") return null;
        continue;
      }
      if (prev !== "(" && prev !== ",") return null;
      // The call this object is an argument of: walk out to its `(`.
      let inner = 0;
      for (let j = i - 1; j >= 0; j--) {
        const d = code[j];
        if (d === ")" || d === "]" || d === "}") inner++;
        else if (d === "(" || d === "[" || d === "{") {
          if (inner > 0) {
            inner--;
            continue;
          }
          if (d !== "(") return null;
          const callee = /([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*$/.exec(
            code.slice(Math.max(0, j - 80), j),
          );
          if (!callee) return null;
          if (
            /^(?:if|while|for|switch|catch|function)$/.test(callee[1] as string)
          )
            return null;
          return callee[1] as string;
        }
      }
      return null;
    }
  }
  return null;
}

const scaleOf = (name: string) =>
  /Minutes|MINUTES/.test(name)
    ? 60_000
    : /(?:Seconds|Secs|Sec)$|(?:SECONDS|SECS|_SEC|_S)(?:_|$)/.test(name)
      ? 1_000
      : 1;

/**
 * CODE-TIMER: a test that hands the code it tests a short length of time (a request's `ttlMs: 40`,
 * a lease, a timeout, an idle window), less than the test's own limit, and then sleeps real time
 * beside it (`await Bun.sleep(25)`, `await new Promise((r) => setTimeout(r, 25))`, a `sleep(25)`
 * helper) for less than that length and at least a quarter of it, in the same test (or a helper it
 * calls, or setup every test shares). The sleep and the code's lifetime both run on the real clock,
 * so whether the code's time is up when the test acts depends on how long everything between them
 * took, and a loaded runner changes the answer. What a test does instead: set the clock the code
 * reads (`setSystemTime(START)`, then `setSystemTime(START + 25)`), move fake timers
 * (`jest.advanceTimersByTime`), or hand the code a clock it reads; or give the code a lifetime that
 * cannot end inside the test, and wait on what it does.
 */
export function codeTimersIn(file: string, source: string): Offence[] {
  const read = prepare(source);
  const { stripped, code } = read;
  if (!/\bBun\s*\.\s*sleep|\bsetTimeout\b|\bsleep\w*\s*\(/i.test(code))
    return [];
  const limit = testLimitMs(code);
  const lines = source.split("\n");

  // The short lengths of time the file hands to code: a key of an object given to a call
  // (`createSignInService({ ttlMs: 40 })`, `build({ handoverTimeoutMs: 150 })`, nested objects
  // included), its value written out or bound in the file to a number.
  const lifetimes: { ms: number; at: number }[] = [];
  for (const m of code.matchAll(/(?<![\w$.?])([A-Za-z_$][\w$]*)\s*:(?!:)/g)) {
    const name = m[1] as string;
    if (!CODE_DURATION.test(name) && !DURATION_NAME.test(name)) continue;
    const from = (m.index as number) + m[0].length;
    const ms = writtenMs(
      stripped.slice(from, expressionEnd(code, from)),
      scaleOf(name),
      code,
      stripped,
    );
    const call = objectArgumentOf(code, m.index as number);
    // Handed to a call, and not the test runner's own limit (a test's, a wait's, a retrying
    // assertion's) nor a child's environment, which CHILD-TIMER reads.
    if (call === null || RUNNER_OPTIONS.test(call)) continue;
    // Bun.serve's `idleTimeout` is in seconds (https://bun.com/docs/api/http).
    const length =
      call === "serve" && name === "idleTimeout" && ms !== null
        ? ms * 1_000
        : ms;
    if (length === null || length <= 0 || length >= limit) continue;
    lifetimes.push({ ms: length, at: m.index as number });
  }
  if (lifetimes.length === 0) return [];

  /*
   * Which tests reach a place in the file: the test it is in; the tests that call the helper it is
   * in (through up to three helpers); or, outside any test or helper (the file's or a describe's
   * setup), every test. A lifetime and a sleep race only where one test reaches both.
   */
  const tests: [number, number][] = [];
  for (const m of code.matchAll(
    /(?<![.\w$])(?:test|it)(?:\s*\.\s*\w+)*\s*\(/g,
  )) {
    const open = (m.index as number) + m[0].length - 1;
    let end = closerOf(code, open);
    // `test.each(table)(name, fn)`: the test is the second call.
    const next = end > 0 ? code.slice(end + 1).search(/\S/) : -1;
    if (next >= 0 && code[end + 1 + next] === "(")
      end = closerOf(code, end + 1 + next);
    if (end > 0) tests.push([m.index as number, end]);
  }
  const helpers: { name: string; from: number; to: number }[] = [];
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=(?!=|>)/g,
  )) {
    const from = (m.index as number) + m[0].length;
    const end = expressionEnd(code, from);
    if (FUNCTION_VALUE.test(code.slice(from, end)))
      helpers.push({ name: m[1] as string, from: m.index as number, to: end });
  }
  for (const m of code.matchAll(
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g,
  )) {
    const open = (m.index as number) + m[0].length - 1;
    const body = functionBody(code, open);
    if (body)
      helpers.push({
        name: m[1] as string,
        from: m.index as number,
        to: code.indexOf(body, open) + body.length,
      });
  }
  const innermost = <T extends { from: number; to: number }>(
    spans: T[],
    at: number,
  ) =>
    spans
      .filter((s) => s.from <= at && at <= s.to)
      .sort((a, b) => a.to - a.from - (b.to - b.from))[0];
  const reachedBy = (at: number, depth = 0): Set<number> | "all" => {
    const test = innermost(
      tests.map(([from, to], i) => ({ from, to, i })),
      at,
    );
    if (test) return new Set([test.i]);
    const helper = innermost(helpers, at);
    if (!helper) return "all";
    if (depth > 3) return new Set();
    const out = new Set<number>();
    for (const call of code.matchAll(
      new RegExp(
        `(?<![\\w$.])${helper.name.replace(/\$/g, "\\$")}\\s*\\(`,
        "g",
      ),
    )) {
      const where = call.index as number;
      if (where >= helper.from && where <= helper.to) continue;
      const by = reachedBy(where, depth + 1);
      if (by === "all") return "all";
      for (const i of by) out.add(i);
    }
    return out;
  };
  const meet = (a: Set<number> | "all", b: Set<number> | "all") =>
    a === "all"
      ? b === "all" || b.size > 0
      : b === "all"
        ? a.size > 0
        : [...a].some((i) => b.has(i));
  const reach = lifetimes.map((l) => ({ ...l, by: reachedBy(l.at) }));

  // Names that sleep for the length they are given: `const sleep = (ms) => Bun.sleep(ms)`,
  // `function pause(ms) { … setTimeout(r, ms) … }`, and `setTimeout as sleep` from
  // node:timers/promises. A helper that polls at a pace of its own (`rows(count)`) is not one.
  const sleepers = new Set<string>();
  const sleeperBodies: [number, number][] = [];
  const sleepsFor = (params: string, body: string) => {
    const first = /^\s*\(?\s*([A-Za-z_$][\w$]*)/.exec(params)?.[1];
    if (!first) return false;
    for (const t of body.matchAll(
      /\bBun\s*\.\s*sleep(?:Sync)?\s*\(|\bsetTimeout\s*\(|\bscheduler\s*\.\s*wait\s*\(/g,
    )) {
      const open = (t.index as number) + t[0].length - 1;
      const close = closerOf(body, open);
      if (close < 0) continue;
      const args = topLevelItems(body.slice(open + 1, close));
      const length =
        /setTimeout/.test(t[0]) && args.length > 1 ? args[1] : args[0];
      if (length !== undefined && word(first).test(length)) return true;
    }
    return false;
  };
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=(?!=|>)/g,
  )) {
    const from = (m.index as number) + m[0].length;
    const end = expressionEnd(code, from);
    const value = code.slice(from, end);
    const head = FUNCTION_VALUE.exec(value);
    if (
      head &&
      sleepsFor(
        head[0].replace(/^\s*(?:async\s*)?(?:function\b[^(]*)?/, ""),
        value,
      )
    ) {
      sleepers.add(m[1] as string);
      sleeperBodies.push([from, end]);
    }
  }
  for (const m of code.matchAll(
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g,
  )) {
    const open = (m.index as number) + m[0].length - 1;
    const body = functionBody(code, open);
    const close = closerOf(code, open);
    if (body && close > 0 && sleepsFor(code.slice(open, close + 1), body)) {
      sleepers.add(m[1] as string);
      const at = code.indexOf(body, open);
      sleeperBodies.push([m.index as number, at + body.length]);
    }
  }
  const promisesTimer = new Set<string>();
  for (const m of stripped.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?timers\/promises["']/g,
  )) {
    for (const part of (m[1] as string).split(",")) {
      const alias = /^\s*setTimeout(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(
        part,
      );
      if (alias) promisesTimer.add(alias[1] ?? "setTimeout");
    }
  }
  const fakeTimers = FAKE_TIMERS.test(code);
  const contexts = contextsFor(read);
  const found: Offence[] = [];
  const consider = (
    at: number,
    close: number,
    matcher: string,
    arg: string | undefined,
  ) => {
    if (sleeperBodies.some(([from, to]) => at >= from && at < to)) return;
    if (arg === undefined) return;
    const ms = writtenMs(arg, 1, code, stripped);
    // Only a sleep that must end before a lifetime does: load only makes a sleep longer, so one
    // meant to outlast a lifetime still does, and one of a length the file does not write is not
    // read here.
    if (ms === null || ms <= 0) return;
    const by = reachedBy(at);
    const raced = reach.find(
      (t) => ms < t.ms && t.ms <= 4 * ms && meet(t.by, by),
    );
    if (!raced) return;
    const line = lineOf(code, at);
    if (saysOnPurpose(lines, line, line - 1)) return;
    found.push({
      file,
      line,
      role: "code-timer",
      matcher: `${matcher} against a ${raced.ms} ms lifetime on line ${lineOf(code, raced.at)}`,
      expression: squash(stripped.slice(at, close + 1)),
      context: contextAt(contexts, at),
    });
  };
  for (const m of code.matchAll(/\bBun\s*\.\s*sleep(?:Sync)?\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
    const close = closerOf(code, open);
    if (close < 0) continue;
    consider(
      m.index as number,
      close,
      "Bun.sleep",
      topLevelItems(stripped.slice(open + 1, close))[0],
    );
  }
  for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1] as string;
    const open = (m.index as number) + m[0].length - 1;
    if (
      /\bfunction\s+$/.test(
        code.slice(Math.max(0, (m.index as number) - 12), m.index as number),
      )
    )
      continue;
    const close = closerOf(code, open);
    if (close < 0) continue;
    const args = topLevelItems(stripped.slice(open + 1, close));
    if (promisesTimer.has(name)) {
      consider(m.index as number, close, name, args[0]);
    } else if (name === "setTimeout") {
      if (fakeTimers) continue;
      // A sleep: the timer only settles a promise (`setTimeout(resolve, 25)`, `() => r()`).
      if (args.length < 2) continue;
      if (
        !/^\s*(?:[A-Za-z_$][\w$]*|\(\s*\)\s*=>\s*[A-Za-z_$][\w$]*\s*\(\s*\))\s*$/.test(
          args[0] as string,
        )
      )
        continue;
      consider(m.index as number, close, "setTimeout", args[1]);
    } else if (sleepers.has(name)) {
      consider(m.index as number, close, name, args[0]);
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** The sources of the modules `file` imports from beside it, as far as they can be read. */
function importedBeside(
  file: string,
  source: string,
  // Each path's text, or null where there is no file: one walk reads a shared helper once.
  read = new Map<string, string | null>(),
): string[] {
  const out: string[] = [];
  for (const m of prepare(source).stripped.matchAll(RELATIVE_IMPORT)) {
    const base = join(file, "..", m[1]);
    for (const candidate of [
      base,
      ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"].map(
        (ext) => base + ext,
      ),
      ...["index.ts", "index.tsx"].map((name) => join(base, name)),
    ]) {
      if (!read.has(candidate))
        try {
          read.set(candidate, readFileSync(candidate, "utf8"));
        } catch {
          // Not this one: a directory, or another extension.
          read.set(candidate, null);
        }
      const text = read.get(candidate);
      if (text != null) {
        out.push(text);
        break;
      }
    }
  }
  return out;
}

/** Directories that hold no test source of ours. */
const SKIP = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  "gen",
  "Pods",
  "fixtures",
]);
const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

/**
 * Every test file, and every helper beside them in a `tests` or `test` directory: a clock pinned in
 * a shared helper (app/tests/query-clock.ts) is the same offence in every test that uses it.
 */
export function testFiles(root: string, inTests = false): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const full = join(root, entry.name);
    if (entry.isDirectory())
      out.push(
        ...testFiles(
          full,
          inTests || entry.name === "tests" || entry.name === "test",
        ),
      );
    else if (
      TEST_FILE.test(entry.name) ||
      (inTests && SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts"))
    )
      out.push(full);
  }
  return out.sort();
}

export function scanTree(root: string, from = root): Offence[] {
  const read = new Map<string, string | null>();
  return testFiles(root).flatMap((file) => {
    const rel = file.slice(from.length + 1);
    const source = readFileSync(file, "utf8");
    return [
      ...offencesIn(rel, source),
      ...racesIn(rel, source),
      ...crossClocksIn(rel, source),
      ...datedIn(rel, source, importedBeside(file, source, read)),
      ...aroundNowIn(rel, source),
      ...sameDayIn(rel, source),
      ...fixtureDatesIn(rel, source, () => recordedData(from)),
      ...deadlineLoopsIn(rel, source),
      ...childTimersIn(rel, source),
      ...shellTimersIn(rel, source),
      ...codeTimersIn(rel, source),
      ...dbClocksIn(rel, source),
    ];
  });
}

export type Allowed = Pick<Offence, "file" | "context" | "expression"> & {
  /** Why it stays: why this site truly cannot change. */
  reason: string;
};
export const key = (o: Pick<Offence, "file" | "context" | "expression">) =>
  JSON.stringify([o.file, o.context, o.expression]);

export function unmatched<
  T extends Pick<Offence, "file" | "context" | "expression">,
>(
  candidates: T[],
  baseline: Pick<Offence, "file" | "context" | "expression">[],
): T[] {
  const remaining = new Map<string, number>();
  for (const b of baseline)
    remaining.set(key(b), (remaining.get(key(b)) ?? 0) + 1);
  return candidates.filter((c) => {
    const n = remaining.get(key(c)) ?? 0;
    if (n === 0) return true;
    remaining.set(key(c), n - 1);
    return false;
  });
}

/** Every offence, one a line, sorted by file and line: all of them, so one run names all to fix. */
export const report = (offences: Offence[]) =>
  [...offences]
    .sort((a, b) =>
      a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
    )
    .map(
      (o) => `${o.file}:${o.line}  (${o.role}, ${o.matcher})  ${o.expression}`,
    );

/** A repository's own settings for the guard (.github/real-clock-bounds.json). */
export type Config = {
  /** The folders scanned, from the repository's root ("." for all of it). */
  roots: string[];
  /** The fewest test files under each path prefix, so a walk that reaches nothing says so. */
  atLeast?: Record<string, number>;
  /** Path prefixes that must hold at least one test file. */
  present?: string[];
  /** The standing offenders, each with why: checked both ways, so the list only shrinks. */
  allow: Allowed[];
};

export const CONFIG = ".github/real-clock-bounds.json";

export function readConfig(root: string): Config {
  return JSON.parse(readFileSync(join(root, CONFIG), "utf8")) as Config;
}

/**
 * Every finding for a repository: offences not on its allow-list, allowances since fixed, and the
 * trees its config expects that the walk did not reach.
 */
export function check(root: string, config = readConfig(root)) {
  const roots = config.roots.map((r) => (r === "." ? root : join(root, r)));
  const scanned = roots
    .filter((r) => existsSync(r))
    .flatMap((r) => scanTree(r, root));
  const files = roots
    .filter((r) => existsSync(r))
    .flatMap((r) => testFiles(r))
    .map((f) => f.slice(root.length + 1));
  const thin = [
    ...Object.entries(config.atLeast ?? {})
      .map(([prefix, least]) => {
        const found = files.filter((f) => f.startsWith(prefix)).length;
        return found > least
          ? ""
          : `${prefix}: ${found} test files, expected more than ${least}`;
      })
      .filter(Boolean),
    ...(config.present ?? [])
      .filter((prefix) => !files.some((f) => f.startsWith(prefix)))
      .map((prefix) => `${prefix}: no test file reached`),
  ];
  return {
    offences: report(unmatched(scanned, config.allow)),
    stale: unmatched(config.allow, scanned).map((entry) => key(entry)),
    thin,
  };
}

if (import.meta.main) {
  const at = process.argv.indexOf("--root");
  const root =
    at >= 0
      ? (process.argv[at + 1] ?? process.cwd())
      : (process.env.CI_ROOT ?? process.cwd());
  const { offences, stale, thin } = check(root);
  for (const line of offences)
    console.log(
      line.includes("(db-clock,")
        ? `A time the database stamped, bounded by this process's clock: ${line}`
        : `A real-clock bound load can break: ${line}`,
    );
  for (const line of stale)
    console.log(`Allowed in ${CONFIG} but fixed since: ${line}`);
  for (const line of thin) console.log(`Too few tests reached: ${line}`);
  process.exit(offences.length || stale.length || thin.length ? 1 : 0);
}
