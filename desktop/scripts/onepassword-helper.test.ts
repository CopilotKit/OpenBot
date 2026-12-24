import { expect, test, setDefaultTimeout } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildHelper,
  checkGoVersion,
  emptyOutputFolder,
  HELPER_MACOS_MINIMUM,
  HELPER_OUTPUT,
  type HelperPlan,
  isRegularFile,
  plan,
  type Runner,
  realRun,
} from "./onepassword-helper";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (3 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const desktop = join(import.meta.dir, "..");
const helperOut = join(desktop, "src-tauri", "onepassword-helper");
const source = join(desktop, "onepassword-helper");

test("the helper's minimum macOS is 12.0", () => {
  expect(HELPER_MACOS_MINIMUM).toBe("12.0");
});

test("the helper's minimum macOS is the one the desktop's available() checks", () => {
  const rust = readFileSync(
    join(desktop, "src-tauri", "src", "onepassword", "helper.rs"),
    "utf8",
  );
  const found = rust.match(
    /^pub const HELPER_MACOS_MINIMUM: &str = "([^"]*)";$/m,
  );
  expect(found?.[1]).toBe(HELPER_MACOS_MINIMUM);
});

test("builds the Intel Mac helper as a cross-build with clang and the 12.0 minimum", () => {
  const built = plan("darwin", "x64");
  expect(built.cwd).toBe(source);
  expect(built.command).toEqual([
    "go",
    "build",
    "-trimpath",
    "-o",
    join(helperOut, "openbot-1password"),
    ".",
  ]);
  expect(built.env).toEqual({
    CGO_ENABLED: "1",
    GOOS: "darwin",
    GOARCH: "amd64",
    CC: "clang -arch x86_64",
    CGO_CFLAGS: "-O2 -g -mmacosx-version-min=12.0",
    CGO_LDFLAGS: "-O2 -g -mmacosx-version-min=12.0",
  });
  expect(built.output).toBe(join(helperOut, "openbot-1password"));
  expect(built.lipoArch).toBe("x86_64");
});

test("builds the Apple silicon helper with clang and the 12.0 minimum", () => {
  const built = plan("darwin", "arm64");
  expect(built.env).toEqual({
    CGO_ENABLED: "1",
    GOOS: "darwin",
    GOARCH: "arm64",
    CC: "clang -arch arm64",
    CGO_CFLAGS: "-O2 -g -mmacosx-version-min=12.0",
    CGO_LDFLAGS: "-O2 -g -mmacosx-version-min=12.0",
  });
  expect(built.output).toBe(join(helperOut, "openbot-1password"));
  expect(built.lipoArch).toBe("arm64");
});

// Setting CGO_CFLAGS or CGO_LDFLAGS replaces Go's own default, `-O2 -g`, which would build the C
// part of the 1Password SDK unoptimised and with no debug information.
test("the macOS flags keep Go's -O2 -g and add the one exported minimum", () => {
  for (const arch of ["arm64", "x64"] as const) {
    const { env } = plan("darwin", arch);
    expect(env.CGO_CFLAGS).toBe(
      `-O2 -g -mmacosx-version-min=${HELPER_MACOS_MINIMUM}`,
    );
    expect(env.CGO_LDFLAGS).toBe(
      `-O2 -g -mmacosx-version-min=${HELPER_MACOS_MINIMUM}`,
    );
  }
});

test("every build writes into the one folder the resources overlay copies", () => {
  expect(HELPER_OUTPUT).toBe(helperOut);
  for (const [platform, arch] of [
    ["darwin", "arm64"],
    ["darwin", "x64"],
    ["win32", "x64"],
    ["linux", "x64"],
  ] as const) {
    expect(plan(platform, arch).folder).toBe(HELPER_OUTPUT);
  }
});

test("builds the Windows helper without CGO or a C compiler, as an .exe", () => {
  const built = plan("win32", "x64");
  expect(built.env).toEqual({
    CGO_ENABLED: "0",
    GOOS: "windows",
    GOARCH: "amd64",
  });
  expect(built.env.CC).toBeUndefined();
  expect(built.output).toBe(join(helperOut, "openbot-1password.exe"));
  expect(built.command).toContain(join(helperOut, "openbot-1password.exe"));
  expect(built.lipoArch).toBeUndefined();
});

test("builds the Linux helper with CGO through zig cc at glibc 2.28", () => {
  const built = plan("linux", "x64");
  expect(built.env).toEqual({
    CGO_ENABLED: "1",
    GOOS: "linux",
    GOARCH: "amd64",
    CC: "zig cc -target x86_64-linux-gnu.2.28",
  });
  expect(built.output).toBe(join(helperOut, "openbot-1password"));
  expect(built.lipoArch).toBeUndefined();
});

test("every build is trimmed of local paths", () => {
  for (const [platform, arch] of [
    ["darwin", "arm64"],
    ["darwin", "x64"],
    ["win32", "x64"],
    ["linux", "x64"],
  ] as const) {
    expect(plan(platform, arch).command.slice(0, 3)).toEqual([
      "go",
      "build",
      "-trimpath",
    ]);
  }
});

test("an unknown platform or architecture throws", () => {
  expect(() => plan("freebsd", "x64")).toThrow(/freebsd/);
  expect(() => plan("darwin", "ia32")).toThrow(/ia32/);
  expect(() => plan("win32", "arm64")).toThrow(/arm64/);
  expect(() => plan("linux", "arm64")).toThrow(/arm64/);
  expect(() => plan("", "")).toThrow();
});

test("accepts Go 1.26.x", () => {
  expect(() =>
    checkGoVersion("go version go1.26.11 darwin/arm64\n"),
  ).not.toThrow();
  expect(() => checkGoVersion("go version go1.26.0 linux/amd64")).not.toThrow();
});

test("refuses any other Go and names the version it found", () => {
  expect(() => checkGoVersion("go version go1.27.1 darwin/arm64")).toThrow(
    /go1\.27\.1/,
  );
  expect(() => checkGoVersion("go version go1.25.9 darwin/arm64")).toThrow(
    /go1\.25\.9/,
  );
  // 1.260 is not 1.26.
  expect(() => checkGoVersion("go version go1.260.1 darwin/arm64")).toThrow(
    /go1\.260\.1/,
  );
  expect(() => checkGoVersion("")).toThrow(/Go 1\.26/);
});

type Call = { cmd: string[]; cwd: string; env?: Record<string, string> };

/**
 * A runner standing in for go and lipo, and an emptying of the output folder, all recorded in the
 * order they happen. Emptying is recorded as `["empty", folder]`.
 */
function fakeRunner(answers: {
  goVersion?: string;
  goVersionCode?: number;
  lipo?: string;
  lipoCode?: number;
  buildCode?: number;
  buildSignal?: string;
}): {
  run: Runner;
  calls: Call[];
  emptyFolder: (folder: string) => void;
} {
  const calls: Call[] = [];
  const run: Runner = (cmd, cwd, env) => {
    calls.push({ cmd, cwd, env });
    if (cmd[0] === "go" && cmd[1] === "version") {
      const code = answers.goVersionCode ?? 0;
      return {
        code,
        stdout: code
          ? ""
          : (answers.goVersion ?? "go version go1.26.11 darwin/arm64\n"),
        stderr: code ? "go: cannot find GOROOT" : "",
      };
    }
    if (cmd[0] === "go" && cmd[1] === "build") {
      if (answers.buildSignal) {
        return { code: 1, signal: answers.buildSignal, stdout: "", stderr: "" };
      }
      const code = answers.buildCode ?? 0;
      return { code, stdout: "", stderr: code ? "compile error" : "" };
    }
    if (cmd[0] === "lipo") {
      const code = answers.lipoCode ?? 0;
      return {
        code,
        stdout: code ? "" : (answers.lipo ?? ""),
        stderr: code ? "lipo: can't figure out the architecture type" : "",
      };
    }
    return { code: 127, stdout: "", stderr: `unexpected ${cmd.join(" ")}` };
  };
  const emptyFolder = (folder: string) => {
    calls.push({ cmd: ["empty", folder], cwd: folder });
  };
  return { run, calls, emptyFolder };
}

const isFile = () => true;

test("checks Go, empties the output folder, builds, then checks the Intel helper's architecture with lipo", () => {
  const { run, calls, emptyFolder } = fakeRunner({ lipo: "x86_64\n" });
  const built: HelperPlan = buildHelper("darwin", "x64", {
    run,
    isFile,
    emptyFolder,
  });
  expect(calls.map((call) => call.cmd.slice(0, 2))).toEqual([
    ["go", "version"],
    ["empty", HELPER_OUTPUT],
    ["go", "build"],
    ["lipo", "-archs"],
  ]);
  expect(calls[2]?.cwd).toBe(source);
  expect(calls[2]?.env).toEqual(built.env);
  expect(calls[3]?.cmd).toEqual(["lipo", "-archs", built.output]);
});

test("checks the Apple silicon helper's architecture with lipo and accepts arm64 alone", () => {
  const { run, calls, emptyFolder } = fakeRunner({ lipo: "arm64\n" });
  const built = buildHelper("darwin", "arm64", { run, isFile, emptyFolder });
  expect(built.lipoArch).toBe("arm64");
  expect(calls.at(-1)?.cmd).toEqual(["lipo", "-archs", built.output]);
});

test("refuses a Mac helper whose lipo names another architecture, a second one, or none", () => {
  for (const [lipo, named] of [
    ["arm64\n", "arm64"],
    ["x86_64 arm64\n", "x86_64 arm64"],
    ["\n", ""],
  ] as const) {
    const { run, emptyFolder } = fakeRunner({ lipo });
    expect(() =>
      buildHelper("darwin", "x64", { run, isFile, emptyFolder }),
    ).toThrow(`must be x86_64 only, but lipo names "${named}"`);
  }
});

test("a lipo that cannot read the helper throws with lipo's own error", () => {
  const { run, emptyFolder } = fakeRunner({ lipoCode: 1 });
  expect(() =>
    buildHelper("darwin", "arm64", { run, isFile, emptyFolder }),
  ).toThrow(/can't figure out the architecture type/);
});

test("does not run lipo for Windows or Linux", () => {
  for (const platform of ["win32", "linux"] as const) {
    const { run, calls, emptyFolder } = fakeRunner({});
    buildHelper(platform, "x64", { run, isFile, emptyFolder });
    expect(calls.some((call) => call.cmd[0] === "lipo")).toBe(false);
  }
});

test("stops before building, and empties nothing, when Go is the wrong version", () => {
  const { run, calls, emptyFolder } = fakeRunner({
    goVersion: "go version go1.27.0 darwin/arm64",
  });
  expect(() =>
    buildHelper("darwin", "arm64", { run, isFile, emptyFolder }),
  ).toThrow(/go1\.27\.0/);
  expect(calls.map((call) => call.cmd.slice(0, 2))).toEqual([
    ["go", "version"],
  ]);
});

test("stops before building when go version itself fails", () => {
  const { run, calls, emptyFolder } = fakeRunner({ goVersionCode: 1 });
  expect(() =>
    buildHelper("darwin", "arm64", { run, isFile, emptyFolder }),
  ).toThrow(/go version failed: go: cannot find GOROOT/);
  expect(calls.map((call) => call.cmd.slice(0, 2))).toEqual([
    ["go", "version"],
  ]);
});

test("a failed build throws with the compiler's output", () => {
  const { run, emptyFolder } = fakeRunner({ buildCode: 2 });
  expect(() =>
    buildHelper("linux", "x64", { run, isFile, emptyFolder }),
  ).toThrow(/compile error/);
});

test("a build killed by a signal throws naming the signal", () => {
  const { run, emptyFolder } = fakeRunner({ buildSignal: "SIGKILL" });
  expect(() =>
    buildHelper("darwin", "arm64", { run, isFile, emptyFolder }),
  ).toThrow(/go build .* was killed by SIGKILL/);
});

test("a build that leaves no regular file throws, and lipo is never run", () => {
  const { run, calls, emptyFolder } = fakeRunner({ lipo: "arm64\n" });
  expect(() =>
    buildHelper("darwin", "arm64", {
      run,
      isFile: () => false,
      emptyFolder,
    }),
  ).toThrow(
    `The build wrote no file at ${join(helperOut, "openbot-1password")}.`,
  );
  expect(calls.some((call) => call.cmd[0] === "lipo")).toBe(false);
});

test("the real runner reports a command killed by a signal", () => {
  if (process.platform === "win32") return;
  const result = realRun(["sh", "-c", "kill -KILL $$"], tmpdir());
  expect(result.signal).toBe("SIGKILL");
  expect(result.code).not.toBe(0);
});

test("only a missing path is not a regular file; any other stat failure is thrown", () => {
  const dir = mkdtempSync(join(tmpdir(), "onepassword-helper-"));
  try {
    writeFileSync(join(dir, "file"), "");
    mkdirSync(join(dir, "folder"));
    expect(isRegularFile(join(dir, "file"))).toBe(true);
    expect(isRegularFile(join(dir, "folder"))).toBe(false);
    expect(isRegularFile(join(dir, "missing"))).toBe(false);
    // A path through a file, not a folder (ENOTDIR): still no file there.
    expect(isRegularFile(join(dir, "file", "below"))).toBe(false);
    // A loop of links is a broken filesystem, not a build that wrote nothing.
    symlinkSync(join(dir, "loop"), join(dir, "loop"));
    expect(() => isRegularFile(join(dir, "loop"))).toThrow(/ELOOP/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("emptying the output folder removes everything in it, and leaves it there", () => {
  const dir = mkdtempSync(join(tmpdir(), "onepassword-helper-"));
  try {
    const folder = join(dir, "onepassword-helper");
    mkdirSync(join(folder, "nested"), { recursive: true });
    writeFileSync(join(folder, "openbot-1password.exe"), "stale");
    writeFileSync(join(folder, ".DS_Store"), "");
    writeFileSync(join(folder, "nested", "file"), "");
    emptyOutputFolder(folder);
    expect(readdirSync(folder)).toEqual([]);
    // A fresh tree has no folder yet: it is made.
    const fresh = join(dir, "fresh");
    emptyOutputFolder(fresh);
    expect(readdirSync(fresh)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
