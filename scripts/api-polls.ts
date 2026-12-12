#!/usr/bin/env bun
/**
 * NO CI POLL ASKS GITHUB'S API MORE THAN ONCE A MINUTE, OR LOOPS ON IT WITHOUT BACKING OFF.
 *
 * Every workflow in a repository shares its Actions token's hour of REST requests. On 12 Dec 2026
 * the backend's ran out (0 of 5,000 at 02:04Z), and a check or gate that reads a run every few
 * seconds while it waits is the cheapest way to spend it. GitHub's own guidance: wait on an event
 * rather than poll; when polling, "poll only as often as you need to, on a fixed schedule", and back
 * off on a rate limit, at least a minute (docs.github.com, "Best practices for using the REST API",
 * and "Rate limits for the REST API", read 12 Dec 2026).
 *
 * The rule, over every workflow and action (their `run:` scripts), every shell script and every CI
 * script under scripts/ and .github/:
 * - a loop that sleeps (a poll) and calls GitHub's API (`gh api`, `gh run`, `gh pr`, scripts/gh.sh,
 *   GH from scripts/gh.ts, or a fetch of api.github.com) sleeps at least MIN_SECONDS (60) a turn,
 *   or backs off: its wait grows each turn (`wait=$((wait * 2))`, `delay *= 2`, `Math.min(... * 2`);
 * - a loop with no end of its own (`while :`, `while true`, `until`, `for (;;)`, `while (true)`) that
 *   calls the API sleeps, by the rule above, or it spins on the hour.
 * A loop over a list (`for id in ...`, `while read`, `for (const x of ...)`) is not a poll: it asks
 * once per item, and each item is counted by the script's own request budget.
 *
 * A poll that must ask more often says why on the line before it: `# api poll: <reason>` (or
 * `// api poll: <reason>`). Nothing in either repository needs it today.
 *
 * Usage: bun scripts/api-polls.ts [paths...]   (no paths: every tracked file the rule covers)
 * ci-reads: .github/** scripts/** (every file the rule covers, found by git ls-files)
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const MIN_SECONDS = 60;

/** A line that calls GitHub's API. */
const API_CALL =
  /(^|[\s"'`(|;&$])gh\s+(api|run|pr|issue|workflow|release|search|cache|label|repo|ruleset)\b|scripts\/gh\.sh\b|\bgh\.sh["']?\s|\[\s*\.\.\.GH\s*,|\bGH\b\s*,\s*["'`]|\bgh(Json|Api|Rest|Graphql)?\(\s*\[|["'`]gh["'`]\s*,\s*["'`](api|run|pr|issue|workflow|release)["'`]|api\.github\.com|\$\{?GITHUB_API_URL\b|octokit\.|\brun\(\s*\[\s*["'`](api|run|pr)["'`]/;
const MARK = /(#|\/\/)\s*api poll: \S/;

/** The files the rule covers. */
export const COVERED =
  /^(\.github\/.+\.ya?ml|\.github\/.+\.(sh|ts)|scripts\/.+\.(sh|ts))$/;
/** Not CI: tests (they drive fakes with no clock), and this file. */
export const NOT_COVERED =
  /(\.test\.ts|\/fake-[\w-]+\.ts|^scripts\/api-polls\.ts)$/;

type Loop = { start: number; end: number; header: string; body: string[] };

const comment = (line: string) => /^\s*(#|\/\/|\*|\/\*)/.test(line);

/**
 * Seconds a `sleep` argument means: a number, `1m`, or a variable the file sets to one (`poll=30`,
 * `poll="${WAIT_POLL:-30}"`: its default); undefined when it can't be told.
 */
function shellSeconds(arg: string, text: string): number | undefined {
  const m = /^["']?(\d+(?:\.\d+)?)([smh]?)["']?$/.exec(arg);
  if (m) {
    const n = Number(m[1]);
    return m[2] === "m" ? n * 60 : m[2] === "h" ? n * 3600 : n;
  }
  const name = /^["']?\$\{?(\w+)\}?["']?$/.exec(arg)?.[1];
  if (!name) return undefined;
  const set = new RegExp(
    `(?:^|[\\s;])(?:local\\s+|export\\s+)?${name}=["']?(?:\\$\\{\\w+:-)?(\\d+)\\b`,
    "m",
  ).exec(text);
  if (set) return Number(set[1]);
  // A workflow step's env: `NAME: "30"`.
  const env = new RegExp(`^\\s*${name}:\\s*["']?(\\d+)["']?\\s*$`, "m").exec(
    text,
  );
  return env ? Number(env[1]) : undefined;
}

/** Milliseconds a sleep's argument means in TypeScript: a literal, a `N * 1000`, or a const of either. */
function tsMillis(arg: string, text: string): number | undefined {
  const literal = (s: string): number | undefined => {
    const t = s.replace(/_/g, "").trim();
    let m = /^(\d+(?:\.\d+)?)$/.exec(t);
    if (m) return Number(m[1]);
    m = /^(\d+(?:\.\d+)?)\s*\*\s*1000$/.exec(t);
    if (m) return Number(m[1]) * 1000;
    m = /^(\d+(?:\.\d+)?)\s*\*\s*60\s*\*\s*1000$/.exec(t);
    if (m) return Number(m[1]) * 60_000;
    return undefined;
  };
  const direct = literal(arg);
  if (direct !== undefined) return direct;
  const name = /^([A-Za-z_$][\w$]*)$/.exec(arg.trim())?.[1];
  if (!name) return undefined;
  const def = new RegExp(
    `(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*([^;\\n]+)`,
  ).exec(text);
  return def ? literal(def[1] as string) : undefined;
}

/** Shell loops: `while|until|for ... do` to its matching `done`, nested ones included. */
function shellLoops(lines: string[]): Loop[] {
  const loops: Loop[] = [];
  const open: { start: number; header: string }[] = [];
  lines.forEach((raw, i) => {
    if (comment(raw)) return;
    // Words inside quotes ("waiting for the run") are not keywords, and a comment is not code.
    const line = raw
      .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""')
      .replace(/(^|\s)#.*$/, "");
    for (const m of line.matchAll(
      /(?:^\s*|[;&|(]\s*|\b(?:do|then|else)\s+)(while|until|for)\s|(?:^\s*|[;&|]\s*)(done)\b/g,
    )) {
      if (m[1])
        open.push({
          start: i,
          header: raw.trim().replace(/^.*?\b(while|until|for)\s/, "$1 "),
        });
      else {
        const top = open.pop();
        if (top)
          loops.push({
            start: top.start,
            end: i,
            header: top.header,
            body: lines.slice(top.start, i + 1),
          });
      }
    }
  });
  return loops;
}

/** TypeScript loops: `while (`, `for (`, `do {` to their closing brace. */
function tsLoops(lines: string[]): Loop[] {
  const loops: Loop[] = [];
  lines.forEach((raw, i) => {
    if (comment(raw)) return;
    if (!/(^|[\s;}])(while\s*\(|for\s*\(|do\s*\{)/.test(raw)) return;
    let depth = 0;
    let seen = false;
    for (let j = i; j < lines.length; j++) {
      const line = (lines[j] as string)
        .replace(/\/\/.*$/, "")
        .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "''");
      for (const ch of line) {
        if (ch === "{") {
          depth++;
          seen = true;
        } else if (ch === "}") depth--;
      }
      if (seen && depth <= 0) {
        loops.push({
          start: i,
          end: j,
          header: raw.trim(),
          body: lines.slice(i, j + 1),
        });
        return;
      }
      if (!seen && j > i + 3) return; // a one-line loop with no braces
    }
  });
  return loops;
}

const UNBOUNDED_SHELL = /^(while\s+(:|true)\b|until\b)/;
const UNBOUNDED_TS =
  /^(while\s*\(\s*(true|1)\s*\)|for\s*\(\s*;\s*;\s*\)|do\s*\{)/;
const LIST_SHELL =
  /^(for\s+\w+\s+in\b(?!\s+\$\(seq\b)|while\s+(IFS=\S*\s+)?read\b)/;
const LIST_TS = /^for\s*\(\s*(const|let|var)\s+[^;]+\s+(of|in)\s/;
/** A loop that walks the pages of one answer. */
const PAGES =
  /hasNextPage|endCursor|\bnext_page\b|\bpage\s*(\+\+|\+=)|\bpage=\$\(\(|rel="?next/;
/** A wait that grows each turn. */
const BACKOFF =
  /\w+\s*=\s*\$\(\(\s*\w+\s*\*\s*\d|\*\s*2\s*\*\*|\w+\s*\*=\s*\d|\w+\s*<<=|Math\.min\([^)]*\*\s*\d|\*\s*2\s*\*\*\s*\(?\s*\w+|2\s*\*\*\s*\(?\s*\w+/;

/** What breaks the rule in one file. */
export function pollProblems(path: string, text: string): string[] {
  const ts = /\.ts$/.test(path);
  const lines = text.split("\n");
  const loops = ts ? tsLoops(lines) : shellLoops(lines);
  const problems: string[] = [];
  for (const loop of loops) {
    const calls = loop.body.some(
      (line) => !comment(line) && API_CALL.test(line),
    );
    if (!calls) continue;
    // An inner loop is judged on its own: only this loop's own lines count for its sleep.
    const inner = loops.filter(
      (other) =>
        other !== loop && other.start > loop.start && other.end < loop.end,
    );
    const own = loop.body.filter(
      (_, k) =>
        !inner.some((o) => loop.start + k > o.start && loop.start + k < o.end),
    );
    const before = lines
      .slice(Math.max(0, loop.start - 3), loop.start + 1)
      .join("\n");
    if (MARK.test(before)) continue;
    const header = loop.header;
    if ((ts ? LIST_TS : LIST_SHELL).test(header)) continue;
    const sleeps = own.flatMap((line) => {
      if (comment(line)) return [];
      if (ts) {
        return [
          ...line.matchAll(
            /(?:Bun\.sleep(?:Sync)?|sleep|wait|setTimeout)\(\s*(?:[^,()]*,\s*)?([^(),]+(?:\([^)]*\))?)\s*\)/g,
          ),
        ].map((m) => ({
          arg: (m[1] as string).trim(),
          seconds: (tsMillis(m[1] as string, text) ?? Number.NaN) / 1000,
        }));
      }
      return [...line.matchAll(/(?:^|[\s;&|(])sleep\s+(\S+)/g)].map((m) => ({
        arg: m[1] as string,
        seconds: shellSeconds(m[1] as string, text) ?? Number.NaN,
      }));
    });
    const backoff = own.some((line) => !comment(line) && BACKOFF.test(line));
    const where = `${path}:${loop.start + 1}`;
    const unbounded = (ts ? UNBOUNDED_TS : UNBOUNDED_SHELL).test(header);
    if (sleeps.length === 0) {
      // Reading the pages of one answer (a cursor, a page number) ends when the pages do.
      const pages = own.some((line) => !comment(line) && PAGES.test(line));
      if (unbounded && !pages)
        problems.push(
          `${where}: a loop with no end of its own calls GitHub's API with no wait between turns. Wait at least ${MIN_SECONDS}s a turn, or back off.`,
        );
      continue;
    }
    if (backoff) continue;
    const short = sleeps.filter((s) => !(s.seconds >= MIN_SECONDS));
    if (short.length === sleeps.length)
      problems.push(
        `${where}: polls GitHub's API every ${short.map((s) => (Number.isNaN(s.seconds) ? s.arg : `${s.seconds}s`)).join(", ")}. Poll every ${MIN_SECONDS}s or more, back off, or wait on an event (workflow_run, check_suite) instead.`,
      );
  }
  return problems;
}

/** Every tracked file the rule covers. */
export function covered(root: string): string[] {
  const out = Bun.spawnSync(["git", "ls-files"], { cwd: root, stdout: "pipe" });
  return out.stdout
    .toString()
    .split("\n")
    .filter((path) => COVERED.test(path) && !NOT_COVERED.test(path));
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const paths = process.argv.slice(2);
  const all = (paths.length ? paths : covered(root)).flatMap((path) =>
    pollProblems(path, readFileSync(join(root, path), "utf8")),
  );
  for (const problem of all) console.log(problem);
  console.log(`${all.length} polls break the rule.`);
  process.exit(all.length ? 1 : 0);
}
