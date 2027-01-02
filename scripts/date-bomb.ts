#!/usr/bin/env bun
import { requireBrowserGuest } from "./local-browser/policy";
import { spawn } from "node:child_process";
/**
 * Date bombs: tests that pass on the day they are written and fail days later, because they judge a
 * fixed or recorded date against the real clock. The nightly Date bomb workflow runs the suites with
 * the clock moved forward (+7 and +30 days, and to a month's start) and keeps one `date-bomb` issue
 * naming each test that fails, and at which offset, before the date arrives.
 *
 * THE CLOCK. libfaketime (https://github.com/wolfcw/libfaketime), loaded with LD_PRELOAD, moves the
 * wall clock every dynamically linked process reads through the C library: the test runner, every
 * process it spawns (LD_PRELOAD is inherited), and a container started with the library mounted and
 * the same variables passed in (a browser, a database). Built from a pinned commit of its newest
 * release, with two changes (patchLibfaketime): a signal handler that runs while its thread waits
 * reads the moved clock, as PostgreSQL's timeouts need; and a thread that reads the time file while
 * another does never finds its name gone and takes the real clock. Bun's own `setSystemTime` moves only the
 * runner's clock, and a test that calls it with no date puts the real one back; Linux time
 * namespaces move CLOCK_MONOTONIC and CLOCK_BOOTTIME, never the wall clock (time_namespaces(7)).
 * The monotonic clock is left alone
 * (FAKETIME_DONT_FAKE_MONOTONIC): timers and durations stay real, only the date moves.
 *
 * What it does NOT move: programs that read the clock without the C library (Go binaries, such as
 * the docker CLI or an S3 store written in Go; anything statically linked), a container started
 * without the library, and timestamps the kernel writes (a file's mtime).
 *
 * TOOLCHAINS STAY ON THE REAL CLOCK. A compiler builds the code; only the code that runs is judged
 * against the moved date. And a preloaded library is not safe in every toolchain: rustc allocates
 * with jemalloc, which takes its init lock, and the preload's own start-up asks the loader for
 * symbols, whose error path allocates again and waits on that same lock forever (seen on the first
 * night: every leg that ran `cargo test` hung). libfaketime's README says as much of jemalloc users,
 * and its FAKETIME_SKIP_CMDS keeps the library loaded (only its faking is off), so it does not help:
 * rustc hangs with it set. So each command in REAL_CLOCK_COMMANDS is reached through a small shim at
 * the front of the leg's PATH that drops LD_PRELOAD and runs the real one. What a toolchain then runs
 * as a test gets the moved clock back: cargo through its documented runner
 * (CARGO_TARGET_<triple>_RUNNER), a Rust test binary being dynamically linked like any other.
 *
 * A LEG HAS ITS OWN TIME LIMIT (--limit, in minutes, under the job's): past it, the whole process
 * group is stopped, and the leg's result says it hung and what was still running, so the issue names
 * a tooling hang as one and not as a date bomb, and the job's other steps (the upload) still run.
 *
 *   bun scripts/date-bomb.ts build [--image <image>]
 *     builds the library (once; kept in DATE_BOMB_CACHE or the temp folder) and prints its path;
 *     with --image, inside that image, for a container of it (a database) to load.
 *
 *   bun scripts/date-bomb.ts run --days <n> [--at <HH:MM:SS>] [--label <leg>] [--out <result.json>]
 *       [--root <dir>] [--limit <minutes>] [--probe] [--expect-exit <code>] -- <command...>
 *     runs a command with the clock moved <n> days forward (0 runs it through the same path,
 *     unmoved). For a `bun test` command it writes what failed to <result.json>. With
 *     --expect-exit the run is a proof that is meant to fail: it passes only when the command exits
 *     <code> on its own (not stopped at its limit), and its expected failure raises no error
 *     annotation, neither this script's nor its test runner's. With --probe the
 *     command is `bun scripts/date-bomb.ts probe` (directly, or inside `docker run`), and the run
 *     fails unless every clock the probe read was moved by <n> days. With --at, every test file starts
 *     at that time of day (UTC) on the moved day (scripts/date-bomb-time-of-day.ts): a run moved by
 *     whole days keeps the time of day it ran at, so a test that only fails near midnight needs this.
 *     With --days month-start, the command starts at 00:00:01 UTC on the first of a month, the next
 *     one at least a week away, and its clock runs on from there: all of it runs in the month's first
 *     minutes, where "an hour ago" is last month (and, in December, last year). Neither other kind
 *     of leg is there: whole days keep the night's hour, and a time of day puts each file on a day of
 *     its own (a billing usage test, red for the first hour of 1 January 2027). Steps of a job that
 *     name the same DATE_BOMB_TIME_FILE share one clock: the first to run starts it, and a database
 *     started in one step agrees with the tests another step runs.
 *
 *   bun scripts/date-bomb.ts probe [--browser] [--clock -- <command...>]
 *     prints the clocks it can see: its own, a spawned process's, that one's child's, a page's in
 *     Chromium, and the milliseconds another command prints (a database's clock).
 *
 *   bun scripts/date-bomb.ts file --results <dir> --expect <n> [--dry-run]
 *     reads the legs' results and opens or updates the one `date-bomb` issue (GITHUB_REPOSITORY,
 *     GH_TOKEN with issues: write, the run from GITHUB_RUN_ID). Through the flaky-test watch's
 *     counted client: never more than its budget, never below what it leaves the other workflows,
 *     and never fails its step.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  formatOffset,
  type FileStart,
  legRealNow,
  readOffset,
  readStarts,
  sharedMonotonic,
  startOffset,
  startsFile,
  writeOffset,
} from "./date-bomb-time-of-day";
import { exitWritten } from "./exit-written";
import { fetchWithRetry } from "./fetch-retry";
import { identity, parseBunOutput, readableBunEnv } from "./flaky-tests";
import { GitHub } from "./flaky-tests-watch";

/** libfaketime v0.9.14, released 17 November 2026: its source at the tag's commit, by its hash. */
export const LIBFAKETIME = {
  tag: "v0.9.14",
  commit: "c88b79b4e9cc1c94294037b4677b69185861c2a1",
  source:
    "https://codeload.github.com/wolfcw/libfaketime/tar.gz/c88b79b4e9cc1c94294037b4677b69185861c2a1",
  sha256: "3c5db61c08753e98bff2c4c7e924f4d0af017e837143ba4de776d2877ea15bd3",
  /** Names the change patchLibfaketime makes, so a library built without it is never reused. */
  patch: "waits-keep-faking-1+file-names-per-call-1",
};

/**
 * The calls libfaketime wraps that wait (sleeps, polls, selects, semaphore waits), each made with
 * faking turned off for the calling thread while it waits (its DONT_FAKE_TIME).
 */
const WAITS = [
  "nanosleep",
  "clock_nanosleep",
  "usleep",
  "sleep",
  "ppoll",
  "epoll_wait",
  "epoll_pwait",
  "poll",
  "select",
  "pselect",
  "sem_timedwait",
  "sem_clockwait",
];
/** How many such waits the pinned source makes: a source that differs is refused, not half-patched. */
const WAIT_CALLS = 29;

/**
 * libfaketime turns faking off for a thread while it waits in a call it wraps (poll, epoll_wait,
 * select, nanosleep and the like: DONT_FAKE_TIME, a per-thread flag), so the wait's own clock reads
 * are not faked twice. A signal handler that runs during the wait runs on that thread, sees the flag
 * and reads the REAL clock. PostgreSQL's timeouts are such a handler (SIGALRM, src/backend/utils/
 * misc/timeout.c): a server process waiting for its client, or in pg_sleep's latch wait, compares
 * the real time with a deadline it set on the moved clock, finds it days away, and never fires. So
 * statement_timeout and idle_in_transaction_session_timeout never fired under a moved clock, on
 * every leg (12 Dec 2026). Nothing published covers it (libfaketime's README and issues, 12 Dec
 * 2026).
 *
 * The flag only matters when the clock runs at a rate (a wait inside a wait would be scaled twice);
 * the Date bomb only offsets it. So each wait keeps the flag only under a rate, and otherwise waits
 * with faking on, and a handler that interrupts it reads the moved clock like the rest of the
 * process. The calls that read the clock themselves keep the flag: they need the real time.
 */
export function patchLibfaketime(source: string): string {
  const marker = "#define DONT_FAKE_TIME(call)";
  if (!source.includes(marker)) {
    throw new Error("libfaketime's source has no DONT_FAKE_TIME to patch");
  }
  const calls = new RegExp(
    `DONT_FAKE_TIME\\((\\w+ = \\(\\*(?:real_)?(?:${WAITS.join("|")})\\)\\()`,
    "g",
  );
  const found = source.match(calls)?.length ?? 0;
  if (found !== WAIT_CALLS) {
    throw new Error(
      `libfaketime's source makes ${found} waits under DONT_FAKE_TIME, not the ${WAIT_CALLS} this patch was written for`,
    );
  }
  const waitMacro = [
    "/* A wait (scripts/date-bomb.ts, patchLibfaketime): faking stays on unless the clock runs at a",
    " * rate, so a signal handler that runs during the wait reads the faked clock. */",
    "#define DONT_FAKE_TIME_WAIT(call) \\",
    "  do {                            \\",
    "    if (user_rate_set)            \\",
    "      DONT_FAKE_TIME(call);       \\",
    "    else                          \\",
    "    {                             \\",
    "      call;                       \\",
    "    }                             \\",
    "  } while (0)",
    "",
  ].join("\n");
  if (source.split(SHARED_FILE_NAMES).length !== 2) {
    throw new Error(
      "libfaketime's source does not hold the time file's name in the one shared buffer this patch was written for",
    );
  }
  return source
    .replace(calls, "DONT_FAKE_TIME_WAIT($1")
    .replace(marker, `${waitMacro}${marker}`)
    .replace(SHARED_FILE_NAMES, FILE_NAMES_PER_CALL);
}

/**
 * libfaketime reads the time file (FAKETIME_TIMESTAMP_FILE) into its configuration, on every clock
 * call where FAKETIME_NO_CACHE is set, as on a time-of-day leg: read_config_file. It held the file's
 * name in a buffer shared by every thread (`static`), and emptied it before filling it again on each
 * read. A thread reading at that moment found no name, read no file, fell back to an offset of
 * nothing, and returned the REAL time; every thread did, until the next read put the offset back. So
 * a process with threads (Bun's event loop, its HTTP client and its garbage collector all read the
 * clock) read the real clock for an instant now and then: a token minted on one clock and checked
 * on the other (401), a sign-in state that expired the moment it was made, a signed request a store
 * refused as skewed (12 Dec 2026). Upstream's source still holds it so (libfaketime master, 12 Dec
 * 2026). Each call keeps its names on its own stack instead.
 */
const SHARED_FILE_NAMES =
  "  static char custom_filename[BUFSIZ];\n  static char filename[BUFSIZ];\n  const char *custom_env;";
const FILE_NAMES_PER_CALL = [
  "  /* Per call, not static: shared, another thread emptied them mid-read (scripts/date-bomb.ts). */",
  "  char custom_filename[BUFSIZ];",
  "  char filename[BUFSIZ];",
  "  const char *custom_env;",
].join("\n");

export const LABEL = "date-bomb";
export const TITLE = "Date bomb: tests that fail with the clock moved forward";
export const STATE_MARK = "date-bomb-state";
/** Green nights in a row that close the issue, as the flaky-test watch closes one after a streak. */
export const GREEN_TO_CLOSE = 7;
/**
 * On a time-of-day leg, the most days past the run's real date a test file may have started on for
 * its failure to turn the leg red: the longest whole-day leg's offset. Each file there starts a day
 * or so after the last, since the clock never goes back (scripts/date-bomb-time-of-day.ts), so a
 * long suite's last files run years ahead. A failure further out than this is a date that arrives
 * only later: named on the issue with its date, never red (failsOnlyLater).
 */
export const LATER_DAYS = 30;
const DAY = 86_400_000;
/** How far a clock may sit from where it should, for the time a probe and its children take. */
const TOLERANCE = 15 * 60_000;

// ---------------------------------------------------------------------------------------------
// The clock.

function sh(command: string[], cwd?: string): void {
  const result = Bun.spawnSync(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} exited with ${result.exitCode}: ${result.stderr.toString().slice(-2000)}`,
    );
  }
}

/**
 * Where the built library lives: DATE_BOMB_LIB when set, else the cache. One built in a container
 * image has a file of its own, named for the image.
 */
export function libraryPath(
  env: Record<string, string | undefined> = process.env,
  image?: string,
): string {
  if (env.DATE_BOMB_LIB && !image) return env.DATE_BOMB_LIB;
  const cache =
    env.DATE_BOMB_CACHE ||
    join(
      tmpdir(),
      `libfaketime-${LIBFAKETIME.commit.slice(0, 12)}-${LIBFAKETIME.patch}`,
    );
  return join(
    cache,
    image
      ? `libfaketime-${image.replace(/[^\w.-]+/g, "_")}.so.1`
      : "libfaketime.so.1",
  );
}

/**
 * Builds libfaketime from its pinned commit, once. Linux only: on macOS the library is loaded with
 * DYLD_INSERT_LIBRARIES, which the system strips from signed runtimes such as Bun's.
 *
 * With `image`, it is built inside that image (one with apt, such as a database's), for a container
 * of that image to load: a library built against a newer C library than the image's does not load
 * there at all (Ubuntu 24.04's glibc 2.39 asks for symbols Debian 12's 2.36 lacks), and the
 * container exits. DATE_BOMB_DOCKER names the container command (docker by default).
 */
export async function buildLibrary(
  env: Record<string, string | undefined> = process.env,
  image?: string,
): Promise<string> {
  const path = libraryPath(env, image);
  if (existsSync(path)) return path;
  if (process.platform !== "linux" && !image) {
    throw new Error(
      `libfaketime moves the clock on Linux only (this is ${process.platform})`,
    );
  }
  const folder = join(path, "..");
  mkdirSync(folder, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "libfaketime-build-"));
  try {
    const response = await fetchWithRetry(
      LIBFAKETIME.source,
      {},
      { timeoutMs: 60_000 },
    );
    if (!response.ok) {
      throw new Error(`${LIBFAKETIME.source}: HTTP ${response.status}`);
    }
    const archive = new Uint8Array(await response.arrayBuffer());
    const sha256 = new Bun.CryptoHasher("sha256").update(archive).digest("hex");
    if (sha256 !== LIBFAKETIME.sha256) {
      throw new Error(
        `libfaketime's source is not the pinned one (sha256 ${sha256}, not ${LIBFAKETIME.sha256})`,
      );
    }
    writeFileSync(join(work, "source.tar.gz"), archive);
    sh(["tar", "-xzf", "source.tar.gz", "--strip-components=1"], work);
    const source = join(work, "src", "libfaketime.c");
    writeFileSync(source, patchLibfaketime(readFileSync(source, "utf8")));
    if (image) {
      sh([
        env.DATE_BOMB_DOCKER || "docker",
        "run",
        "--rm",
        "--volume",
        `${work}:/libfaketime`,
        "--env",
        "DEBIAN_FRONTEND=noninteractive",
        "--entrypoint",
        "sh",
        image,
        "-c",
        "apt-get update -qq && apt-get install -y -qq --no-install-recommends make gcc libc6-dev >/dev/null && make -C /libfaketime/src libfaketime.so.1",
      ]);
    } else {
      sh(["make", "-C", join(work, "src"), "libfaketime.so.1"]);
    }
    // Moved into place whole, so two builds at once never leave half a library.
    const built = join(folder, `.libfaketime.so.1.${process.pid}`);
    renameSync(join(work, "src", "libfaketime.so.1"), built);
    renameSync(built, path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return path;
}

/** The `--days` of the leg that runs in the first minutes of a month. */
export const MONTH_START = "month-start";

/** 00:00:01 UTC on the first of a month: the next one at least a week after `realNow`. */
export function monthStart(realNow: number): number {
  const from = new Date(realNow + 7 * DAY);
  return Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1, 0, 0, 1);
}

/** A leg pinned to a time of day before each test file (`run --at`). */
export type TimeOfDay = { at: string; file: string; preload: string };

/** The variables that move the clock of a process and of everything it starts. */
export function clockEnv(
  library: string,
  days: number,
  realNow: number,
  env: Record<string, string | undefined> = process.env,
  timeOfDay?: TimeOfDay,
  offsetMs = days * DAY,
): Record<string, string> {
  const others = (env.LD_PRELOAD ?? "")
    .split(/[\s:]+/)
    .filter((entry) => entry && entry !== library);
  const options = (env.BUN_OPTIONS ?? "")
    .split(/\s+/)
    .filter((option) => option && !option.endsWith("date-bomb-time-of-day.ts"));
  return {
    LD_PRELOAD: [library, ...others].join(" "),
    // The offset: a fixed number of days, or, at a time of day, the file each test file rewrites (which
    // libfaketime reads only when FAKETIME is not set).
    ...(timeOfDay
      ? {
          FAKETIME: "",
          FAKETIME_TIMESTAMP_FILE: timeOfDay.file,
          FAKETIME_NO_CACHE: "1",
          BUN_OPTIONS: [...options, `--preload=${timeOfDay.preload}`].join(" "),
          DATE_BOMB_AT: timeOfDay.at,
        }
      : {
          FAKETIME:
            offsetMs === days * DAY
              ? `+${days}d`
              : formatOffset(offsetMs).trim(),
          FAKETIME_TIMESTAMP_FILE: "",
          BUN_OPTIONS: options.join(" "),
          DATE_BOMB_AT: "",
        }),
    // Timers and durations stay real: only the date moves.
    FAKETIME_DONT_FAKE_MONOTONIC: "1",
    // A child starts from the same offset, not from a start date of its own.
    FAKETIME_DONT_RESET: "1",
    // An offset needs no clock shared between processes (that is for the faketime command's
    // speed-ups); without this the library takes a semaphore that a server such as PostgreSQL
    // cannot find, and crashes on its first connection.
    FAKETIME_DISABLE_SHM: "1",
    // Files keep the times the kernel gave them, as Bun's own stat calls already read them.
    NO_FAKE_STAT: "1",
    // The real time when the leg started, and the shared monotonic clock then (which no leg moves),
    // so any process inside the leg can still tell the real time.
    DATE_BOMB_REAL_NOW: String(realNow),
    DATE_BOMB_MONOTONIC: String(sharedMonotonic() ?? ""),
    DATE_BOMB_DAYS: String(days),
  };
}

/**
 * The real time, from inside a leg too, where this process's own clock is moved: from the leg's
 * start and the monotonic clock. A run started from here (this script's own test, run in a leg) sets
 * its own offset rather than adding to the leg's.
 */
export function realClock(
  env: Record<string, string | undefined> = process.env,
): number {
  return (env.LD_PRELOAD && legRealNow(env)) || Date.now();
}

// ---------------------------------------------------------------------------------------------
// Toolchains, on the real clock.

/**
 * Commands that build code rather than run it, each kept on the real clock (see the top of the
 * file): Rust's (rustc hangs under the preload), Go's (its binaries read the clock without the C
 * library anyway), and the C and C++ compilers and linker native modules are built with. A caller
 * adds more with DATE_BOMB_REAL_CLOCK_COMMANDS, comma-separated.
 */
export const REAL_CLOCK_COMMANDS = [
  "cargo",
  "rustc",
  "rustdoc",
  "rustup",
  "go",
  "cc",
  "c++",
  "gcc",
  "g++",
  "clang",
  "clang++",
  "ld",
  "node-gyp",
];

/** The script that puts the moved clock back, for what a toolchain runs as a test. */
export const MOVED_CLOCK_RUNNER = "date-bomb-moved-clock";

/** One command's shim: drop the preload, run the real command found after this folder on PATH. */
export function shimScript(folder: string, command: string): string {
  const lines = [
    "#!/bin/sh",
    `# ${command} builds code, so it runs on the real clock (scripts/date-bomb.ts).`,
    `shims='${folder}'`,
    "real=",
    "saved_ifs=$IFS",
    "IFS=:",
    "for dir in $PATH; do",
    `  if [ "$dir" != "$shims" ] && [ -x "$dir/${command}" ]; then real="$dir/${command}"; break; fi`,
    "done",
    "IFS=$saved_ifs",
    `[ -n "$real" ] || { echo "${command}: not found" >&2; exit 127; }`,
    'if [ -n "$LD_PRELOAD" ]; then export DATE_BOMB_LD_PRELOAD="$LD_PRELOAD"; fi',
    "unset LD_PRELOAD",
  ];
  if (command === "cargo") {
    // What cargo runs (test, run, bench) goes through the documented runner, which puts the
    // preload back; one a caller set is kept.
    lines.push(
      'if [ -n "$DATE_BOMB_LD_PRELOAD" ]; then',
      '  host=$(rustc -vV 2>/dev/null | sed -n "s/^host: //p")',
      '  if [ -n "$host" ]; then',
      `    var="CARGO_TARGET_$(printf '%s' "$host" | tr 'a-z.-' 'A-Z__')_RUNNER"`,
      '    if [ -z "$(printenv "$var")" ]; then export "$var=$shims/' +
        MOVED_CLOCK_RUNNER +
        '"; fi',
      "  fi",
      "fi",
    );
  }
  lines.push('exec "$real" "$@"', "");
  return lines.join("\n");
}

/** Writes the shims for `commands` into `folder`, with the runner that puts the clock back. */
export function writeShims(folder: string, commands: string[]): void {
  mkdirSync(folder, { recursive: true });
  for (const command of new Set(commands)) {
    writeFileSync(join(folder, command), shimScript(folder, command), {
      mode: 0o755,
    });
  }
  writeFileSync(
    join(folder, MOVED_CLOCK_RUNNER),
    [
      "#!/bin/sh",
      "# Runs what a toolchain built, as a test, on the moved clock again (scripts/date-bomb.ts).",
      'if [ -n "$DATE_BOMB_LD_PRELOAD" ]; then export LD_PRELOAD="$DATE_BOMB_LD_PRELOAD"; fi',
      'exec "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

/** The commands kept on the real clock: the list, and any a caller added. */
export function realClockCommands(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return [
    ...REAL_CLOCK_COMMANDS,
    ...(env.DATE_BOMB_REAL_CLOCK_COMMANDS ?? "")
      .split(",")
      .map((command) => command.trim())
      .filter((command) => /^[\w.+-]+$/.test(command)),
  ];
}

// ---------------------------------------------------------------------------------------------
// The probe: every clock it can see.

export type Probe = Record<string, number>;
export const PROBE_MARK = "date-bomb-probe";

async function readNumber(command: string[]): Promise<number> {
  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "inherit" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  const found = /-?\d{12,}/.exec(out)?.[0];
  if (!found)
    throw new Error(`${command.join(" ")} printed no time: ${out.trim()}`);
  return Number(found);
}

export async function probe(options: {
  browser: boolean;
  clock?: string[];
}): Promise<Probe> {
  if (options.browser) requireBrowserGuest();
  const bun = process.execPath;
  const clocks: Probe = { runner: Date.now() };
  clocks.child = await readNumber([bun, "-e", "console.log(Date.now())"]);
  clocks.grandchild = await readNumber([
    bun,
    "-e",
    `const r = Bun.spawnSync([${JSON.stringify(bun)}, "-e", "console.log(Date.now())"]); console.log(r.stdout.toString().trim())`,
  ]);
  if (options.browser) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      clocks.browser = await page.evaluate(() => Date.now());
    } finally {
      await browser.close();
    }
  }
  if (options.clock?.length) clocks.clock = await readNumber(options.clock);
  return clocks;
}

/** The clocks a probe read that were not moved by `days`, from the real time the leg started. */
export function unmoved(
  clocks: Probe,
  days: number,
  realNow: number,
  finished: number,
): string[] {
  const from = realNow + days * DAY - TOLERANCE;
  const to = finished + days * DAY + TOLERANCE;
  return Object.entries(clocks)
    .filter(([, at]) => at < from || at > to)
    .map(
      ([name, at]) =>
        `${name} read ${new Date(at).toISOString()}, not ${new Date(realNow + days * DAY).toISOString()}`,
    );
}

// ---------------------------------------------------------------------------------------------
// One leg.

export type Failure = {
  name: string;
  file: string;
  /**
   * On a time-of-day leg, when the test's file last started, on the moved clock: each file starts a
   * day or so after the last (scripts/date-bomb-time-of-day.ts), so the date is the file's own.
   */
  ranAt?: string;
  /** That moment's distance from the real day the leg ran, in whole days. */
  ranDays?: number;
};

/**
 * Each failure on a time-of-day leg, with when its file last started (the leg's starts, as
 * scripts/date-bomb-time-of-day.ts wrote them down): the file named the same, from the end of its
 * path, since bun names it from the root and the start from its full path. A file with no start of
 * its own ran in a run that moved the clock once for all its files (a plain `bun test`, the serial
 * lane): its date is not known to the day, and it is reported with the leg's range (LegResult.ran).
 */
export function withStarts(
  failures: Failure[],
  starts: FileStart[],
  realNow: number,
): Failure[] {
  return failures.map((failure) => {
    const start = failure.file
      ? starts.findLast(
          (one) =>
            one.file === failure.file || one.file.endsWith(`/${failure.file}`),
        )
      : undefined;
    if (!start) return failure;
    return {
      ...failure,
      ranAt: start.at,
      ranDays: Math.floor(
        (Date.parse(start.at) - Math.floor(realNow / DAY) * DAY) / DAY,
      ),
    };
  });
}

/**
 * Whether a failure is one that fails only later: on a time-of-day leg, its file started more than
 * LATER_DAYS past the run's real date. Named on the issue under a heading of its own, with that
 * date, but it turns neither its leg nor the night red. One whose day is not known counts as now.
 */
export function failsOnlyLater(
  result: Pick<LegResult, "at">,
  failure: Pick<Failure, "ranDays">,
): boolean {
  return (
    Boolean(result.at) &&
    failure.ranDays !== undefined &&
    failure.ranDays > LATER_DAYS
  );
}

export type LegResult = {
  label: string;
  days: number;
  exitCode: number;
  /** The tests that failed, on their retry too. */
  failures: Failure[];
  /** Why the leg is not a clean result when no test explains its failure. */
  reason?: string;
  /** The first of the month whose first minutes the leg ran in (`run --days month-start`). */
  month?: string;
  /** The time of day (UTC) each test file started at, on a time-of-day leg (`run --at`). */
  at?: string;
  /** On such a leg, the first and last moved dates its test files started on. */
  ran?: { from: string; to: string };
  /** Set when the leg ran past its time limit and was stopped: a tooling hang, not a date bomb. */
  hung?: { minutes: number; running: string[] };
};

/** The processes under `root` (not `root` itself), as their command lines. Linux only. */
export function descendants(root: number): string[] {
  if (!existsSync("/proc")) return [];
  const parents = new Map<number, number[]>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      // The parent is the 2nd field after the command, which is in parentheses and may hold spaces.
      const parent = Number(
        stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1],
      );
      parents.set(parent, [...(parents.get(parent) ?? []), Number(entry)]);
    } catch {
      // Gone while it was read.
    }
  }
  const found: string[] = [];
  const queue = [...(parents.get(root) ?? [])];
  while (queue.length) {
    const pid = queue.shift() as number;
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, "utf8")
        .split("\0")
        .filter(Boolean)
        .join(" ");
      if (command) found.push(command.slice(0, 160));
    } catch {
      // Gone while it was read.
    }
    queue.push(...(parents.get(pid) ?? []));
  }
  return found;
}

/** A leg's process group, stopped: asked first, then made to. */
async function stopGroup(pid: number): Promise<void> {
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // Already gone.
    }
  };
  signal("SIGTERM");
  await Bun.sleep(5_000);
  signal("SIGKILL");
}

/** What one `bun test` leg said, from bun's output. */
export function legResult(
  label: string,
  days: number,
  exitCode: number,
  stderr: string,
  root = "",
): LegResult {
  const run = parseBunOutput(stderr, root);
  // A test's last word: a retry that passed is the flaky watch's business, not a date bomb.
  const last = new Map<string, { file: string; status: string }>();
  for (const test of run.tests) {
    last.set(identity(test.name), { file: test.file, status: test.status });
  }
  const failures = [...last.entries()]
    .filter(([, test]) => test.status === "fail")
    .map(([name, test]) => ({ name, file: test.file }));
  let reason: string | undefined;
  if (exitCode !== 0 && failures.length === 0) {
    reason =
      run.counts.fail === undefined
        ? `it exited with ${exitCode} before bun reached its closing counts`
        : `it exited with ${exitCode} and bun named no failing test`;
  } else if ((run.counts.error ?? 0) > 0) {
    reason = `bun counted ${run.counts.error} error(s) outside a test`;
  }
  return { label, days, exitCode, failures, ...(reason ? { reason } : {}) };
}

/**
 * Why a proof that is meant to fail (`run --expect-exit <code>`) did not fail the way it should, or
 * undefined when it did. Its caller reads the answer from this script's exit, so a step never has
 * to hold on to a command's failure itself: under the runner's `bash -e` a bare command that fails
 * ends the step before the line after it can read `$?`.
 */
export function proofVerdict(
  expected: number,
  leg: Pick<LegResult, "exitCode" | "hung">,
): string | undefined {
  if (leg.hung)
    return `was stopped at its ${leg.hung.minutes} minute limit: a toolchain hung`;
  if (leg.exitCode === expected) return undefined;
  if (leg.exitCode === 0) return "passed: the clock did not move";
  return `exited ${leg.exitCode}, not ${expected}`;
}

/** The offset a time file holds, or undefined when no step has started one. */
function offsetIn(file: string): number | undefined {
  try {
    return readOffset(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

async function runLeg(own: string[], command: string[]): Promise<number> {
  const option = (name: string) => {
    const at = own.indexOf(name);
    return at >= 0 ? own[at + 1] : undefined;
  };
  const toMonthStart = option("--days") === MONTH_START;
  let days = toMonthStart ? 0 : Number(option("--days"));
  if (!Number.isInteger(days) || days < 0) {
    console.error(
      `--days takes a whole number of days, 0 or more, or ${MONTH_START}`,
    );
    return 2;
  }
  const expectExit =
    option("--expect-exit") === undefined
      ? undefined
      : Number(option("--expect-exit"));
  if (
    expectExit !== undefined &&
    !(Number.isInteger(expectExit) && expectExit > 0 && expectExit < 256)
  ) {
    console.error("--expect-exit takes an exit code from 1 to 255");
    return 2;
  }
  const label = option("--label") ?? command.join(" ").slice(0, 80);
  const out = option("--out");
  const root = option("--root") ?? "";
  const limit =
    option("--limit") === undefined ? undefined : Number(option("--limit"));
  if (limit !== undefined && !(limit > 0)) {
    console.error("--limit takes a number of minutes, more than 0");
    return 2;
  }
  const at = option("--at");
  if (at !== undefined && !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(at)) {
    console.error("--at takes a time of day, UTC, as HH:MM:SS");
    return 2;
  }
  if (at !== undefined && toMonthStart) {
    console.error(`--at does not go with --days ${MONTH_START}`);
    return 2;
  }
  const library = await buildLibrary();
  const realNow = realClock();
  let offsetMs = days * DAY;
  if (toMonthStart) {
    // An offset a step before this one started is kept, so the job's steps are on one clock.
    const shared = process.env.DATE_BOMB_TIME_FILE;
    const started = shared ? offsetIn(shared) : undefined;
    offsetMs = started ?? monthStart(realNow) - realNow;
    if (shared && started === undefined) writeOffset(shared, offsetMs);
    // The days to its date, as the issue counts them.
    days = Math.floor((realNow + offsetMs) / DAY) - Math.floor(realNow / DAY);
  }
  // The toolchains' shims, at the front of PATH (see the top of the file).
  const shims = join(dirname(library), "real-clock-bin");
  writeShims(shims, realClockCommands());
  // At a time of day: the offset file each test file moves forward to its own start, which begins
  // just before the leg's moment (scripts/date-bomb-time-of-day.ts).
  let timeOfDay: TimeOfDay | undefined;
  if (at) {
    timeOfDay = {
      at,
      // DATE_BOMB_TIME_FILE names one a job shares between its steps: a database it started in
      // one step, with the file mounted in, follows the tests another step runs.
      file:
        process.env.DATE_BOMB_TIME_FILE ||
        join(dirname(library), `time-of-day-${process.pid}`),
      preload: join(import.meta.dir, "date-bomb-time-of-day.ts"),
    };
    // One a step before this one already started is left where it is: the clock never goes back,
    // and the database that step started has been writing on it since.
    if (offsetIn(timeOfDay.file) === undefined)
      writeOffset(timeOfDay.file, startOffset(realNow, days, at));
  }
  const base = readableBunEnv();
  const env: Record<string, string | undefined> = {
    ...base,
    ...clockEnv(library, days, realNow, base, timeOfDay, offsetMs),
    PATH: [
      shims,
      ...(base.PATH ?? "").split(":").filter((dir) => dir && dir !== shims),
    ].join(":"),
  };
  // Unset rather than empty: libfaketime reads FAKETIME, and its file, whenever they are set.
  for (const name of [
    "FAKETIME",
    "FAKETIME_TIMESTAMP_FILE",
    "BUN_OPTIONS",
    "DATE_BOMB_AT",
  ])
    if (env[name] === "") delete env[name];
  // A proof's failure is the one it is meant to have: bun test annotates every failure in GitHub
  // Actions (GITHUB_ACTIONS), which would show a deliberate one on the run as a real error.
  if (expectExit !== undefined) delete env.GITHUB_ACTIONS;
  const probing = own.includes("--probe");
  // In a process group of its own, so a leg past its limit is stopped whole: the runner and every
  // process under it.
  const proc = spawn(command[0] as string, command.slice(1), {
    env,
    stdio: ["inherit", probing ? "pipe" : "inherit", "pipe"],
    detached: true,
  });
  let stdout = "";
  proc.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    process.stdout.write(chunk);
  });
  const chunks: string[] = [];
  proc.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    chunks.push(chunk.toString());
  });
  let hung: LegResult["hung"];
  const timer =
    limit === undefined
      ? undefined
      : setTimeout(() => {
          hung = { minutes: limit, running: descendants(proc.pid as number) };
          console.error(
            `::error title=Date bomb (+${days} days)::${label} ran past its ${limit} minute limit and was stopped. Still running: ${hung.running.join("; ") || "nothing it could name"}.`,
          );
          void stopGroup(proc.pid as number);
        }, limit * 60_000);
  const exitCode = await new Promise<number>((resolve) => {
    proc.on("close", (code, signal) => resolve(code ?? (signal ? 128 + 9 : 1)));
    proc.on("error", (error) => {
      chunks.push(String(error));
      resolve(127);
    });
  });
  if (timer) clearTimeout(timer);
  const starts = timeOfDay ? readStarts(timeOfDay.file) : [];
  if (timeOfDay && !process.env.DATE_BOMB_TIME_FILE) {
    rmSync(timeOfDay.file, { force: true });
    rmSync(startsFile(timeOfDay.file), { force: true });
  }

  if (probing) {
    const line = stdout
      .split("\n")
      .find((text) => text.includes(`"${PROBE_MARK}"`));
    const clocks = line
      ? (JSON.parse(line) as Record<string, Probe>)[PROBE_MARK]
      : undefined;
    if (exitCode !== 0 || !clocks) {
      console.error(
        `::error title=Date bomb::The probe did not report its clocks (exit ${exitCode}).`,
      );
      return exitCode || 1;
    }
    const wrong = unmoved(clocks, offsetMs / DAY, realNow, realClock());
    if (wrong.length) {
      console.error(
        `::error title=Date bomb::The clock was not moved ${days} day(s) everywhere: ${wrong.join("; ")}.`,
      );
      return 1;
    }
    console.log(
      `Moved ${days} day(s) forward: ${Object.keys(clocks).join(", ")} all read ${new Date(realNow + offsetMs).toISOString().slice(0, 10)}.`,
    );
    return 0;
  }

  const result = legResult(label, days, exitCode, chunks.join(""), root);
  if (toMonthStart)
    result.month = new Date(realNow + offsetMs).toISOString().slice(0, 10);
  if (at) {
    result.at = at;
    result.failures = withStarts(result.failures, starts, realNow);
    const first = starts[0];
    const last = starts.at(-1);
    if (first && last) result.ran = { from: first.at, to: last.at };
  }
  if (hung) {
    result.hung = hung;
    result.exitCode = exitCode || 124;
    result.reason = `hung, and stopped at its ${hung.minutes} minute limit: a tooling hang, not a failed date check${hung.running.length ? `. Still running: ${hung.running.slice(0, 8).join("; ")}` : ""}`;
  }
  if (out) {
    mkdirSync(join(out, ".."), { recursive: true });
    writeFileSync(out, `${JSON.stringify(result)}\n`);
  }
  if (expectExit !== undefined) {
    const wrong = proofVerdict(expectExit, result);
    if (wrong) {
      console.log(
        `::error title=Date bomb::${label} at +${days} days ${wrong}.`,
      );
      return 1;
    }
    console.log(
      `${label} failed at +${days} days with exit ${expectExit}, as it should.`,
    );
    return 0;
  }
  const now = result.failures.filter(
    (failure) => !failsOnlyLater(result, failure),
  );
  for (const failure of result.failures) {
    const later = !now.includes(failure);
    console.log(
      `::${later ? "warning" : "error"} title=Date bomb (${failureWhen(result, failure)}${later ? `, more than ${LATER_DAYS} days on: fails only later` : ""})::${failure.name} (${failure.file || "file not named"})`,
    );
  }
  // Only failures that fail later: the leg stays green (LATER_DAYS), and the issue names them.
  if (result.failures.length > 0 && now.length === 0 && !result.hung) return 0;
  return result.exitCode;
}

// ---------------------------------------------------------------------------------------------
// The issue.

export type State = {
  v: 1;
  /** Green nights in a row since the last red one. */
  green: number;
  /** What failed on the last red night, as "<offset>|<test>". */
  failing: string[];
  /** The runs already counted, newest last. */
  runs: number[];
};

export type Issue = {
  number: number;
  title: string;
  state: "open" | "closed";
  body: string | null;
};

export type Night = {
  id: number;
  url: string;
  /** The legs' results that arrived. */
  results: LegResult[];
  /** How many legs ran. */
  expected: number;
};

export type Action =
  | { kind: "none"; why: string }
  | { kind: "open"; title: string; body: string }
  | {
      kind: "update";
      number: number;
      body: string;
      state?: "open" | "closed";
      comment?: string;
    };

const STATE_BLOCK = new RegExp(`<!-- ${STATE_MARK} (\\{.*?\\}) -->`, "s");

export function readState(body: string | null): State | undefined {
  const json = STATE_BLOCK.exec(body ?? "")?.[1];
  if (!json) return undefined;
  try {
    const state = JSON.parse(json) as State;
    return state.v === 1 ? state : undefined;
  } catch {
    return undefined;
  }
}

const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

/** When a leg ran its tests: "+7 days", or "+7 days at 23:58:30 UTC" on a time-of-day leg. */
export function legWhen(
  result: Pick<LegResult, "days" | "at" | "month">,
): string {
  if (result.month)
    return `+${result.days} days, in the first minutes of ${result.month} UTC`;
  return `+${result.days} days${result.at ? ` at ${result.at} UTC` : ""}`;
}

/**
 * When one test failed, as the issue and the run's annotations say it: its leg's offset, or, on a
 * time-of-day leg, the moved day its file really ran on ("+22 days at 23:58:30 UTC, 2027-01-03"),
 * since each file there starts a day or so after the last. One whose file's start is not known is
 * given the leg's range of days.
 */
export function failureWhen(
  result: Pick<LegResult, "days" | "at" | "ran" | "month">,
  failure: Pick<Failure, "ranAt" | "ranDays">,
): string {
  if (!result.at) return legWhen(result);
  if (failure.ranAt && failure.ranDays !== undefined)
    return `+${failure.ranDays} days at ${result.at} UTC, ${failure.ranAt.slice(0, 10)}`;
  return result.ran
    ? `${legWhen(result)} or later, on a day from ${result.ran.from.slice(0, 10)} to ${result.ran.to.slice(0, 10)}`
    : legWhen(result);
}

/** Days first, then the whole-day leg before those at a time of day, earliest first. */
const whenOrder = (
  result: Pick<LegResult, "days" | "at">,
  failure: Pick<Failure, "ranDays"> = {},
) =>
  (failure.ranDays ?? result.days) * 100_000 +
  (result.at
    ? 1 +
      result.at
        .split(":")
        .map(Number)
        .reduce((total, part) => total * 60 + part, 0)
    : 0);

function renderBody(night: Night, state: State, red: boolean): string {
  const byTest = new Map<string, { file: string; when: Map<string, number> }>();
  const later: string[] = [];
  for (const result of night.results) {
    for (const failure of result.failures) {
      if (failsOnlyLater(result, failure)) {
        later.push(
          `- ${failure.name} (\`${cell(failure.file || "not named")}\`): ${failureWhen(result, failure)}`,
        );
        continue;
      }
      const entry = byTest.get(failure.name) ?? {
        file: failure.file,
        when: new Map<string, number>(),
      };
      entry.when.set(failureWhen(result, failure), whenOrder(result, failure));
      byTest.set(failure.name, entry);
    }
  }
  const unfinished = unfinishedLegs(night);
  const lines = [
    "The nightly Date bomb workflow runs the suites with the clock moved forward (scripts/date-bomb.ts). A test named here passes today and fails once that many days have passed: it judges a fixed or recorded date against the real clock. One that fails only at a time of day fails when a run reaches it then: it reads the real clock and assumes it is not near midnight. On those legs each test file starts at that moment (UTC), on the next day that has it ahead of the clock, since the clock never goes back; the day shown is the one its file ran on. One that fails in the first minutes of a month takes a moment just before now to be in this month. Fix the test (pin its clock, or make its dates relative to the clock it reads), not the product's dates.",
    "",
    red
      ? `**Last night: red,** in [run ${night.id}](${night.url}).`
      : `**Last night: green,** in [run ${night.id}](${night.url}): ${state.green} of ${GREEN_TO_CLOSE} green nights in a row close this.`,
  ];
  if (byTest.size) {
    lines.push(
      "",
      "| Test | File | Fails at |",
      "| --- | --- | --- |",
      ...[...byTest.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([name, test]) =>
            `| ${cell(name)} | \`${cell(test.file || "not named")}\` | ${[
              ...test.when,
            ]
              .sort(([, a], [, b]) => a - b)
              .map(([when]) => when)
              .join(", ")} |`,
        ),
    );
  }
  if (later.length) {
    lines.push(
      "",
      `**Fails only later.** On a time-of-day leg each test file starts a day or so after the last, so a long suite's last files run far ahead. These failed on a file that ran more than ${LATER_DAYS} days past the run's real date, on the date shown: a date that arrives only later. They do not make the night red; fix one before its date comes:`,
      ...[...new Set(later)].sort(),
    );
  }
  const hung = night.results.filter((result) => result.hung);
  if (hung.length) {
    lines.push(
      "",
      "**Tooling hangs, not date bombs.** These legs ran past their time limit and were stopped, so their tests are not judged above. Fix what hung (often a tool that cannot run under the moved clock: keep it on the real one, scripts/date-bomb.ts), not a date:",
      ...hung.map(
        (result) =>
          `- ${result.label} at ${legWhen(result)}, stopped after ${result.hung?.minutes} minute(s). Still running: ${
            result.hung?.running.length
              ? result.hung.running
                  .slice(0, 8)
                  .map((command) => `\`${cell(command)}\``)
                  .join(", ")
              : "nothing it could name"
          }`,
      ),
    );
  }
  if (unfinished.length) {
    lines.push(
      "",
      "Legs that did not finish with a result (their tests are not judged above):",
      ...unfinished.map((leg) => `- ${leg}`),
    );
  }
  lines.push("", `<!-- ${STATE_MARK} ${JSON.stringify(state)} -->`);
  return lines.join("\n");
}

function unfinishedLegs(night: Night): string[] {
  const legs = night.results
    .filter((result) => result.reason && !result.hung)
    .map((result) => `${result.label} at ${legWhen(result)}: ${result.reason}`);
  const missing = night.expected - night.results.length;
  if (missing > 0) legs.push(`${missing} leg(s) left no result`);
  return legs;
}

/** What to do with the one issue after a night. Pure: it reads and changes nothing. */
export function planIssue(issue: Issue | undefined, night: Night): Action {
  const previous = readState(issue?.body ?? null);
  if (previous?.runs.includes(night.id)) {
    return { kind: "none", why: `run ${night.id} is already counted` };
  }
  const failing = [
    ...new Set(
      night.results.flatMap((result) =>
        result.failures
          .filter((failure) => !failsOnlyLater(result, failure))
          .map((failure) => `${legWhen(result)}|${failure.name}`),
      ),
    ),
  ].sort();
  // A leg that hung or left no result judged none of its tests: never a green night.
  const red =
    failing.length > 0 ||
    unfinishedLegs(night).length > 0 ||
    night.results.some((result) => result.hung);
  const runs = [...(previous?.runs ?? []), night.id].slice(-60);

  if (red) {
    const state: State = { v: 1, green: 0, failing, runs };
    const body = renderBody(night, state, true);
    if (!issue) return { kind: "open", title: TITLE, body };
    const reopen = issue.state === "closed";
    const changed =
      JSON.stringify(previous?.failing ?? []) !== JSON.stringify(failing);
    const comment = reopen
      ? `Red again in [run ${night.id}](${night.url}): ${failing.length} test result(s) at a moved clock. Reopened.`
      : changed || previous?.green
        ? `Red in [run ${night.id}](${night.url}); what fails changed. The table above is tonight's.`
        : undefined;
    return {
      kind: "update",
      number: issue.number,
      body,
      ...(reopen ? { state: "open" as const } : {}),
      ...(comment ? { comment } : {}),
    };
  }

  if (!issue || issue.state === "closed") {
    return { kind: "none", why: "green, and no open issue" };
  }
  const green = (previous?.green ?? 0) + 1;
  const state: State = { v: 1, green, failing: [], runs };
  const close = green >= GREEN_TO_CLOSE;
  const passed = night.results.some((result) => result.failures.length)
    ? `every test passed with the clock moved forward, but for those that fail only later (named above)`
    : "every test passed with the clock moved forward";
  return {
    kind: "update",
    number: issue.number,
    body: renderBody(night, state, false),
    ...(close ? { state: "closed" as const } : {}),
    comment: close
      ? `Green ${green} nights in a row, the last in [run ${night.id}](${night.url}): ${passed}. Closed; it reopens on the next red night.`
      : `Green in [run ${night.id}](${night.url}): ${passed} (${green} of ${GREEN_TO_CLOSE} green nights in a row close this).`,
  };
}

export function readResults(folder: string): LegResult[] {
  if (!existsSync(folder)) return [];
  const results: LegResult[] = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile() && entry.name.endsWith(".json")) {
      results.push(
        JSON.parse(
          readFileSync(join(entry.parentPath, entry.name), "utf8"),
        ) as LegResult,
      );
    }
  }
  return results;
}

export async function fileNight(
  github: GitHub,
  repository: string,
  night: Night,
  dryRun: boolean,
): Promise<string> {
  const issues = (
    await github.call<(Issue & { pull_request?: unknown })[]>(
      "GET",
      `repos/${repository}/issues?labels=${LABEL}&state=all&sort=created&direction=asc&per_page=10`,
    )
  ).filter((issue) => !issue.pull_request && issue.title === TITLE);
  const action = planIssue(issues[0], night);
  if (action.kind === "none") return `Nothing to change: ${action.why}.`;
  if (dryRun) {
    return action.kind === "open"
      ? "Would open the date-bomb issue."
      : `Would change #${action.number}${action.state ? ` (${action.state})` : ""}.`;
  }
  if (action.kind === "open") {
    const created = await github.call<{ number: number }>(
      "POST",
      `repos/${repository}/issues`,
      { title: action.title, body: action.body, labels: [LABEL] },
    );
    return `Opened #${created.number}.`;
  }
  await github.call("PATCH", `repos/${repository}/issues/${action.number}`, {
    body: action.body,
    ...(action.state ? { state: action.state } : {}),
    ...(action.state === "closed" ? { state_reason: "completed" } : {}),
  });
  if (action.comment) {
    await github.call(
      "POST",
      `repos/${repository}/issues/${action.number}/comments`,
      { body: action.comment },
    );
  }
  return `${action.state === "closed" ? "Closed" : action.state === "open" ? "Reopened" : "Updated"} #${action.number}.`;
}

// ---------------------------------------------------------------------------------------------

if (import.meta.main) {
  const args = process.argv.slice(2);
  const split = args.indexOf("--");
  const own = split >= 0 ? args.slice(0, split) : args;
  const rest = split >= 0 ? args.slice(split + 1) : [];
  const option = (name: string) => {
    const at = own.indexOf(name);
    return at >= 0 ? own[at + 1] : undefined;
  };
  switch (own[0]) {
    case "build":
      console.log(await buildLibrary(process.env, option("--image")));
      break;
    case "env-names":
      // For `docker run --env-file`: a name alone passes the value the leg set on the way in.
      // Every name either kind of leg sets: whole days, or a time of day.
      console.log(
        [
          ...new Set([
            ...Object.keys(clockEnv("", 0, 0, {})),
            ...Object.keys(
              clockEnv("", 0, 0, {}, { at: "00:00:00", file: "", preload: "" }),
            ),
          ]),
        ].join("\n"),
      );
      break;
    case "run":
      if (
        (rest.some((argument) => basename(argument) === "date-bomb.ts") &&
          rest.includes("probe") &&
          rest.includes("--browser")) ||
        (process.env.OPENBOT_APP_BROWSER === "1" && rest.includes("test"))
      )
        requireBrowserGuest();
      if (!rest.length) {
        console.error(
          "Usage: bun scripts/date-bomb.ts run --days <n>|month-start [--label <leg>] [--out <file>] [--root <dir>] [--probe] [--expect-exit <code>] -- <command...>",
        );
        process.exit(2);
      }
      await exitWritten(await runLeg(own, rest));
      break;
    case "probe": {
      const clocks = await probe({
        browser: own.includes("--browser"),
        clock: own.includes("--clock") ? rest : undefined,
      });
      console.log(JSON.stringify({ [PROBE_MARK]: clocks }));
      break;
    }
    case "file": {
      // Never fails its step: a rate limit or an API error is a warning, as in the flaky-test watch.
      const said: string[] = [];
      let github: GitHub | undefined;
      try {
        const repository = process.env.GITHUB_REPOSITORY ?? "";
        const id = Number(process.env.GITHUB_RUN_ID);
        const night: Night = {
          id,
          url: `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${repository}/actions/runs/${id}`,
          results: readResults(option("--results") ?? ""),
          expected: Number(option("--expect") ?? 0),
        };
        github = new GitHub(
          (process.env.GITHUB_API_URL || "https://api.github.com").replace(
            /\/+$/,
            "",
          ),
          process.env.GH_TOKEN ?? "",
        );
        said.push(
          `${night.results.length} of ${night.expected} leg(s) left a result; ${night.results.reduce((n, r) => n + r.failures.length, 0)} failure(s).`,
          await fileNight(github, repository, night, own.includes("--dry-run")),
        );
      } catch (error) {
        const message = (error as Error).message;
        said.push(`Stopped: ${message}.`);
        console.log(`::warning title=Date bomb issue::Stopped: ${message}.`);
      }
      said.push(`${github?.requests ?? 0} request(s) to GitHub.`);
      const text = `### Date bomb\n\n${said.map((line) => `- ${line}`).join("\n")}\n`;
      console.log(text);
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
      }
      break;
    }
    default:
      console.error(
        "Usage: bun scripts/date-bomb.ts build | run | probe | files | file (see the top of the file)",
      );
      process.exit(2);
  }
}
