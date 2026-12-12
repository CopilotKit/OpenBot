/**
 * NO CI SCRIPT STOPS WHAT IT STARTED BY A PROCESS GROUP IT MADE WITH JOB CONTROL.
 *
 * `set -m` gives a background command a process group of its own only in a shell that has a
 * terminal. A CI step has none, nor does any script it runs, so bash leaves the command in the
 * script's own group, and `kill -- -<pid>` (or `kill -TERM -$pid`, `pkill -g`) signals a group that
 * does not exist: nothing is stopped, and no error says so. FOUND ON CI (12 Dec 2026): a CI script
 * stopped a download it had started that way, nothing stopped, and its `wait` on the download never
 * returned, so the step hung until its limit.
 *
 * What a script does instead: stop the process by its tree, found by parent (`pgrep -P`, or `ps -A
 * -o pid=,ppid=`): TERM, then KILL after a grace, and a bounded wait that reports what is left. A
 * TypeScript child started with `detached: true` (setsid: a session and group of its own, with or
 * without a terminal) is a real group, and `process.kill(-pid)` on it is not what this is about.
 *
 * Held to, in every workflow and composite action (.github/), every CI script (scripts/), and
 * Desktop's build scripts (desktop/scripts/), shell written inside a TypeScript test included. A
 * comment that names the pattern is not a use of it.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import {
  jobControlKills,
  scan,
  scannedFiles,
} from "../scripts/job-control-kills";

// It starts git to list the files it reads (scripts/test-timeouts.ts): the 15-second floor rather than bun's 5-second default.
setDefaultTimeout(15_000);
const ROOT = join(import.meta.dir, "..");

describe("no CI script stops what it started by a process group made with job control", () => {
  test("none in .github/, scripts/ or Desktop's build scripts", () => {
    // The walk reached the trees at all: a scan of nothing finds nothing.
    expect(scannedFiles(ROOT).length).toBeGreaterThan(200);
    expect(
      scan(ROOT).map(
        (use) => `${use.file}:${use.line} ${use.what}: ${use.text}`,
      ),
    ).toEqual([]);
  });

  test("each shape is seen: in a script, a workflow's run block and shell a test writes", () => {
    // A download stopped the way that hung, before 12 Dec 2026.
    const script = [
      "set -m",
      'bash scripts/fetch.sh "$url" "$out" &',
      "pull=$!",
      "set +m",
      'kill -TERM -- "-$pull" 2>/dev/null || true',
      'kill -KILL -- "-$pull" 2>/dev/null || true',
    ].join("\n");
    expect(
      jobControlKills("a.sh", script).map((use) => [use.line, use.text]),
    ).toEqual([
      [1, "set -m"],
      [5, 'kill -TERM -- "-$pull" 2>/dev/null || true'],
      [6, 'kill -KILL -- "-$pull" 2>/dev/null || true'],
    ]);
    // A stop that put the group's id in a name first.
    expect(
      jobControlKills(
        "b.sh",
        'if [ "$pgid" = "$pid" ]; then target="-$pid"; fi\nkill -TERM -- "$target" 2>/dev/null',
      ).map((use) => use.line),
    ).toEqual([2]);
    const workflow = [
      "      - name: Stop it",
      "        run: |",
      "          set -o monitor",
      "          kill -TERM -$server",
      "          pkill -TERM -g 4242",
      "          kill -9 -12345",
    ].join("\n");
    expect(jobControlKills("w.yml", workflow).map((use) => use.line)).toEqual([
      3, 4, 5, 6,
    ]);
    // Shell a TypeScript test writes for a stand-in to run.
    expect(
      jobControlKills(
        "x.test.ts",
        '      "set -m",\n      `set -m; (exec sleep 300) &`,',
      ).length,
    ).toBe(2);
  });

  test("a stop by the process tree, a plain kill, a comment and a TypeScript child's own group are nothing", () => {
    const fine = [
      "set -euo pipefail",
      "set -x",
      'for child in $(pgrep -P "$pid"); do stop "$child"; done',
      "kill -TERM $pids 2>/dev/null || true",
      'kill -0 "$pid" 2>/dev/null',
      "kill -9 1234",
      'kill "$(cat server.pid)"',
      "pkill -P $$",
      "timeout --kill-after=30s 5m bun scripts/flaky-tests.ts run -- bun test --retry=1 a.test.ts",
      "# set -m would give it a group of its own only with a terminal; kill -- -$pid then",
      "// set -m, and kill -- -pid, stop nothing in CI",
      " * `set -m` and `kill -- -<pid>` are what this replaced",
      "process.kill(-child.pid, signal); // started with detached: true",
      "const offset = subset -m;",
    ].join("\n");
    expect(jobControlKills("fine.sh", fine)).toEqual([]);
  });
});
