/**
 * Builds the 1Password helper an installer bundles, from the Go source in
 * desktop/onepassword-helper, for one platform and architecture:
 *
 *     bun desktop/scripts/onepassword-helper.ts <darwin|win32|linux> <arm64|x64>
 *
 * The helper lands at src-tauri/onepassword-helper/openbot-1password (with
 * .exe on Windows), alone: the folder is emptied first.
 * tauri.onepassword-helper.conf.json copies that whole folder in as a
 * resource, the way the Intelligence CLI's cli-bundle/ is copied in, so a
 * stale file left there would ship too. build.rs pins the helper's digest, so
 * the helper is built, and in a signed build signed (ad hoc or with a
 * Developer ID on macOS, with Key Vault on Windows), before `tauri build`
 * runs: signing rewrites the file.
 *
 * Both Mac architectures build on one Apple silicon runner, so the Intel
 * helper is a cross-build: CGO with clang told the target architecture.
 * Windows needs no CGO, because the 1Password SDK loads 1Password's DLL with
 * golang.org/x/sys/windows. Linux needs CGO; `zig cc` builds it from any host
 * and pins the glibc baseline.
 */

import { mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export type Platform = "darwin" | "win32" | "linux";
export type Arch = "arm64" | "x64";

/**
 * The oldest macOS the helper runs on: 1Password's own minimum and its
 * library's. Go 1.26 builds at it without warnings; Go 1.27 targets macOS 13.
 * The app itself still installs on older macOS, where the 1Password choice is
 * not offered. Kept equal to HELPER_MACOS_MINIMUM in
 * src-tauri/src/onepassword/helper.rs, which decides whether that choice is
 * offered; onepassword-helper.test.ts checks that the two match.
 */
export const HELPER_MACOS_MINIMUM = "12.0";

const desktop = join(import.meta.dir, "..");

/** Where the helper's Go module lives. */
export const HELPER_SOURCE = join(desktop, "onepassword-helper");

/** The folder the resources overlay copies into the app. */
export const HELPER_OUTPUT = join(desktop, "src-tauri", "onepassword-helper");

/** What one build of the helper runs and makes. */
export type HelperPlan = {
  /** The toolchain invocation, run in `cwd`. */
  command: string[];
  cwd: string;
  /** Added to the environment of `command`. */
  env: Record<string, string>;
  /** The helper file the build writes. */
  output: string;
  /** The folder `output` is in, emptied before the build: the overlay copies all of it. */
  folder: string;
  /** On macOS, the one architecture `lipo -archs` must name. */
  lipoArch?: string;
};

/**
 * Names the build for a platform and architecture. Only the targets the app
 * ships on are accepted: both Mac architectures, Windows x64 and Linux x64.
 */
export function plan(platform: string, arch: string): HelperPlan {
  const target = `${platform}/${arch}`;
  let env: Record<string, string>;
  let lipoArch: string | undefined;
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    // Go's own default for both is `-O2 -g`, and setting either replaces it.
    const flags = `-O2 -g -mmacosx-version-min=${HELPER_MACOS_MINIMUM}`;
    lipoArch = arch === "arm64" ? "arm64" : "x86_64";
    env = {
      CGO_ENABLED: "1",
      GOOS: "darwin",
      GOARCH: arch === "arm64" ? "arm64" : "amd64",
      CC: `clang -arch ${lipoArch}`,
      CGO_CFLAGS: flags,
      CGO_LDFLAGS: flags,
    };
  } else if (platform === "win32" && arch === "x64") {
    env = { CGO_ENABLED: "0", GOOS: "windows", GOARCH: "amd64" };
  } else if (platform === "linux" && arch === "x64") {
    env = {
      CGO_ENABLED: "1",
      GOOS: "linux",
      GOARCH: "amd64",
      CC: "zig cc -target x86_64-linux-gnu.2.28",
    };
  } else {
    throw new Error(
      `The 1Password helper is built for darwin/arm64, darwin/x64, win32/x64 and linux/x64, not "${target}".`,
    );
  }
  const name =
    platform === "win32" ? "openbot-1password.exe" : "openbot-1password";
  const output = join(HELPER_OUTPUT, name);
  return {
    command: ["go", "build", "-trimpath", "-o", output, "."],
    cwd: HELPER_SOURCE,
    env,
    output,
    folder: dirname(output),
    ...(lipoArch ? { lipoArch } : {}),
  };
}

/** Throws unless `go version` printed a Go 1.26 release. */
export function checkGoVersion(printed: string): void {
  const found = printed.trim().split(/\s+/)[2] ?? "";
  if (!/^go1\.26\.\d+$/.test(found)) {
    throw new Error(
      `The 1Password helper builds with Go 1.26, but go version printed "${printed.trim() || "nothing"}"${found ? ` (${found})` : ""}.`,
    );
  }
}

export type Runner = (
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
) => {
  code: number;
  /** The signal that killed the command, when one did. */
  signal?: string;
  stdout: string;
  stderr: string;
};

/** Runs a command and throws with its output when it exits non-zero. */
function runChecked(
  run: Runner,
  cmd: string[],
  cwd: string,
  env?: Record<string, string>,
): string {
  const result = run(cmd, cwd, env);
  if (result.signal) {
    throw new Error(`${cmd.join(" ")} was killed by ${result.signal}.`);
  }
  if (result.code !== 0) {
    throw new Error(
      `${cmd.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout;
}

/**
 * Checks the Go toolchain, empties the output folder, builds the helper, and
 * checks the result: a regular file and, on macOS, exactly the requested
 * architecture.
 */
export function buildHelper(
  platform: string,
  arch: string,
  deps: {
    run: Runner;
    isFile: (path: string) => boolean;
    emptyFolder: (folder: string) => void;
  },
): HelperPlan {
  const built = plan(platform, arch);
  checkGoVersion(runChecked(deps.run, ["go", "version"], built.cwd));
  deps.emptyFolder(built.folder);
  runChecked(deps.run, built.command, built.cwd, built.env);
  if (!deps.isFile(built.output)) {
    throw new Error(`The build wrote no file at ${built.output}.`);
  }
  if (built.lipoArch) {
    const archs = runChecked(
      deps.run,
      ["lipo", "-archs", built.output],
      built.cwd,
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (archs.length !== 1 || archs[0] !== built.lipoArch) {
      throw new Error(
        `${built.output} must be ${built.lipoArch} only, but lipo names "${archs.join(" ")}".`,
      );
    }
  }
  return built;
}

/** The real runner: the command's environment is this one plus `env`. */
export const realRun: Runner = (cmd, cwd, env) => {
  const result = Bun.spawnSync(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? 1,
    ...(result.signalCode ? { signal: result.signalCode } : {}),
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
};

/**
 * Whether `path` is a regular file. Nothing there (ENOENT, or ENOTDIR for a
 * path through a file) is no; any other failure to look is thrown, so a
 * permission or filesystem fault is not reported as a build that wrote nothing.
 */
export function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

/** Removes everything in `folder`, and leaves it there, empty. */
export function emptyOutputFolder(folder: string): void {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
}

if (import.meta.main) {
  try {
    const built = buildHelper(process.argv[2] ?? "", process.argv[3] ?? "", {
      run: realRun,
      isFile: isRegularFile,
      emptyFolder: emptyOutputFolder,
    });
    console.log(built.output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
