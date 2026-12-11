/**
 * Every GitHub API call CI makes goes through one place, scripts/gh.sh, which holds GitHub's
 * documented rate-limit rules: on a 403 or 429 it waits for `retry-after`, else for
 * `x-ratelimit-reset` when nothing is left, else at least a minute, doubling, and gives up with
 * exit 75 and a warning past its wait; a sweep keeps a reserve of the hour's quota for the checks
 * people wait on (GH_RESERVE_PERCENT).
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#handle-rate-limit-errors-appropriately
 *
 * On 10 Dec 2026 another repository that runs OpenBot's shared CI spent its token's 1,000 requests
 * an hour: CI's own calls went straight to `gh` with no limit, the sweeps re-read what they had
 * already listed, and each job that needed the API failed until the reset. Each script had its own
 * idea of a rate limit, or none.
 *
 * So this test fails on a raw `gh api`, `gh run`, `gh pr`, ... in a workflow's step, an action, a
 * shell script or a TypeScript script CI runs. A step or script routes them by defining
 * `gh() { bash scripts/gh.sh "$@"; }` before them (or calls `bash scripts/gh.sh ...`); TypeScript
 * spawns `GH` from scripts/gh.ts. A place that truly cannot (a called workflow that checks nothing
 * out) says why on a `gh: not through scripts/gh.sh` comment in the step, and is listed below.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** `gh` subcommands that call GitHub's API. `auth`, `config`, `help`, `version` make no call. */
const API =
  "api|run|pr|issue|release|workflow|label|repo|search|cache|secret|variable|gist|project|ruleset|attestation";
/** A raw call: `gh <subcommand>` at a command's start (after a pipe, `$(`, `&&`, `retry.sh`...). */
const RAW_SH = new RegExp(String.raw`(^|[\s;&|($\x60!])gh\s+(${API})\b`);
/** The exemption, on a comment in the same step or near the top of the file. */
const EXEMPT = "gh: not through scripts/gh.sh";
/** The places exempt, so a new one is a deliberate change here. */
const EXEMPTED = [
  ".github/workflows/stop-run.yml",
  ".github/workflows/supersede.yml",
  "desktop/scripts/local-build.sh",
];

/** Lines of shell that call gh raw, with `gh()` defined nowhere before them. */
export function rawShellCalls(script: string): string[] {
  const found: string[] = [];
  let routed = false;
  for (const line of script.split("\n")) {
    const code = line.replace(/(^|\s)#.*$/, "");
    if (/\bgh\s*\(\)\s*\{[^}]*(gh\.sh|\$\{?gh_sh|\$\{?GH_SH)/.test(code))
      routed = true;
    if (!RAW_SH.test(code)) continue;
    // `retry.sh gh ...` is raw even after a gh() function: retry.sh runs the gh binary.
    const viaRetry = /retry\.sh"?\s+gh\s/.test(code);
    if (routed && !viaRetry) continue;
    found.push(line.trim());
  }
  return found;
}

/** TypeScript that spawns `gh` itself for an API call (not `gh auth token`, which calls nothing). */
export function rawTsSpawns(source: string): string[] {
  const found: string[] = [];
  // A script whose one runner hands every "gh" argv to GH (`cmd[0] === "gh" ? [...GH, ...]`), so
  // its call sites (and the tests that fake them) keep naming "gh".
  if (
    /\[0\] === "gh"/.test(source) &&
    /\[\.\.\.GH, \.\.\.\w+\.slice\(1\)\]/.test(source)
  )
    return found;
  const spawn =
    /(?:spawnSync|spawn|exec|run|command|historyCommand)\(\s*\[?\s*"gh"\s*,\s*(?:\[\s*)?(?:"(\w+)"|\.\.\.)/g;
  for (const match of source.matchAll(spawn))
    if (match[1] !== "auth") found.push(match[0]);
  // An argv list that starts with "gh" on its own line, as `[\n "gh",\n "api",`.
  for (const match of source.matchAll(/\[\s*\n\s*"gh",\s*\n\s*"(\w+)"/g))
    if (match[1] !== "auth") found.push(match[0].replace(/\s+/g, " "));
  return found;
}

function walk(dir: string, keep: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || (name.startsWith(".") && name !== ".github"))
      continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path, keep));
    else if (keep(path)) out.push(path);
  }
  return out;
}

const NOT_CI = /\.test\.tsx?$|\.fixtures?\/|fixtures\/|\/fake-|\/gh\.sh$/;
const rel = (path: string) => relative(ROOT, path);

type Step = { run?: string; name?: string };
type Job = { steps?: Step[] };

/** Every step's shell in workflows and composite actions, with where it is. */
function workflowSteps() {
  const files = [
    ...walk(join(ROOT, ".github/workflows"), (p) => /\.ya?ml$/.test(p)),
    ...walk(join(ROOT, ".github/actions"), (p) => /action\.ya?ml$/.test(p)),
  ];
  const steps: { where: string; file: string; run: string; text: string }[] =
    [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const doc = Bun.YAML.parse(text) as {
      jobs?: Record<string, Job>;
      runs?: { steps?: Step[] };
    };
    const lists: [string, Step[]][] = [
      ...Object.entries(doc.jobs ?? {}).map(
        ([id, job]) => [id, job.steps ?? []] as [string, Step[]],
      ),
      ["(action)", doc.runs?.steps ?? []],
    ];
    for (const [id, list] of lists)
      for (const step of list)
        if (step.run)
          steps.push({
            where: `${rel(file)} :: ${id} :: ${step.name ?? "(unnamed)"}`,
            file: rel(file),
            run: step.run,
            text,
          });
  }
  return steps;
}

/** Whether the comment just above a step's `run:` (or in it) carries the exemption. */
function exemptStep(text: string, run: string) {
  const first = run.split("\n").find((line) => line.trim()) ?? "";
  const at = text.indexOf(first.trim());
  const before = text.slice(Math.max(0, at - 600), at);
  return before.includes(EXEMPT) || run.includes(EXEMPT);
}

describe("every GitHub API call CI makes goes through scripts/gh.sh", () => {
  test("no workflow step or action calls gh raw", () => {
    const raw: string[] = [];
    for (const step of workflowSteps()) {
      const calls = rawShellCalls(step.run);
      if (calls.length === 0) continue;
      if (exemptStep(step.text, step.run)) {
        expect(EXEMPTED).toContain(step.file);
        continue;
      }
      raw.push(...calls.map((call) => `${step.where}: ${call}`));
    }
    expect(raw).toEqual([]);
  });

  test("no shell script CI runs calls gh raw", () => {
    const raw: string[] = [];
    for (const file of [
      ...walk(join(ROOT, "scripts"), (p) => p.endsWith(".sh")),
      ...walk(join(ROOT, "desktop/scripts"), (p) => p.endsWith(".sh")),
    ]) {
      if (NOT_CI.test(file)) continue;
      const text = readFileSync(file, "utf8");
      const calls = rawShellCalls(text);
      if (calls.length === 0) continue;
      if (text.includes(EXEMPT)) {
        expect(EXEMPTED).toContain(rel(file));
        continue;
      }
      raw.push(...calls.map((call) => `${rel(file)}: ${call}`));
    }
    expect(raw).toEqual([]);
  });

  test("no TypeScript script CI runs spawns gh raw", () => {
    const raw: string[] = [];
    for (const file of [
      ...walk(join(ROOT, "scripts"), (p) => p.endsWith(".ts")),
      ...walk(join(ROOT, "desktop/scripts"), (p) => p.endsWith(".ts")),
    ]) {
      if (NOT_CI.test(file)) continue;
      const calls = rawTsSpawns(readFileSync(file, "utf8"));
      raw.push(...calls.map((call) => `${rel(file)}: ${call}`));
    }
    expect(raw).toEqual([]);
  });

  test("each exemption is still there, and still needed", () => {
    for (const file of EXEMPTED) {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect({ file, exempt: text.includes(EXEMPT) }).toEqual({
        file,
        exempt: true,
      });
    }
  });
});

describe("the check itself catches what it is for", () => {
  test("raw calls in shell are caught, routed ones are not", () => {
    expect(rawShellCalls('gh api "repos/$R/actions/runs"')).toHaveLength(1);
    expect(rawShellCalls("x=$(gh run list --json id)")).toHaveLength(1);
    expect(
      rawShellCalls("bash scripts/retry.sh gh release download v1"),
    ).toHaveLength(1);
    expect(rawShellCalls("  echo hi | gh pr view 3")).toHaveLength(1);
    expect(rawShellCalls("# gh api in a comment")).toEqual([]);
    expect(rawShellCalls("gh auth token")).toEqual([]);
    expect(rawShellCalls("bash scripts/gh.sh api rate_limit")).toEqual([]);
    expect(
      rawShellCalls(
        'gh() { bash scripts/gh.sh "$@"; }\ngh api repos/x\ngh run cancel 1',
      ),
    ).toEqual([]);
    // retry.sh runs the binary, not the function.
    expect(
      rawShellCalls(
        'gh() { bash scripts/gh.sh "$@"; }\nbash scripts/retry.sh gh release list',
      ),
    ).toHaveLength(1);
  });

  test("raw spawns in TypeScript are caught, routed ones and gh auth token are not", () => {
    expect(rawTsSpawns('spawnSync("gh", ["api", path])')).toHaveLength(1);
    expect(rawTsSpawns('Bun.spawnSync(["gh", "api", url])')).toHaveLength(1);
    expect(rawTsSpawns('Bun.spawnSync(["gh", ...args])')).toHaveLength(1);
    expect(
      rawTsSpawns('run([\n    "gh",\n    "release",\n    "list"])').length,
    ).toBeGreaterThan(0);
    expect(
      rawTsSpawns(
        'const r = (cmd) => spawn(cmd[0] === "gh" ? [...GH, ...cmd.slice(1)] : cmd);\nr(["gh", "api", "x"]);',
      ),
    ).toEqual([]);
    expect(rawTsSpawns('Bun.spawnSync(["gh", "auth", "token"])')).toEqual([]);
    expect(rawTsSpawns('Bun.spawnSync([...GH, "api", url])')).toEqual([]);
  });
});
