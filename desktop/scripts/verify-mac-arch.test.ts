/**
 * verify-mac-arch.sh, run on stand-in apps made of real Mach-O files compiled for each
 * architecture. The Intel installer is built on the Apple silicon runner, so this check is what
 * stands between an Intel app with an Apple silicon binary in it and every Intel Mac.
 *
 * Needs a Mac (`cc -arch`, `lipo`); elsewhere it skips. Desktop macOS signing runs it on macos-15.
 */
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1,121 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const script = join(import.meta.dir, "verify-mac-arch.sh");
const onMac = process.platform === "darwin";
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "verify-mac-arch-"));
  temps.push(dir);
  return dir;
}

/**
 * One compiled Mach-O for each set of architectures the tests use (two make a universal file),
 * built while this file loads, before any test's clock starts. The first `cc` on a runner sets up
 * its toolchain, and compiling inside a test ran past its five seconds on a loaded computer.
 */
const compiled = new Map<string, string>();
const builds = onMac
  ? mkdtempSync(join(tmpdir(), "verify-mac-arch-builds-"))
  : "";
afterAll(() => {
  if (builds) rmSync(builds, { recursive: true, force: true });
});
if (onMac) {
  const source = join(builds, "main.c");
  writeFileSync(source, "int main(void) { return 0; }\n");
  for (const archs of [["x86_64"], ["arm64"], ["x86_64", "arm64"]]) {
    const out = join(builds, archs.join("+"));
    const built = Bun.spawnSync([
      "cc",
      ...archs.flatMap((arch) => ["-arch", arch]),
      "-o",
      out,
      source,
    ]);
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    compiled.set(archs.join("+"), out);
  }
  // A stand-in for the 1Password helper: reads one request line and, only when it is exactly
  // `{"op":"hello"}`, answers it as the helper answers `hello`
  // (desktop/onepassword-helper/protocol.fixtures.json), then exits. Any other request, which might
  // reach 1Password, gets an error. STAND_IN=hang never answers; STAND_IN=deaf never answers and
  // ignores SIGALRM, as a Go program does; STAND_IN=refuse fails at start.
  const hello = join(builds, "hello.c");
  writeFileSync(
    hello,
    String.raw`#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(void) {
  const char *mode = getenv("STAND_IN");
  if (mode && strcmp(mode, "hang") == 0) { sleep(60); return 0; }
  if (mode && strcmp(mode, "deaf") == 0) {
    signal(SIGALRM, SIG_IGN);
    sleep(60);
    return 0;
  }
  if (mode && strcmp(mode, "refuse") == 0) {
    fputs("stand-in: refused to start\n", stderr);
    return 1;
  }
  char line[256];
  if (!fgets(line, sizeof line, stdin)) return 1;
  if (strcmp(line, "{\"op\":\"hello\"}\n") != 0) {
    puts("{\"error\":{\"kind\":\"bad_request\"}}");
    return 0;
  }
  puts("{\"ok\":{\"protocol\":1,\"sdk\":\"stand-in\"}}");
  return 0;
}
`,
  );
  for (const arch of ["x86_64", "arm64"]) {
    const helper = join(builds, `hello-${arch}`);
    const built = Bun.spawnSync(["cc", "-arch", arch, "-o", helper, hello]);
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    compiled.set(`hello-${arch}`, helper);
  }
}
/**
 * A stand-in helper written in Go, as the real one is, that never answers. The Go runtime catches
 * SIGALRM and, with no `signal.Notify`, does nothing, so a bound made of `alarm` alone does not stop
 * it. Built only where `go` is on the PATH (Desktop macOS signing's macos-15 runner has it).
 */
const go = onMac ? Bun.which("go") : null;
if (go) {
  const silent = join(builds, "silent.go");
  writeFileSync(
    silent,
    'package main\n\nimport "time"\n\nfunc main() { time.Sleep(60 * time.Second) }\n',
  );
  const out = join(builds, "silent-go");
  const built = Bun.spawnSync([go, "build", "-o", out, silent], {
    env: { ...process.env, GOFLAGS: "" },
  });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  compiled.set("silent-go", out);
}
if (onMac && !go) {
  console.warn(
    "go is not on the PATH, so the test with a Go helper that never answers is skipped.",
  );
}
const appleSilicon = onMac && process.arch === "arm64";
// verify-mac-arch.sh uses Rosetta only on Apple silicon. On an Intel Mac this `arch` call succeeds
// natively, so it would not show that Rosetta is there.
const rosetta =
  appleSilicon &&
  Bun.spawnSync(["arch", "-x86_64", "/usr/bin/true"]).exitCode === 0;

const HELPER = "Contents/Resources/onepassword-helper/openbot-1password";

/** A Mach-O file at `path`, built for `archs` (two make a universal file). */
function machO(path: string, ...archs: string[]) {
  mkdirSync(dirname(path), { recursive: true });
  const built = compiled.get(archs.join("+"));
  if (!built) throw new Error(`no stand-in compiled for ${archs.join("+")}`);
  copyFileSync(built, path);
}

/** An OpenBot.app whose executable and bundled Node are `arch`, with `extra` Mach-O files. */
function app(arch: string, extra: Record<string, string[]> = {}) {
  const dir = join(temp(), "OpenBot.app");
  mkdirSync(join(dir, "Contents/MacOS"), { recursive: true });
  writeFileSync(
    join(dir, "Contents/Info.plist"),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>openbot-desktop</string></dict></plist>\n',
  );
  machO(join(dir, "Contents/MacOS/openbot-desktop"), arch);
  machO(join(dir, "Contents/Resources/cli-bundle/runtime/node"), arch);
  mkdirSync(join(dir, "Contents/Resources/cli-bundle/cli"), {
    recursive: true,
  });
  writeFileSync(join(dir, "Contents/Resources/cli-bundle/cli/index.js"), "");
  for (const [path, archs] of Object.entries(extra)) {
    machO(join(dir, "Contents/Resources/cli-bundle/cli", path), ...archs);
  }
  return dir;
}

function verify(appPath: string, arch: string) {
  const result = Bun.spawnSync(["bash", script, appPath, arch], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

test.skipIf(!onMac)(
  "an Intel app whose every Mach-O is x86_64 passes, and lists each one",
  () => {
    const result = verify(
      app("x86_64", { "node_modules/a/build/a.node": ["x86_64"] }),
      "x86_64",
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "x86_64         Contents/MacOS/openbot-desktop",
    );
    expect(result.out).toContain(
      "x86_64         Contents/Resources/cli-bundle/runtime/node",
    );
    expect(result.out).toContain("3 of the 3 Mach-O files");
  },
);

// What a step that quietly used the runner's architecture leaves behind: npm picking a native module
// for the Apple silicon machine it ran on.
test.skipIf(!onMac)(
  "an Intel app with an Apple silicon native module fails, naming it",
  () => {
    const result = verify(
      app("x86_64", { "node_modules/a/build/a.node": ["arm64"] }),
      "x86_64",
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "Not built for x86_64: Contents/Resources/cli-bundle/cli/node_modules/a/build/a.node (arm64)",
    );
  },
);

test.skipIf(!onMac)(
  "an app built for the runner instead of its target fails on its own executable",
  () => {
    const result = verify(app("arm64"), "x86_64");
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "Not built for x86_64: Contents/MacOS/openbot-desktop (arm64)",
    );
    expect(result.out).toContain(
      "Not built for x86_64: Contents/Resources/cli-bundle/runtime/node (arm64)",
    );
  },
);

test.skipIf(!onMac)(
  "a universal file carries both, and passes either way",
  () => {
    const universal = { "node_modules/a/a.node": ["x86_64", "arm64"] };
    expect(verify(app("x86_64", universal), "x86_64").code).toBe(0);
    expect(verify(app("arm64", universal), "arm64").code).toBe(0);
  },
);

// @azure/msal-node-runtime ships dist/macos/arm64 and dist/macos/x64 in one package and picks one at
// run time, so every Mac installer carries the other architecture's copy beside its own.
test.skipIf(!onMac)(
  "another architecture's copy beside this one's twin passes",
  () => {
    const twins = {
      "node_modules/m/dist/macos/arm64/m.node": ["arm64"],
      "node_modules/m/dist/macos/x64/m.node": ["x86_64"],
      "node_modules/p/prebuilds/darwin-arm64/p.node": ["arm64"],
      "node_modules/p/prebuilds/darwin-x64/p.node": ["x86_64"],
    };
    const intel = verify(app("x86_64", twins), "x86_64");
    expect(intel.code).toBe(0);
    expect(intel.out).toContain(
      "the other 2 are another architecture's copies",
    );
    expect(verify(app("arm64", twins), "arm64").code).toBe(0);
  },
);

test.skipIf(!onMac)(
  "another architecture's copy with no twin for this one fails",
  () => {
    const result = verify(
      app("x86_64", { "node_modules/m/dist/macos/arm64/m.node": ["arm64"] }),
      "x86_64",
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "node_modules/m/dist/macos/arm64/m.node (arm64)",
    );
  },
);

test.skipIf(!onMac)("an architecture it does not know is refused", () => {
  const result = verify(app("x86_64"), "x64");
  expect(result.code).toBe(1);
  expect(result.out).toContain("must be x86_64 or arm64");
});

// The 1Password helper is a resource, cross-built for Intel on the Apple silicon runner, so, like
// the CLI's native modules, it is held to the app's architecture.
test.skipIf(!onMac)(
  "an Intel app lists its 1Password helper, as x86_64",
  () => {
    const dir = app("x86_64");
    machO(join(dir, HELPER), "x86_64");
    const result = verify(dir, "x86_64");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(`x86_64         ${HELPER}`);
  },
);

test.skipIf(!onMac)(
  "an Intel app with an Apple silicon helper fails, naming it",
  () => {
    const dir = app("x86_64");
    machO(join(dir, HELPER), "arm64");
    const result = verify(dir, "x86_64");
    expect(result.code).toBe(1);
    expect(result.out).toContain(`Not built for x86_64: ${HELPER} (arm64)`);
  },
);

/** An app of `arch` whose helper is the compiled stand-in for `arch`. */
function appWithStandInHelper(arch: string) {
  const dir = app(arch);
  mkdirSync(dirname(join(dir, HELPER)), { recursive: true });
  copyFileSync(compiled.get(`hello-${arch}`) as string, join(dir, HELPER));
  return dir;
}

/** How long a run of the check may take before it is killed. Shorter than a stand-in's 60 s hang. */
const OUTER_BOUND_MS = 20_000;
/** Each test that runs the check gets past its outer bound, so a killed run fails on its result. */
const TEST_TIMEOUT_MS = 30_000;

/** verify-mac-arch.sh with ROSETTA_CHECK=1 and `env` added. */
function verifyStarting(
  dir: string,
  arch: string,
  env: Record<string, string> = {},
) {
  const result = Bun.spawnSync(["bash", script, dir, arch], {
    env: { ...process.env, ROSETTA_CHECK: "1", ...env },
    stdout: "pipe",
    stderr: "pipe",
    // An outer bound, so a check that does not stop its helper fails the test instead of hanging it.
    // The stand-ins that never answer sleep 60 s, past this bound, so a check that waited for one
    // is killed here and has no exit code: the tests below need exit code 1 and the "within N s"
    // line, which the check prints only when its own alarm ended the wait.
    timeout: OUTER_BOUND_MS,
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

// Shows only that the Intel helper starts and answers. That it lists and resolves through 1Password
// must be checked on a real Intel Mac before release.
test.skipIf(!rosetta)(
  "with ROSETTA_CHECK=1 the Intel helper is started under Rosetta and answers hello",
  () => {
    const result = verifyStarting(appWithStandInHelper("x86_64"), "x86_64");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(
      'The bundled 1Password helper runs as x86_64 under Rosetta and answered hello: {"ok":{"protocol":1,"sdk":"stand-in"}}',
    );
  },
);

// The Apple silicon helper is the one the scripts build and sign for the runner itself, so it is
// started natively: a helper the hardened runtime kills at launch fails here, not on a person's Mac.
test.skipIf(!appleSilicon)(
  "with ROSETTA_CHECK=1 the Apple silicon helper is started natively and answers hello",
  () => {
    const result = verifyStarting(appWithStandInHelper("arm64"), "arm64");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(
      'The bundled 1Password helper runs as arm64 natively and answered hello: {"ok":{"protocol":1,"sdk":"stand-in"}}',
    );
  },
);

test.skipIf(!appleSilicon)(
  "a native helper that fails at start fails the check, with what it said",
  () => {
    const result = verifyStarting(appWithStandInHelper("arm64"), "arm64", {
      STAND_IN: "refuse",
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello natively: nothing (it said: stand-in: refused to start)",
    );
  },
);

test.skipIf(!appleSilicon)(
  "a native helper that never answers is stopped, and fails the check",
  () => {
    const result = verifyStarting(appWithStandInHelper("arm64"), "arm64", {
      STAND_IN: "hang",
      HELPER_START_SECONDS: "1",
    });
    // Exit 1 with "within 1 s" is the check's alarm ending the wait. A check that waited out the
    // 60 s stand-in would be killed at the outer bound instead, with no exit code.
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello natively within 1 s: nothing",
    );
  },
  TEST_TIMEOUT_MS,
);

test.skipIf(!appleSilicon)(
  "a native helper that never answers and ignores SIGALRM is killed, and fails the check",
  () => {
    const result = verifyStarting(appWithStandInHelper("arm64"), "arm64", {
      STAND_IN: "deaf",
      HELPER_START_SECONDS: "1",
    });
    // An alarm alone leaves the deaf stand-in holding the answer pipe for 60 s, so the run is
    // killed at the outer bound with no exit code. Exit 1 here means the check killed it.
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello natively within 1 s: nothing",
    );
  },
  TEST_TIMEOUT_MS,
);

// The real helper is a Go program, and Go ignores SIGALRM, so this is the case the bound is for.
test.skipIf(!appleSilicon || !go)(
  "a native Go helper that never answers is stopped, and fails the check",
  () => {
    const dir = app("arm64");
    mkdirSync(dirname(join(dir, HELPER)), { recursive: true });
    copyFileSync(compiled.get("silent-go") as string, join(dir, HELPER));
    const result = Bun.spawnSync(["bash", script, dir, "arm64"], {
      // Timed on purpose: the helper never answers, so its start limit running out is what this tests.
      env: { ...process.env, ROSETTA_CHECK: "1", HELPER_START_SECONDS: "2" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: OUTER_BOUND_MS,
    });
    const out = result.stdout.toString() + result.stderr.toString();
    // The Go stand-in sleeps 60 s and ignores SIGALRM: a check that did not kill it would be killed
    // at the outer bound, with no exit code.
    expect(result.exitCode, out).toBe(1);
    expect(out).toContain(
      "The bundled 1Password helper did not answer hello natively within 2 s: nothing",
    );
  },
  30_000,
);

test.skipIf(!appleSilicon)(
  "without ROSETTA_CHECK the helper is not started",
  () => {
    const result = verify(appWithStandInHelper("arm64"), "arm64");
    expect(result.code, result.out).toBe(0);
    expect(result.out).not.toContain("answered hello");
  },
);

/**
 * The Rosetta check with `arch` replaced by a stand-in, so it runs on a Mac without Rosetta too.
 * The stand-in says Rosetta is there unless NO_ROSETTA is set. For the helper it answers ANSWER, but
 * only to a request that is exactly `{"op":"hello"}`; STAND_IN=hang and STAND_IN=refuse act as the
 * compiled stand-in does.
 */
function rosettaCheck(env: Record<string, string>) {
  const bin = temp();
  writeFileSync(
    join(bin, "arch"),
    `#!/bin/bash
shift
case "$1" in
  /usr/bin/true) [ -z "$NO_ROSETTA" ] ;;
  */openbot-1password)
    case "$STAND_IN" in
      hang) exec sleep 60 ;;
      refuse) echo "stand-in: refused to start" >&2; exit 1 ;;
    esac
    IFS= read -r line
    if [ "$line" = '{"op":"hello"}' ]; then
      printf '%s\\n' "$ANSWER"
    else
      printf '%s\\n' '{"error":{"kind":"bad_request"}}'
    fi
    ;;
  *) exit 0 ;;
esac
`,
    { mode: 0o755 },
  );
  const dir = app("x86_64");
  // No Node to start, so only the helper goes through the stand-in.
  rmSync(join(dir, "Contents/Resources/cli-bundle/runtime/node"));
  machO(join(dir, HELPER), "x86_64");
  return verifyStarting(dir, "x86_64", {
    PATH: `${bin}:${process.env.PATH}`,
    ...env,
  });
}

test.skipIf(!appleSilicon)(
  "the Rosetta check passes a helper that answers hello",
  () => {
    const result = rosettaCheck({ ANSWER: '{"ok":{"protocol":1,"sdk":"x"}}' });
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(
      'The bundled 1Password helper runs as x86_64 under Rosetta and answered hello: {"ok":{"protocol":1,"sdk":"x"}}',
    );
  },
);

test.skipIf(!appleSilicon)(
  "the Rosetta check fails a helper that does not answer hello",
  () => {
    const result = rosettaCheck({ ANSWER: '{"error":{"kind":"bad_request"}}' });
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello under Rosetta",
    );
  },
);

// The app speaks protocol 1 (protocol::PROTOCOL in src-tauri/src/onepassword/protocol.rs). A helper
// that answers hello with another protocol would be refused by the app, so the check refuses it.
test.skipIf(!appleSilicon)(
  "the Rosetta check fails a helper that answers hello with another protocol",
  () => {
    for (const answer of [
      '{"ok":{"protocol":99,"sdk":"x"}}',
      '{"ok":{"protocol":10,"sdk":"x"}}',
      '{"ok":{"protocol":"1","sdk":"x"}}',
      '{"ok":{"protocol":1',
    ]) {
      const result = rosettaCheck({ ANSWER: answer });
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain(
        `The bundled 1Password helper did not answer hello with protocol 1 under Rosetta: ${answer}`,
      );
    }
  },
);

test.skipIf(!appleSilicon)(
  "the Rosetta check fails a helper that answers nothing, with what it said",
  () => {
    const result = rosettaCheck({ STAND_IN: "refuse" });
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello under Rosetta: nothing (it said: stand-in: refused to start)",
    );
  },
);

test.skipIf(!appleSilicon)(
  "the Rosetta check stops a helper that never answers",
  () => {
    const result = rosettaCheck({
      STAND_IN: "hang",
      HELPER_START_SECONDS: "1",
    });
    // The stand-in sleeps 60 s; exit 1 with "within 1 s" is the check's alarm ending the wait.
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain(
      "The bundled 1Password helper did not answer hello under Rosetta within 1 s: nothing",
    );
  },
  TEST_TIMEOUT_MS,
);

test.skipIf(!appleSilicon)(
  "with ROSETTA_CHECK=1 and no Rosetta, the helper check warns that it did not run",
  () => {
    const result = rosettaCheck({ NO_ROSETTA: "1" });
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain(
      "::warning::Rosetta is not available here, so the bundled 1Password helper was not started.",
    );
  },
);
