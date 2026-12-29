/**
 * Cutting a stable release is one command (scripts/release-cut.sh), run as the person releasing, and
 * the release comes from its own release/X.Y branch, never from main.
 *
 * WHY (11 Dec 2026). 1.2.17's release PR waited on a person three times: to start its checks (a
 * pull request a workflow opens starts none), to notice its images were published, and to merge it.
 * The command starts the checks as the person, and merges it as them once its checks pass (a merge
 * made with a workflow's token would start no Publish release).
 *
 * WHY (18 Dec 2026). David: "We need this to come from a release branch, never ever from main." The
 * release PR goes into release/X.Y, which has no required checks of its own, so the command waits
 * for every check on it, `release freeze` (the wait for its images) among them, and merges at the
 * head it checked. It never merges a release PR into main.
 *
 * The script runs for real, against a stand-in for gh that answers the way gh does: JSON, and
 * `--jq` applied by jq, with the state of the run, the pull request and its checks moving on as
 * GitHub's would.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const REPO = "CopilotKit/OpenBot";
const HEAD = "f".repeat(40);
const FROM = "6cf7e0bcad2b4d5f7ee0c65a953b379f1da160bf";

// The stand-in gh. State: the release run's looks before it finishes, the pull request (its base),
// how many looks its checks stay pending, and whether one of them fails.
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const path = process.env.FAKE_STATE;
const s = JSON.parse(readFileSync(path, "utf8"));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
const save = () => writeFileSync(path, JSON.stringify(s));
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const out = (value, code = 0) => {
  save();
  if (value === undefined) process.exit(code);
  const jq = flag("--jq");
  const text = JSON.stringify(value);
  if (!jq) { process.stdout.write(text + "\\n"); process.exit(code); }
  const r = spawnSync("jq", ["-r", jq], { input: text, encoding: "utf8" });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status || code);
};
const [a, b] = args;
if (a === "run" && b === "list") out(s.runs.map((id) => ({ databaseId: id })).reverse());
if (a === "workflow" && b === "run") { s.runs.push(s.runs.length ? Math.max(...s.runs) + 1 : 100); out(undefined); }
if (a === "run" && b === "view") {
  s.runLooks = (s.runLooks ?? 0) + 1;
  const done = s.runLooks > s.runPending;
  if (done) s.pr.open = true;
  out({ status: done ? "completed" : "in_progress", conclusion: done ? s.runConclusion : "" });
}
if (a === "pr" && b === "list")
  out(s.pr.open ? [
    { number: 7, headRefName: "ci/x", baseRefName: "main" },
    { number: s.pr.number, headRefName: "release/publish/v1.3.1", baseRefName: s.pr.base },
  ] : []);
if (a === "pr" && (b === "close" || b === "reopen")) { s.pr.events.push(b); out(undefined); }
if (a === "pr" && b === "merge") {
  if (flag("--match-head-commit") !== s.pr.head) { process.stderr.write("head moved\\n"); process.exit(1); }
  s.pr.state = "MERGED";
  out(undefined);
}
if (a === "pr" && b === "checks") {
  s.checkLooks = (s.checkLooks ?? 0) + 1;
  const done = s.checkLooks > s.checksPending;
  const bucket = done ? "pass" : "pending";
  const value = [
    { name: "verify", bucket },
    { name: "release freeze", bucket },
    { name: "Sign and notarize", bucket: "skipping" },
  ];
  if (done && s.failing) value.push({ name: s.failing, bucket: "fail" });
  out(value, done ? (s.failing ? 1 : 0) : 8);
}
if (a === "pr" && b === "view") out({ state: s.pr.state, headRefOid: s.pr.head });
process.stderr.write("fake gh: no answer for " + args.join(" ") + "\\n");
process.exit(1);
`;

function cut(
  args: string[],
  state: {
    checksPending: number;
    runConclusion?: string;
    base?: string;
    failing?: string;
  },
) {
  const dir = mkdtempSync(join(tmpdir(), "release-cut-"));
  const statePath = join(dir, "state.json");
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(log, "");
  writeFileSync(
    statePath,
    JSON.stringify({
      runs: [98, 99],
      runPending: 2,
      runConclusion: state.runConclusion ?? "success",
      checksPending: state.checksPending,
      failing: state.failing,
      pr: {
        number: 3600,
        open: false,
        state: "OPEN",
        events: [],
        base: state.base ?? "release/1.3",
        head: HEAD,
      },
    }),
  );
  const result = spawnSync(
    "bash",
    [join(root, "scripts/release-cut.sh"), ...args],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        FAKE_STATE: statePath,
        FAKE_LOG: log,
        RELEASE_CUT_POLL: "0",
        GH_FIRST_DELAY: "0",
      },
    },
  );
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as string[]).join(" "));
  rmSync(dir, { recursive: true, force: true });
  return { status: result.status, out: result.stdout + result.stderr, calls };
}

const index = (calls: string[], start: string) =>
  calls.findIndex((call) => call.startsWith(start));
const merges = (calls: string[]) =>
  calls.filter((call) => call.startsWith("pr merge"));

describe("one command cuts a stable release onto its release branch and merges it as the person", () => {
  test("it runs Create release PR, starts the PR's checks as you, waits for every check, and merges it into release/X.Y at the head it checked", () => {
    const result = cut(["patch"], { checksPending: 3 });
    expect(result.status).toBe(0);
    const { calls } = result;
    expect(calls).toContain(
      `workflow run release.yml -R ${REPO} --ref main -f bump=patch -f kind=stable`,
    );
    const close = calls.indexOf(`pr close 3600 -R ${REPO}`);
    const reopen = calls.indexOf(`pr reopen 3600 -R ${REPO}`);
    expect(index(calls, "workflow run")).toBeLessThan(close);
    expect(close).toBeGreaterThan(0);
    expect(reopen).toBeGreaterThan(close);
    // Merged once, by hand as you, as a merge commit (the repository allows no squash), at the head
    // whose checks passed: no auto-merge, which a branch with no required checks would merge at
    // once, and no admin merge.
    expect(merges(calls)).toEqual([
      `pr merge 3600 -R ${REPO} --merge --match-head-commit ${HEAD}`,
    ]);
    const firstPass =
      calls.findIndex((call) => call.startsWith("pr checks")) + 3;
    expect(calls.indexOf(merges(calls)[0] as string)).toBeGreaterThan(
      firstPass,
    );
    expect(result.out).toContain(
      `Merged into release/1.3: https://github.com/${REPO}/pull/3600`,
    );
  });

  test("the commit of main to cut from goes to Create release PR as `from`; anything but a full SHA is refused before GitHub is asked", () => {
    const result = cut(["minor", FROM], { checksPending: 0 });
    expect(result.status).toBe(0);
    expect(result.calls).toContain(
      `workflow run release.yml -R ${REPO} --ref main -f bump=minor -f kind=stable -f from=${FROM}`,
    );
    const short = cut(["minor", "6cf7e0bc"], { checksPending: 0 });
    expect(short.status).toBe(2);
    expect(short.calls).toEqual([]);
  });

  test("a release PR into main is never merged: nothing is released from main", () => {
    const result = cut(["patch"], { checksPending: 0, base: "main" });
    expect(result.status).toBe(1);
    expect(result.out).toContain("nothing is released from main");
    expect(merges(result.calls)).toEqual([]);
  });

  test("a failed check stops it, before anything is merged", () => {
    const result = cut(["patch"], { checksPending: 1, failing: "tests" });
    expect(result.status).toBe(1);
    expect(result.out).toContain("A check on the release PR failed");
    expect(merges(result.calls)).toEqual([]);
  });

  test("a Create release PR run that fails stops it, before anything is merged", () => {
    const result = cut(["patch"], {
      checksPending: 0,
      runConclusion: "failure",
    });
    expect(result.status).toBe(1);
    expect(result.out).toContain("Create release PR ended failure");
    expect(result.calls.filter((call) => call.startsWith("pr "))).toEqual([]);
  });

  test("anything but patch, minor or major is refused before GitHub is asked anything", () => {
    const result = cut(["v1.2.18"], { checksPending: 0 });
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });
});
