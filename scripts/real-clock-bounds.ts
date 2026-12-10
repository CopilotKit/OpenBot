#!/usr/bin/env bun
// scripts/real-clock-bounds.ts
//
// THE REAL-CLOCK GUARD, kept once, here: tests/real-clock-bounds.test.ts holds this repository to
// it, and another repository that uses this module can hold itself to it the same way. Each
// repository says which trees it scans and what it allows in its own .github/real-clock-bounds.json:
//
//   { "trees": ["app", "tests"], "atLeast": { "app": 300 },
//     "allow": [{ "file", "context", "expression", "reason" }] }
//
//   bun scripts/real-clock-bounds.ts [--root <repository>]   prints what fails, and exits 1 if any
/**
 * NO TEST MAY BOUND A REAL CLOCK THE WAY LOAD CAN BREAK, read off the source rather than run.
 *
 * One shape is UNPINNED: A FAKE CLOCK PINNED TO A REAL READ TOO LATE. app/tests/voice-long-call
 * .test.ts read `const started = Date.now()` on the real clock, started the call (which read the real
 * clock again, a millisecond or more later on a busy runner), and only then moved Bun's clock to
 * `setSystemTime(started + 51 * 60_000)`: the call's length came out 3,059 s against a floor of
 * 3,060 on #3374 and #3375 (2026-12-10), on both of each run's attempts, so a retry could not help.
 * In a file on the fake clock, a `setSystemTime(<name> …)` whose name was read off the real clock is
 * flagged unless the clock was pinned (`setSystemTime(…)`) before that name was read. The fix is to
 * pin first: `setSystemTime(new Date("…"))` or `setSystemTime(Date.now())`, then read.
 *
 * On 10 Dec 2026 three tests went red on loaded machines by a few milliseconds: a wait measured as
 * 30,003 ms against a 30,000 ms limit, a schedule an hour ahead read as 3,600,001 ms against
 * 3,600,000, and a "within" bound a busy runner overshot. None of them was wrong about the code. Each
 * asserted a number read off the real clock, and the real clock is not under the test's control.
 *
 * Two facts decide which of those numbers can be bounded:
 *
 *   - LOAD ONLY MAKES ELAPSED TIME BIGGER, and only makes the time remaining to a deadline SMALLER.
 *     So `Date.now() - started` may be bounded from below (a real wait never ends early) but an
 *     upper bound on it fails whenever the machine is slow.
 *   - A TIME THE CODE SCHEDULED, read back against `Date.now()`, depends on how long the test took
 *     to read it, and on WHICH clock scheduled it. The database stamps `now() + delay` on its own
 *     clock, which runs a few milliseconds apart from this process's (that is the 30,003 and the
 *     3,600,001). So `scheduledAt - Date.now()` may not be bounded either way.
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
 * A file that runs on Bun's fake clock (`useFakeTimers(` or `setSystemTime(`) is scanned only for
 * the clock moved from a real read taken before it was pinned (UNPINNED, above): otherwise there
 * `Date.now()` is the test's own.
 *
 * THE ALLOW-LIST (each repository's .github/real-clock-bounds.json) is checked both ways: a new
 * offence fails, and so does a listed one that has since been fixed, so the list only shrinks.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Line and block comments blanked, every other byte position left alone: newlines are kept, so
 * line numbers are the file's.
 */
export function stripComments(text: string): string {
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

export type Role = "elapsed" | "remaining" | "two-sided" | "unpinned";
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

/** The end of the expression that starts at `from`: the first top-level `;`, `,` or newline-led statement. */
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
export const squash = (s: string) =>
  s.replace(/\s+/g, "").replace(/,([)\]}])/g, "$1");

/**
 * A fake clock moved to a time counted from a real read taken before the clock was pinned: in
 * `const t = Date.now(); start(); setSystemTime(t + x)`, the code read the real clock after `t`, so
 * its own start is later than `t` by however long `start()` took.
 */
function unpinnedIn(file: string, stripped: string): Offence[] {
  const code = blankLiterals(stripped);
  const found: Offence[] = [];
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=\s*(?:Date\.now\(\)|new Date\(\)\.(?:getTime|valueOf)\(\)|performance\.timeOrigin\s*\+\s*performance\.now\(\))\s*[;\n]/g,
  )) {
    const name = m[1] ?? "";
    const readAt = (m.index as number) + m[0].length;
    const rest = code.slice(readAt);
    const set = new RegExp(
      `\\bsetSystemTime\\s*\\(\\s*(?:new Date\\(\\s*)?${name.replace(/\$/g, "\\$")}(?![\\w$])`,
    ).exec(rest);
    if (!set) continue;
    // Pinned in between: the clock stood still from the read on.
    const before = code.slice(0, m.index as number);
    const lastTest = Math.max(
      before.lastIndexOf("test("),
      before.lastIndexOf("it("),
      before.lastIndexOf("beforeEach("),
    );
    const pinnedBefore = /\bsetSystemTime\s*\(\s*[^)\s]/.test(
      before.slice(Math.max(0, lastTest)),
    );
    const between = rest.slice(0, set.index);
    if (pinnedBefore || /\bsetSystemTime\s*\(/.test(between)) continue;
    // Nothing ran in between that could read the clock (no call: `for (`, `if (` and the like are
    // not calls), so the read and the move are one instant.
    const calls = [...between.matchAll(/([\w$]+|[)\]])\s*\(/g)].filter(
      (call) =>
        !/^(?:for|if|while|switch|catch|return|typeof|await)$/.test(
          call[1] ?? "",
        ),
    );
    if (!calls.length) continue;
    const at = readAt + set.index;
    const close = closerOf(code, code.indexOf("(", at));
    found.push({
      file,
      line: lineOf(code, at),
      role: "unpinned",
      matcher: "setSystemTime",
      expression: squash(stripped.slice(at, close < 0 ? at + 40 : close + 1)),
      context: [],
    });
  }
  return found;
}

export function offencesIn(file: string, source: string): Offence[] {
  const stripped = stripComments(source);
  if (FAKE_CLOCK.test(stripped)) return unpinnedIn(file, stripped);
  const code = blankLiterals(stripped);
  if (!CLOCK.test(code)) return [];

  // Names bound to a bare clock read (`const started = Date.now()`), and names bound to a
  // difference involving one, with its role.
  const clockNames = new Set<string>();
  const derived = new Map<string, Role>();
  const roleOf = (expr: string): Role | null => {
    const e = expr.trim();
    const mentions = (s: string) =>
      CLOCK.test(s) ||
      [...clockNames].some((n) =>
        new RegExp(`(?<![\\w$.])${n.replace(/\$/g, "\\$")}(?![\\w$])`).test(s),
      );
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
    // A name derived from one, used again: `took / 1000`, `wait`.
    for (const [name, role] of derived)
      if (new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(e)) return role;
    return null;
  };
  for (const m of code.matchAll(
    /(?:\b(?:const|let|var)\s+|(?<![\w$.=!<>])(?=[A-Za-z_$][\w$]*\s*=[^=>]))([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=(?!=|>)/g,
  )) {
    const from = (m.index as number) + m[0].length;
    const expr = code.slice(from, expressionEnd(code, from));
    if (new RegExp(`^\\s*(?:${CLOCK.source})[^-+*/]*$`).test(expr)) {
      clockNames.add(m[1]);
      continue;
    }
    const role = roleOf(expr);
    if (role) derived.set(m[1], role);
  }

  const contexts: { start: number; end: number; name: string }[] = [];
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
      context: contexts
        .filter(
          (c) => c.start <= (m.index as number) && c.end >= (m.index as number),
        )
        .map((c) => c.name),
    });
  }
  return found;
}

export function testFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name.startsWith(".")
    )
      continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

export function scanTree(root: string, from = root): Offence[] {
  return testFiles(root).flatMap((file) =>
    offencesIn(file.slice(from.length + 1), readFileSync(file, "utf8")),
  );
}

export type Allowed = Pick<Offence, "file" | "context" | "expression"> & {
  /** Why it stays: a test against a real container, browser or service that only runs in CI. */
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

export const report = (offences: Offence[]) =>
  offences.map(
    (o) =>
      `${o.file}:${o.line}  (${o.role}, ${o.matcher})  ${o.expression}  in ${JSON.stringify(o.context)}`,
  );

/** A repository's own settings for the guard (.github/real-clock-bounds.json). */
export type Config = {
  /** The trees of the repository that hold tests, from its root. */
  trees: string[];
  /** The fewest test files each tree must hold, so a walk that reaches nothing reports nothing loudly. */
  atLeast?: Record<string, number>;
  /** The standing offenders, each with why: checked both ways, so the list only shrinks. */
  allow: Allowed[];
};

export const CONFIG = ".github/real-clock-bounds.json";

export function readConfig(root: string): Config {
  return JSON.parse(readFileSync(join(root, CONFIG), "utf8")) as Config;
}

/** Every finding for a repository: new offences, allowances since fixed, and trees too thin. */
export function check(root: string, config = readConfig(root)) {
  const scanned = config.trees
    .filter((tree) => existsSync(join(root, tree)))
    .flatMap((tree) => scanTree(join(root, tree), root));
  const thin = Object.entries(config.atLeast ?? {})
    .map(([tree, least]) => {
      const found = existsSync(join(root, tree))
        ? testFiles(join(root, tree)).length
        : 0;
      return found < least
        ? `${tree}: ${found} test files, expected at least ${least}`
        : "";
    })
    .filter(Boolean);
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
    console.log(`A real-clock bound load can break: ${line}`);
  for (const line of stale)
    console.log(`Allowed in ${CONFIG} but fixed since: ${line}`);
  for (const line of thin) console.log(`Too few tests reached: ${line}`);
  process.exit(offences.length || stale.length || thin.length ? 1 : 0);
}
