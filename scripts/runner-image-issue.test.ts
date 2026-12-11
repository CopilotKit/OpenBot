import {
  afterEach,
  beforeEach,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (127 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

// The runner image smoke run's report, run as the workflow runs it, against a stand-in for gh that
// answers `issue list` the way gh does and records every call. One open `runner-image` issue at
// most: a failure opens it or comments on it, and a green run closes it.

const SCRIPT = join(import.meta.dir, "runner-image-issue.ts");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "runner-image-issue-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "records"));
  // gh: records its arguments one per line, a blank line after each call, and for `issue list`
  // prints what FAKE_GH_OPEN holds, as `--json number` prints it.
  const gh = join(dir, "bin", "gh");
  writeFileSync(
    gh,
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" >> "$FAKE_GH_LOG"',
      'echo >> "$FAKE_GH_LOG"',
      'if [ "$1 $2" = "issue list" ]; then echo "$FAKE_GH_OPEN"; fi',
    ].join("\n"),
  );
  chmodSync(gh, 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const leg = (runner: string, missing: string[] = [], failed: string[] = []) =>
  writeFileSync(
    join(dir, "records", `${runner}.json`),
    JSON.stringify({
      runner,
      image: "win25-vs2026",
      version: "20261207.335.1",
      missing,
      failed,
    }),
  );

function run(open: string) {
  const log = join(dir, "gh.log");
  writeFileSync(log, "");
  const result = Bun.spawnSync(["bun", SCRIPT, join(dir, "records")], {
    env: {
      ...process.env,
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      FAKE_GH_LOG: log,
      FAKE_GH_OPEN: open,
      GITHUB_REPOSITORY: "CopilotKit/OpenBot",
      RUN_URL: "https://github.com/CopilotKit/OpenBot/actions/runs/1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const calls = readFileSync(log, "utf8")
    .split("\n\n")
    .filter((call) => call.trim())
    .map((call) => call.trim().split("\n"));
  return {
    code: result.exitCode,
    out: result.stdout.toString().trim(),
    stderr: result.stderr.toString(),
    calls,
  };
}

const bodyOf = (call: string[]) =>
  readFileSync(call[call.indexOf("--body-file") + 1], "utf8");

test("a missing tool with no open issue opens one, naming the runner, image version and tool", () => {
  leg("openbot-windows-16core", ["unzip"], ["Check the runner image's tools"]);
  leg("openbot-ubuntu-16core");
  const { code, out, calls } = run("[]");
  expect(code).toBe(0);
  expect(out).toBe("created");
  expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
    "issue list",
    "label create",
    "issue create",
  ]);
  expect(calls[0]).toContain("runner-image");
  const create = calls[2];
  expect(create[create.indexOf("--label") + 1]).toBe("runner-image");
  expect(create[create.indexOf("--title") + 1]).toBe(
    "Runner image win25-vs2026 20261207.335.1 on openbot-windows-16core lacks unzip",
  );
  const body = bodyOf(create);
  expect(body).toContain("`openbot-windows-16core`");
  expect(body).toContain("20261207.335.1");
  expect(body).toContain("`unzip`");
  expect(body).toContain(
    "https://github.com/CopilotKit/OpenBot/actions/runs/1",
  );
  expect(body).not.toContain("openbot-ubuntu-16core");
  // Nobody is assigned or mentioned: the issue is for the agents.
  expect(create).not.toContain("--assignee");
  expect(body).not.toContain("@");
});

test("a failure with an issue open comments on it, never a second issue", () => {
  leg("openbot-windows-16core-priority", [], ["Fetch Tauri's bundling tools"]);
  const { out, calls } = run('[{"number":42}]');
  expect(out).toBe("commented");
  expect(calls.map((c) => c.slice(0, 3).join(" "))).toEqual([
    "issue list -R",
    "issue comment 42",
  ]);
  expect(bodyOf(calls[1])).toContain("Fetch Tauri's bundling tools");
});

test("a green run closes the open issue, and does nothing when none is open", () => {
  leg("openbot-windows-16core");
  leg("macos-latest");
  const closed = run('[{"number":42}]');
  expect(closed.out).toBe("closed");
  expect(closed.calls[1].slice(0, 3)).toEqual(["issue", "close", "42"]);
  const quiet = run("[]");
  expect(quiet.out).toBe("nothing");
  expect(quiet.calls.map((c) => c.slice(0, 2).join(" "))).toEqual([
    "issue list",
  ]);
});

test("a run where no leg wrote a record fails rather than closing the issue", () => {
  const { code, calls } = run('[{"number":42}]');
  expect(code).not.toBe(0);
  expect(calls).toEqual([]);
});
