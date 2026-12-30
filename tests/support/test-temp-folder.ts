/**
 * EVERY `bun test` RUN DELETES ITS OWN TEMPORARY FILES.
 *
 * About two hundred test files here make a folder under the system's temporary folder, and many never
 * delete it, or don't when a test fails or the run is stopped. On 29 Dec 2026 one machine held 90,612 of
 * them. So the clean-up is here, once, and not in each file: before any test file is imported, the
 * temporary folder of this process and everything it starts becomes a new folder of its own, and that
 * one folder is deleted at the end. Go (`t.TempDir`) and Bazel (`TEST_TMPDIR`) hand tests a private
 * folder the same way, and pytest keeps a run's folders under one and removes old runs' (Go:
 * pkg.go.dev/testing#T.TempDir; pytest: docs.pytest.org/en/latest/how-to/tmp_path.html).
 *
 * WHEN IT GOES. A preload's `afterAll` runs once every file has, in a plain `bun test`, and after each
 * file under `--isolate` and `--parallel`, where the preload runs again for each file and nothing says
 * which file is the last (bun.com/docs/test/parallel). So each time this is loaded it makes a folder,
 * and the `afterAll` of that same load deletes it: no file ever loses a folder another is using. A test
 * that calls `process.exit` skips `afterAll`, and the `exit` event covers it. Nothing runs in a process
 * that is killed, or that stops at `--bail`, so each start also deletes the folders left by processes
 * that are gone.
 *
 * WHOSE IT IS is in its name, `ob_<process id>.<when, in seconds, base 36>`, so it is never without an
 * owner, not even while it is being made. One whose process is running is left alone, unless that
 * process started after the folder was made: then it only got a dead run's number. The name is short
 * because a socket's path has room for about 104 characters on a Mac, whose own temporary folder
 * takes 49 of them.
 *
 * WHAT A TEST STARTS uses the folder too. `Bun.spawn` and `Bun.spawnSync` given no `env` hand the child the
 * environment Bun started with, not `process.env` as it is now (Bun's reference for both), so here they
 * are given that same environment with the folder in it, and nothing else changed. Node's
 * `child_process` and `Bun.$` read `process.env`, and a call that passes an `env` keeps its own.
 *
 * A `bun test` that a test starts is part of the run and uses the run's folder, which outlives it.
 *
 * Deleting never decides a run's result: what can't be deleted now (a process a test left behind is still
 * writing there, or Windows holds a file open) is left for the next run.
 */
import { afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const NAME = /^ob_(\d+)\.([0-9a-z]+)$/;

/** Bun's 5 seconds would fail the run when a large folder takes longer than that to delete. */
const DELETE_WITHIN_MS = 600_000;

/** A number is not used again this soon, so a younger folder's owner is not looked up. */
const NUMBER_REUSED_AFTER_MS = 60 * 60 * 1000;

function remove(folder: string) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Left for the next run, as said above.
  }
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Somebody else's process: running, and not ours to judge.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a running process started; undefined where that can't be read (Windows has no `ps`). */
function startedAt(pid: number): number | undefined {
  if (pid === process.pid) return performance.timeOrigin;
  try {
    const said = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const at = Date.parse(`${said.trim()} UTC`);
    return Number.isNaN(at) ? undefined : at;
  } catch {
    return undefined;
  }
}

function left(pid: number, madeAt: number) {
  if (!running(pid)) return true;
  if (pid !== process.pid && Date.now() - madeAt < NUMBER_REUSED_AFTER_MS)
    return false;
  const started = startedAt(pid);
  return started !== undefined && started > madeAt;
}

const base = tmpdir();
if (!NAME.test(basename(base))) {
  for (const name of readdirSync(base)) {
    const [, pid, made] = NAME.exec(name) ?? [];
    if (pid && made && left(Number(pid), Number.parseInt(made, 36) * 1000))
      remove(join(base, name));
  }

  // Rounded up, so a folder is never dated before its own process started.
  let seconds = Math.ceil(Date.now() / 1000);
  let folder: string | undefined;
  while (!folder) {
    const named = join(base, `ob_${process.pid}.${seconds.toString(36)}`);
    try {
      mkdirSync(named, { mode: 0o700 });
      folder = named;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      seconds += 1;
    }
  }

  const made = folder;
  const here =
    process.platform === "win32"
      ? { TMPDIR: made, TEMP: made, TMP: made }
      : { TMPDIR: made };
  const env = { ...process.env, ...here };
  Object.assign(process.env, here);

  type Spawn = (...args: unknown[]) => unknown;
  type Given = { env?: unknown } | undefined;
  const inTheFolder = (given: Given) =>
    given?.env === undefined ? { ...given, env } : given;
  const spawner = (original: Spawn): Spawn =>
    function (this: unknown, first, options, ...rest) {
      // Bun.spawn(cmd, options) or Bun.spawn({ cmd, ...options }).
      return Array.isArray(first)
        ? original.call(this, first, inTheFolder(options as Given), ...rest)
        : original.call(this, inTheFolder(first as Given), options, ...rest);
    };
  Object.assign(Bun, {
    spawn: spawner(Bun.spawn as unknown as Spawn),
    spawnSync: spawner(Bun.spawnSync as unknown as Spawn),
  });

  afterAll(() => remove(made), DELETE_WITHIN_MS);
  process.on("exit", () => remove(made));
}
