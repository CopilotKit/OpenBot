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
 * WHOSE IT IS is in its name, `ob_<process id>.<when that process started>.<n>`, so it is never without
 * an owner, not even while it is being made. One whose process is running is left alone, unless the
 * process with that number now started at another time: then it only got a dead run's number. Both
 * starts are the system's own record of the process, compared only for being the same, and no clock is
 * read: a folder dated by `Date.now()` was once compared with `ps`, and the Date bomb, which moves the
 * one and not the other, kept a dead run's folder. psutil tells a process from a later one with its
 * number the same way (psutil.readthedocs.io, Process.is_running). In doubt, the folder stays. The name
 * is short because a socket's path has room for about 104 characters on a Mac, whose own temporary
 * folder takes 49 of them.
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
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** The last part is missing from a folder made before the name said when its process started. */
const NAME = /^ob_(\d+)\.([0-9a-z]+)(\.\d+)?$/;

/** In a name, for a start that couldn't be read. */
const UNKNOWN = "0";

/** Bun's 5 seconds would fail the run when a large folder takes longer than that to delete. */
const DELETE_WITHIN_MS = 600_000;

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

/**
 * When each of these processes started, as the system recorded it: on Linux in clock ticks since the
 * computer started, which setting the clock doesn't change, and on a Mac the time `ps` gives, written
 * down once when the process starts. One that can't be read is left out (Windows has neither).
 */
function starts(pids: number[]) {
  const found = new Map<number, string>();
  if (process.platform === "linux") {
    for (const pid of pids) {
      try {
        // Field 22, counted after the ")" that ends field 2, the name.
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const ticks = Number(
          stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19],
        );
        if (ticks > 0) found.set(pid, ticks.toString(36));
      } catch {
        // Ended since, or not ours to read.
      }
    }
  } else if (process.platform !== "win32") {
    const { stdout } = spawnSync(
      "ps",
      ["-o", "pid=,lstart=", "-p", pids.join(",")],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8" },
    );
    for (const line of (stdout ?? "").split("\n")) {
      const [, pid, when] = /^\s*(\d+)\s+(.+?)\s*$/.exec(line) ?? [];
      const at = Date.parse(`${when} UTC`) / 1000;
      if (pid && at > 0) found.set(Number(pid), at.toString(36));
    }
  }
  return found;
}

const base = tmpdir();
if (!NAME.test(basename(base))) {
  const folders = readdirSync(base).flatMap((name) => {
    const [, pid, start, n] = NAME.exec(name) ?? [];
    if (!pid) return [];
    const told = n && start !== UNKNOWN ? start : undefined;
    return [{ name, pid: Number(pid), start: told }];
  });
  const alive = new Set(folders.map(({ pid }) => pid).filter(running));
  const started = starts([...alive.add(process.pid)]);
  for (const { name, pid, start } of folders) {
    const now = started.get(pid);
    const another = start && now && start !== now;
    if (!alive.has(pid) || another) remove(join(base, name));
  }

  const own = `ob_${process.pid}.${started.get(process.pid) ?? UNKNOWN}`;
  let folder: string | undefined;
  for (let n = 0; !folder; n += 1) {
    const named = join(base, `${own}.${n}`);
    try {
      mkdirSync(named, { mode: 0o700 });
      folder = named;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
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
