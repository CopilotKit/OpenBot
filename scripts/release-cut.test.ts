/**
 * Cutting a stable release is one command (scripts/release-cut.sh), run as the person releasing.
 *
 * WHY (11 Dec 2026). 1.2.17's release PR waited on a person three times: to start its checks (a
 * pull request a workflow opens starts none), to notice its images were published, and to merge it.
 * Its required checks were green at 09:48, its images were out around 10:35, and it merged by hand
 * at 11:10. The command starts the checks as the person, turns on auto-merge as them (a merge made
 * with a workflow's token would start no Publish release), and stays until it has merged.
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

// The stand-in gh. State: the release run's looks before it finishes, the pull request, how many
// looks its checks stay pending, and whether auto-merge merges it once they pass (it does not when
// it waits on a review).
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const path = process.env.FAKE_STATE;
const s = JSON.parse(readFileSync(path, "utf8"));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
const save = () => writeFileSync(path, JSON.stringify(s));
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const out = (value) => {
  save();
  if (value === undefined) process.exit(0);
  const jq = flag("--jq");
  const text = JSON.stringify(value);
  if (!jq) { process.stdout.write(text + "\\n"); process.exit(0); }
  const r = spawnSync("jq", ["-r", jq], { input: text, encoding: "utf8" });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status ?? 1);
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
  out(s.pr.open ? [{ number: 7, headRefName: "ci/x" }, { number: s.pr.number, headRefName: "release/publish/v1.2.18" }] : []);
if (a === "pr" && (b === "close" || b === "reopen")) { s.pr.events.push(b); out(undefined); }
if (a === "pr" && b === "merge") {
  if (args.includes("--auto")) s.pr.auto = true; else s.pr.state = "MERGED";
  out(undefined);
}
if (a === "pr" && b === "checks") {
  s.checkLooks = (s.checkLooks ?? 0) + 1;
  const pass = s.checkLooks > s.checksPending;
  if (pass && s.pr.auto && s.autoMerges && s.pr.events.at(-1) === "reopen") s.pr.state = "MERGED";
  save();
  const value = [{ bucket: pass ? "pass" : "pending" }, { bucket: pass ? "pass" : "pending" }];
  const r = spawnSync("jq", ["-r", flag("--jq")], { input: JSON.stringify(value), encoding: "utf8" });
  process.stdout.write(r.stdout);
  process.exit(pass ? 0 : 8);
}
if (a === "pr" && b === "view") out({ state: s.pr.state });
process.stderr.write("fake gh: no answer for " + args.join(" ") + "\\n");
process.exit(1);
`;

function cut(
  bump: string,
  state: { checksPending: number; autoMerges: boolean; runConclusion?: string },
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
      autoMerges: state.autoMerges,
      pr: { number: 3600, open: false, state: "OPEN", events: [] },
    }),
  );
  const result = spawnSync(
    "bash",
    [join(root, "scripts/release-cut.sh"), bump],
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

describe("one command cuts a stable release and merges it as the person", () => {
  test("it runs Create release PR, starts the PR's checks as you, turns on auto-merge, and waits for the merge", () => {
    const result = cut("patch", { checksPending: 3, autoMerges: true });
    expect(result.status).toBe(0);
    const { calls } = result;
    expect(calls).toContain(
      `workflow run release.yml -R ${REPO} --ref main -f bump=patch -f kind=stable`,
    );
    // The release PR, not another open one; closed and reopened, then auto-merge, in that order.
    const close = calls.indexOf(`pr close 3600 -R ${REPO}`);
    const reopen = calls.indexOf(`pr reopen 3600 -R ${REPO}`);
    const auto = calls.indexOf(`pr merge 3600 -R ${REPO} --auto --squash`);
    expect(index(calls, "workflow run")).toBeLessThan(close);
    expect(close).toBeGreaterThan(0);
    expect(reopen).toBeGreaterThan(close);
    expect(auto).toBeGreaterThan(reopen);
    // Auto-merge merged it: no merge by hand.
    expect(calls.filter((call) => call.includes("--admin"))).toEqual([]);
    expect(result.out).toContain(
      `Merged: https://github.com/${REPO}/pull/3600`,
    );
  });

  test("when auto-merge does not merge it with every required check passed, it merges it as you", () => {
    const result = cut("minor", { checksPending: 1, autoMerges: false });
    expect(result.status).toBe(0);
    const admin = result.calls.filter((call) => call.includes("--admin"));
    expect(admin).toEqual([`pr merge 3600 -R ${REPO} --squash --admin`]);
    // Only after its checks passed, several looks in a row.
    const firstPass =
      result.calls.findIndex((call) => call.startsWith("pr checks")) + 1;
    expect(result.calls.indexOf(admin[0] as string)).toBeGreaterThan(firstPass);
  });

  test("a Create release PR run that fails stops it, before anything is merged", () => {
    const result = cut("patch", {
      checksPending: 0,
      autoMerges: true,
      runConclusion: "failure",
    });
    expect(result.status).toBe(1);
    expect(result.out).toContain("Create release PR ended failure");
    expect(result.calls.filter((call) => call.startsWith("pr "))).toEqual([]);
  });

  test("anything but patch, minor or major is refused before GitHub is asked anything", () => {
    const result = cut("v1.2.18", { checksPending: 0, autoMerges: true });
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });
});
