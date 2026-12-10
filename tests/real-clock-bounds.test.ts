// tests/real-clock-bounds.test.ts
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
 * through a variable assigned in the same file:
 *   - REMAINING (a clock read on the spot is subtracted: `at - Date.now()`): every bound. Against a
 *     clock the test read into a name before acting (`at - before`) it is the exact bracket, and
 *     is not flagged.
 *   - ELAPSED (the clock comes first: `Date.now() - started`): upper bounds and `toBeCloseTo`.
 *   - Inside `Math.abs(…)`: every bound, as it bounds both sides.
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
 * THE ALLOW-LIST is checked both ways: a new offence fails, and so does a listed one that has since
 * been fixed, so the list only shrinks.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Role =
  | "elapsed"
  | "remaining"
  | "two-sided"
  | "race"
  | "watchdog"
  | "cross-clock"
  | "dated";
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
  let out = "";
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
      out += text.slice(i, j);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (; i < stop; i++) out += text[i] === "\n" ? "\n" : " ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** String and template contents blanked (holes kept), so a clock named in a message is not code. */
function blankLiterals(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const quote = text[i];
    if (quote !== '"' && quote !== "'" && quote !== "`") {
      out += quote;
      i++;
      continue;
    }
    out += quote;
    let j = i + 1;
    while (j < text.length && text[j] !== quote) {
      if (quote !== "`" && text[j] === "\n") break;
      if (text[j] === "\\") {
        out += "  ";
        j += 2;
        continue;
      }
      if (quote === "`" && text[j] === "$" && text[j + 1] === "{") {
        const end = closerOf(text, j + 1);
        const stop = end < 0 ? text.length : end + 1;
        out += text.slice(j, stop);
        j = stop;
        continue;
      }
      out += text[j] === "\n" ? "\n" : " ";
      j++;
    }
    if (text[j] === quote) {
      out += quote;
      j++;
    }
    i = j;
  }
  return out;
}

const OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
function closerOf(code: string, open: number): number {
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
      expr.slice(0, i).trim() !== ""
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
    if (OPEN[c]) depth++;
    else if (c === ")" || c === "]" || c === "}") {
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

export function offencesIn(file: string, source: string): Offence[] {
  const stripped = stripComments(source);
  if (FAKE_CLOCK.test(stripped)) return [];
  const code = blankLiterals(stripped);
  if (!CLOCK.test(code)) return [];

  // Names bound to a bare clock read (`const started = Date.now()`), and names bound to a
  // difference involving one, with its role.
  const clockNames = new Set<string>();
  const derived = new Map<string, Role>();
  const roleOf = (expr: string): Role | null => {
    const e = expr.trim();
    const mentions = (s: string) =>
      CLOCK.test(s) || [...clockNames].some((n) => word(n).test(s));
    if (/\bMath\.abs\s*\(/.test(e) && CLOCK.test(e)) return "two-sided";
    let inner = e;
    while (inner.startsWith("(") && closerOf(inner, 0) === inner.length - 1)
      inner = inner.slice(1, -1).trim();
    const parts = topLevelMinus(inner);
    if (parts) {
      const [left, right] = parts;
      if (mentions(left)) return "elapsed";
      // `at - Date.now()` read after the fact is remaining time. `at - before`, against a clock
      // read the test took BEFORE the action, is the exact bracket and is left alone.
      if (CLOCK.test(right)) return "remaining";
    }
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

  const contexts = contextsOf(code, stripped);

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
    const role = roleOf(subject);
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
  const stripped = stripComments(source);
  const code = blankLiterals(stripped);
  if (!TIMER.test(code)) return [];
  const contexts = contextsOf(code, stripped);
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

  for (const m of code.matchAll(/\bnew\s+Promise\s*(?:<[^()]*?>)?\s*\(/g)) {
    const open = (m.index as number) + m[0].length - 1;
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
  const stripped = stripComments(source);
  if (FAKE_TIMERS.test(stripped)) return [];
  const code = blankLiterals(stripped);
  if (!/\bsetSystemTime\s*\(/.test(code)) return [];
  const names = clockNamesIn(code);
  const real = (text: string) =>
    CLOCK.test(text) || [...names].some((n) => word(n).test(text));
  const contexts = contextsOf(code, stripped);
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
  const stripped = stripComments(source);
  const beside = imported.map(stripComments);
  const all = [stripped, ...beside];
  if (all.some((text) => FAKE_CLOCK.test(text))) return [];
  if (!all.some((text) => FIXED_DATE.test(text))) return [];
  // Its dates are made off the same clock the screen reads, so their words hold any day.
  if (all.some((text) => DATA_FROM_CLOCK.test(blankLiterals(text)))) return [];
  const code = blankLiterals(stripped);
  const contexts = contextsOf(code, stripped);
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

/** The sources of the modules `file` imports from beside it, as far as they can be read. */
function importedBeside(file: string, source: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(source).matchAll(RELATIVE_IMPORT)) {
    const base = join(file, "..", m[1]);
    for (const candidate of [
      base,
      ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"].map(
        (ext) => base + ext,
      ),
      ...["index.ts", "index.tsx"].map((name) => join(base, name)),
    ]) {
      try {
        out.push(readFileSync(candidate, "utf8"));
        break;
      } catch {
        // Not this one: a directory, or another extension.
      }
    }
  }
  return out;
}

const REPO = join(import.meta.dir, "..");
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
function testFiles(root: string, inTests = false): string[] {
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
  return testFiles(root).flatMap((file) => {
    const rel = file.slice(from.length + 1);
    const source = readFileSync(file, "utf8");
    return [
      ...offencesIn(rel, source),
      ...racesIn(rel, source),
      ...crossClocksIn(rel, source),
      ...datedIn(rel, source, importedBeside(file, source)),
    ];
  });
}

type Allowed = Pick<Offence, "file" | "context" | "expression"> & {
  /** Why it stays: why this site truly cannot change. */
  reason: string;
};
const key = (o: Pick<Offence, "file" | "context" | "expression">) =>
  JSON.stringify([o.file, o.context, o.expression]);

const RECORDER =
  "The Recorder (extension/, @openbot/recorder-extension) and its screens are out of scope for this team (standing decision, 8 Dec 2026), so its tests are not changed here.";

/**
 * THE STANDING OFFENDERS. The Recorder's tests, and three sites where
 * the browser gives nothing to wait on instead, each with its reason. Anything else is fixed, not
 * listed.
 */
const ALLOW: Allowed[] = [
  {
    file: "app/tests/renderer-crash.ts",
    context: [],
    expression:
      "setTimeout(()=>{waitingForCrash.delete(told);resolve(renderersCrashed!==before);},CRASH_REPORT_MS)",
    reason:
      "Not a bound on a test: after a test has already failed with Playwright's page-gone words, how long the retry harness waits for Playwright's crash report before calling the failure the test's own. It resolves the moment the crash is reported, never passes a test, and only decides whether a failed one is retried.",
  },
  {
    file: "app/tests/trusted-types.fixture.tsx",
    context: [],
    expression: 'setTimeout(()=>done("didnotrun"),1500)',
    reason:
      'Reads the absence of a frame\'s script, and the browsers give no signal for it: Chromium completes a frame whose srcdoc Trusted Types refused without firing load, WebKit neither loads nor completes it, and a sandboxed frame\'s message can arrive after its load. Tried 10 Dec 2026 (load + posted marker, readyState poll): red in both engines. A slow runner can only turn "ran" into "did not run" for the frame expected to run, which fails loudly.',
  },
  {
    file: "app/tests/long-turn-reopen.test.tsx",
    context: [],
    expression: "expect(opening.answerMs).toBeLessThan(ANSWER_MS)",
    reason:
      "A real-browser load budget, opt-in (OPENBOT_APP_BROWSER): how soon a very long conversation shows its answer is the behaviour under test, the same budget its own wait gives up at, and its causes (renderer memory, element and text counts) are asserted beside it.",
  },
  {
    file: "extension/tests/support/devtools.ts",
    context: [],
    expression:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the test's own source, as written.
      "setTimeout(()=>{waiting.delete(id);reject(newError(`${method}:noanswerin20s`));},20_000)",
    reason: RECORDER,
  },
  {
    file: "app/tests/recorder-browsers.test.tsx",
    context: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the test's own name, as written in its source.
      '`once the person ${how === "cancelled" ? "cancels on" : "closes"} the Connect page, the row says so within a second, with Connect back`',
    ],
    expression: "expect(Date.now()-at).toBeLessThan(1500)",
    reason: RECORDER,
  },
  {
    file: "extension/tests/idle-worker.browser.test.ts",
    context: [],
    expression:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the test's own source, as written.
      "setTimeout(()=>{waiting.delete(id);reject(newError(`${method}:noanswerin20s`));},20_000)",
    reason: RECORDER,
  },
  {
    file: "extension/tests/own-browser.browser.test.ts",
    context: [],
    expression: "setTimeout(resolve,Math.max(0,deadline-Date.now()))",
    reason: RECORDER,
  },
  {
    file: "extension/tests/own-browser.browser.test.ts",
    context: [],
    expression:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the test's own source, as written.
      "setTimeout(()=>reject(newError(`Noanswerto${full.action}in60s`)),60_000)",
    reason: RECORDER,
  },
  {
    file: "extension/tests/page-agent-hook.test.ts",
    context: [],
    expression: "Promise.race([done,Bun.sleep(3_000)])",
    reason: RECORDER,
  },
  {
    file: "extension/tests/steps-capture.test.ts",
    context: [
      '"a link click whose page sends telemetry on every click leaves once its window closes, not when the in-flight cap runs out"',
    ],
    expression:
      "expect(performance.now()-began).toBeLessThan(TIMING.inflightCapMs/2)",
    reason: RECORDER,
  },
  {
    file: "extension/tests/steps-capture.test.ts",
    context: [
      '"a save the page started and its page change cancelled no longer holds the click: the top frame\'s next document ends it"',
    ],
    expression:
      "expect(performance.now()-began).toBeLessThan(TIMING.inflightCapMs/2)",
    reason: RECORDER,
  },
];

function unmatched<T extends Pick<Offence, "file" | "context" | "expression">>(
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

const report = (offences: Offence[]) =>
  offences.map(
    (o) => `${o.file}:${o.line}  (${o.role}, ${o.matcher})  ${o.expression}`,
  );

/*
 * THE WHOLE TREE IS READ ONCE, for both tests below, with the time that takes: a few thousand files,
 * about 2 s on a laptop and 7 s on a CI runner. Read in each test, inside a test's 5 s, both tests
 * timed out on CI though nothing was wrong.
 */
let tree: Offence[] = [];
beforeAll(() => {
  tree = scanTree(REPO);
}, 60_000);
const scanAll = () => tree;

test("no test bounds a real clock in a way load or a second clock can break", () => {
  expect(report(unmatched(scanAll(), ALLOW))).toEqual([]);
  // And the walk reached every tree: a scan of nothing reports nothing.
  const files = testFiles(REPO).map((f) => f.slice(REPO.length + 1));
  expect(files.filter((f) => f.startsWith("app/")).length).toBeGreaterThan(
    1_000,
  );
  for (const tree of [
    "desktop/",
    "mobile/",
    "shared/",
    "extension/",
    "management-agent/",
    "scripts/",
    "tests/",
  ])
    expect(files.some((f) => f.startsWith(tree))).toBe(true);
});

test("the allow-list holds nothing that has since been fixed", () => {
  const stale = unmatched(ALLOW, scanAll());
  expect(stale.map((entry) => key(entry))).toEqual([]);
});

/* CONTROLS: each shape planted in a file on disk and found by the whole scan, and the
 * deterministic counterparts found as nothing. */

let FIXTURES = "";
function fixture(rel: string, text: string): void {
  const full = join(FIXTURES, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text, "utf8");
}

beforeAll(() => {
  FIXTURES = mkdtempSync(join(tmpdir(), "real-clock-bounds-"));
  fixture(
    "deep/flaky.test.ts",
    `test("answers promptly", async () => {
  const started = Date.now();
  await ask();
  expect(Date.now() - started).toBeLessThan(2_000);
});

test("held for the wait it asked for", async () => {
  const held = await resume();
  const wait = held.runAt.getTime() - Date.now();
  expect(wait).toBeLessThanOrEqual(30_000);
});

test("the next sweep is an hour away", () => {
  expect(next - Date.now()).toBeGreaterThan(59 * 60_000);
});

test("expires in an hour", () => {
  expect(Math.abs(Date.parse(at) - Date.now() - hour)).toBeLessThan(1_000);
});

test("compiles in time", () => {
  const t0 = performance.now();
  compile();
  const took = performance.now() - t0;
  expect(took).toBeLessThan(500);
});
`,
  );
  fixture(
    "clean/steady.test.ts",
    `test("waited at least the window", async () => {
  const started = Date.now();
  await wait();
  expect(Date.now() - started).toBeGreaterThanOrEqual(WINDOW_MS);
});

test("held for exactly the wait it asked for", async () => {
  const before = Date.now();
  const held = await resume();
  const after = Date.now();
  expect(held.runAt.getTime()).toBeGreaterThanOrEqual(before + 30_000);
  expect(held.runAt.getTime()).toBeLessThanOrEqual(after + 30_000);
  expect(held.runAt.getTime() - before).toBeGreaterThanOrEqual(30_000);
});

test("a message naming Date.now() - started is not code", () => {
  expect(count("Date.now() - started")).toBeLessThan(3);
});
`,
  );
  fixture(
    "racing/limits.test.ts",
    `test("answers within a second", async () => {
  const outcome = await Promise.race([answer(), Bun.sleep(1_000).then(() => "late")]);
  expect(outcome).not.toBe("late");
});

afterAll(async () => {
  await Promise.race([server.stop(true), Bun.sleep(2_000)]);
});

test("a stuck read is let go", async () => {
  const stuck = new Promise<void>((resolve) => setTimeout(resolve, 1_000));
  await Promise.any([allRead.promise, stuck]);
});

test("the socket opens", async () => {
  const opened = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 5_000);
    socket.onopen = () => {
      clearTimeout(timer);
      resolve(true);
    };
  });
  expect(opened).toBe(true);
});

test("the event arrives", async () => {
  await new Promise((done, fail) => {
    hub.on("event", done);
    setTimeout(fail, 5_000, new Error("no event"));
  });
});
`,
  );
  fixture(
    "clean/waits.test.ts",
    `test("a poll sleeps between reads, and a race of two events is no limit", async () => {
  while (!ready()) await new Promise((resolve) => setTimeout(resolve, 50));
  await Bun.sleep(10);
  const first = await Promise.race([opened, closed]);
  expect(first).toBe("opened");
});

test("the socket opens, on its own events", async () => {
  const opened = await new Promise<boolean>((resolve) => {
    socket.onopen = () => resolve(true);
    socket.onclose = () => resolve(false);
  });
  expect(opened).toBe(true);
});

test("a page's own script is not this test's code", async () => {
  await page.evaluate(\`new Promise((resolve) => {
    frame.onload = () => resolve("loaded");
    setTimeout(() => resolve("timeout"), 500);
  })\`);
});
`,
  );
  fixture(
    "pinned/two-clocks.test.ts",
    `import { setSystemTime } from "bun:test";
test("a call past fifty-one minutes", async () => {
  const started = Date.now();
  await session.start();
  setSystemTime(started + 51 * 60_000);
  expect(session.seconds).toBeGreaterThanOrEqual(51 * 60);
});

test("pinned on the spot", () => {
  setSystemTime(new Date(Date.now() + 60_000));
});
`,
  );
  fixture(
    "pinned/tests/clock-helper.ts",
    `import { setSystemTime } from "bun:test";
export function movingClock() {
  const startedAt = Date.now();
  return (ms: number) => setSystemTime(new Date(startedAt + ms));
}
`,
  );
  fixture(
    "clean/pinned.test.ts",
    `import { setSystemTime } from "bun:test";
const START = Date.UTC(2026, 11, 10, 9);
test("a call past fifty-one minutes, on one clock", async () => {
  setSystemTime(START);
  await session.start();
  setSystemTime(START + 51 * 60_000);
  expect(session.seconds).toBeGreaterThanOrEqual(51 * 60);
  setSystemTime();
});
`,
  );
  fixture(
    "fake/clock.test.ts",
    `import { jest, setSystemTime } from "bun:test";
test("fires after a minute", () => {
  jest.useFakeTimers();
  const started = Date.now();
  jest.advanceTimersByTime(60_000);
  setSystemTime(started + 120_000);
  expect(Date.now() - started).toBeLessThanOrEqual(120_000);
});
`,
  );
  // The shape of app/tests/settings-tool-cards-mine.test.tsx before #3438: a browser's last use
  // written out in a calls file beside the test, and the card's "… ago" asserted on the real clock.
  fixture(
    "dated/tests/cards.calls.ts",
    `export const browsers = [
  { label: "Chrome on a Mac", connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: "2026-12-04T10:00:00.000Z" },
];
`,
  );
  fixture(
    "dated/tests/cards.test.tsx",
    `import { browsers } from "./cards.calls";
test("what you've connected is listed", async () => {
  const view = draw(browsers);
  expect(
    view.getByText(/^Connected .+ from OpenBot, last used .+ ago$/),
  ).toBeTruthy();
});
`,
  );
  // The same card, each way that holds any day: the clock pinned near the data's dates; the data
  // made off the clock the card reads; and words the data gives itself, read back.
  fixture(
    "clean/tests/cards-pinned.test.tsx",
    `import { setSystemTime } from "bun:test";
import { browsers } from "./cards.calls";
test("what you've connected is listed", async () => {
  setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
  const view = draw(browsers);
  expect(view.getByText(/last used .+ ago$/)).toBeTruthy();
  setSystemTime();
});
`,
  );
  fixture(
    "clean/tests/cards.calls.ts",
    `export const browsers = [
  { label: "Chrome on a Mac", connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: "2026-12-04T10:00:00.000Z" },
];
`,
  );
  fixture(
    "clean/tests/cards-from-now.test.tsx",
    `const browsers = [
  { connectedAt: "2026-11-12T09:00:00.000Z", lastUsedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
];
test("what you've connected is listed", async () => {
  expect(draw(browsers).getByText("last used 2 days ago")).toBeTruthy();
});
`,
  );
  fixture(
    "clean/tests/titled.test.tsx",
    `const conversation = { title: "Last year", createdAt: "2025-10-01T10:00:00.000Z" };
test("a conversation shows its title", async () => {
  expect(await draw(conversation).findByText("Last year")).toBeTruthy();
});
`,
  );
});

afterAll(() => {
  if (FIXTURES) rmSync(FIXTURES, { recursive: true, force: true });
});

test("every flaky shape is seen, through a variable and two directories down", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("deep/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher])).toEqual([
    [4, "elapsed", "toBeLessThan"],
    [10, "remaining", "toBeLessThanOrEqual"],
    [14, "remaining", "toBeGreaterThan"],
    [18, "two-sided", "toBeLessThan"],
    [25, "elapsed", "toBeLessThan"],
  ]);
});

test("every promise raced against a timer is seen, raced or settled by hand", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("racing/"));
  expect(hits.map((o) => [o.line, o.role, o.matcher])).toEqual([
    [2, "race", "Promise.race"],
    [7, "race", "Promise.race"],
    [12, "race", "Promise.any"],
    [17, "watchdog", "setTimeout"],
    [29, "watchdog", "setTimeout"],
  ]);
  expect(hits[1]?.expression).toBe(
    "Promise.race([server.stop(true),Bun.sleep(2_000)])",
  );
});

test("a frozen clock pinned at a real reading is seen, through a name, inline, and in a helper beside the tests", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("pinned/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.expression])).toEqual([
    [
      "pinned/tests/clock-helper.ts",
      4,
      "cross-clock",
      "setSystemTime(newDate(startedAt+ms))",
    ],
    [
      "pinned/two-clocks.test.ts",
      5,
      "cross-clock",
      "setSystemTime(started+51*60_000)",
    ],
    [
      "pinned/two-clocks.test.ts",
      10,
      "cross-clock",
      "setSystemTime(newDate(Date.now()+60_000))",
    ],
  ]);
});

test("a screen's words for a fixed date asserted on the real clock are seen, with the dates in a file beside the test", () => {
  const hits = scanTree(FIXTURES).filter((o) => o.file.startsWith("dated/"));
  expect(hits.map((o) => [o.file, o.line, o.role, o.matcher])).toEqual([
    ["dated/tests/cards.test.tsx", 5, "dated", "ago"],
  ]);
});

test("a lower bound on elapsed, an exact bracket, a string, a fake clock, a poll's sleep, a race of events, a page's script and a constant pin are nothing", () => {
  expect(
    report(
      scanTree(FIXTURES).filter(
        (o) =>
          !o.file.startsWith("deep/") &&
          !o.file.startsWith("racing/") &&
          !o.file.startsWith("pinned/") &&
          !o.file.startsWith("dated/"),
      ),
    ),
  ).toEqual([]);
  expect(testFiles(FIXTURES).map((f) => f.slice(FIXTURES.length + 1))).toEqual([
    "clean/pinned.test.ts",
    "clean/steady.test.ts",
    "clean/tests/cards-from-now.test.tsx",
    "clean/tests/cards-pinned.test.tsx",
    "clean/tests/cards.calls.ts",
    "clean/tests/titled.test.tsx",
    "clean/waits.test.ts",
    "dated/tests/cards.calls.ts",
    "dated/tests/cards.test.tsx",
    "deep/flaky.test.ts",
    "fake/clock.test.ts",
    "pinned/tests/clock-helper.ts",
    "pinned/two-clocks.test.ts",
    "racing/limits.test.ts",
  ]);
});

test("an allowance survives reformatting and line shifts but not a second copy", () => {
  const one = offencesIn(
    "x.test.ts",
    'test("t", () => { expect(Date.now() - s).toBeLessThan(9); });',
  );
  const moved = offencesIn(
    "x.test.ts",
    '\n\ntest("t", () => {\n  expect(\n    Date.now() - s,\n  ).toBeLessThan(9);\n});',
  );
  const twice = offencesIn(
    "x.test.ts",
    'test("t", () => { expect(Date.now() - s).toBeLessThan(9); expect(Date.now() - s).toBeLessThan(9); });',
  );
  expect(one).toHaveLength(1);
  expect(unmatched(moved, one)).toEqual([]);
  expect(unmatched(twice, one)).toHaveLength(1);
});
