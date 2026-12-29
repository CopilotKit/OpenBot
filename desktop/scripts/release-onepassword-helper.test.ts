/**
 * Signed Mac builds carry the 1Password helper, signed for notarization.
 *
 * Tauri signs the app's own binary, not its resources, and notarization refuses any Mach-O in the
 * app that is not Developer ID signed with the hardened runtime and a secure timestamp. The helper
 * is a resource (tauri.onepassword-helper.conf.json), so signed-build.ts signs it with
 * sign-onepassword-helper.sh before `tauri build` pins its digest, and the signing workflow checks
 * it with verify-onepassword-helper.sh. Its one entitlement turns off library validation, so the
 * hardened runtime lets it load 1Password's own library; the helper checks that library's Team ID
 * itself before loading it.
 *
 * The scripts run on stand-ins compiled here. This machine has no certificate, so the helpers are
 * signed ad hoc, and for the developer-id checks a stand-in `codesign` reports a Developer ID
 * signature.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { plan as helperPlan } from "./onepassword-helper";
import { HELPER_OVERLAY } from "./signed-build";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (344 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const repository = resolve(import.meta.dir, "..", "..");
const scripts = import.meta.dir;
const entitlements = join(
  repository,
  "desktop/src-tauri/onepassword-helper.entitlements.plist",
);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-onepassword-helper-"));
  directories.push(dir);
  return dir;
}

function run(command: string[]) {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

/** The text of the step called `name`, up to the next step. */
function step(text: string, name: string): string {
  const start = text.indexOf(`- name: ${name}\n`);
  expect(start, `no step "${name}"`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.search(/\n {6}- (name|uses):/);
  return next === -1 ? rest : rest.slice(0, next);
}

test("the helper overlay puts the helper's folder in the app's resources", () => {
  const overlay = JSON.parse(
    readFileSync(join(repository, "desktop", HELPER_OVERLAY), "utf8"),
  );
  expect(overlay).toEqual({
    bundle: { resources: { "onepassword-helper/": "onepassword-helper/" } },
  });
  // The folder it copies is the one onepassword-helper.ts builds into.
  expect(basename(resolve(helperPlan("darwin", "arm64").output, ".."))).toBe(
    "onepassword-helper",
  );
});

test("the helper's entitlements are exactly disable-library-validation", () => {
  // plutil is a Mac tool: spawning it elsewhere throws, so other systems check only the text.
  if (process.platform === "darwin") {
    const json = run(["plutil", "-convert", "json", "-o", "-", entitlements]);
    expect(json.code, json.output).toBe(0);
    expect(JSON.parse(json.output)).toEqual({
      "com.apple.security.cs.disable-library-validation": true,
    });
  }
  const text = readFileSync(entitlements, "utf8");
  expect(text.match(/<key>/g)).toHaveLength(1);
  expect(text).toContain(
    "<key>com.apple.security.cs.disable-library-validation</key>",
  );
});

test("the signed Mac build checks the helper it carries", () => {
  const text = readFileSync(
    join(repository, ".github/workflows/desktop-macos-signing.yml"),
    "utf8",
  );
  const verify = step(
    text,
    "Verify the signature, Gatekeeper and the notarization ticket",
  );
  expect(verify).toContain(
    'desktop/scripts/verify-onepassword-helper.sh "$app" developer-id',
  );
});

// Signed Windows builds: signed-build.ts signs the helper with sign-windows.ps1, and the job checks
// the helper people install, taken out of the NSIS installer, as it checks the app.
test("the signed Windows build extracts, lists, verifies and keeps the helper it carries", () => {
  const text = readFileSync(
    join(repository, ".github/workflows/desktop-signing.yml"),
    "utf8",
  );
  const extract = step(text, "Extract signed app from NSIS installer");
  expect(extract).toContain(
    "& 7z e $installers[0].FullName '-odesktop/signed-app' '-r' '-y' 'openbot-1password.exe'",
  );
  expect(extract).toContain(
    "Test-Path -LiteralPath 'desktop/signed-app/openbot-1password.exe'",
  );
  const listing = step(
    text,
    "Verify the installer carries the Intelligence CLI",
  );
  expect(listing).toContain("'onepassword-helper\\openbot-1password.exe'");
  const verify = step(
    text,
    "Verify publisher, trust, and timestamp on every executable",
  );
  expect(verify).toContain(
    "-HelperPath desktop/signed-app/openbot-1password.exe",
  );
  const retain = step(text, "Retain verified binaries");
  expect(retain).toContain("desktop/signed-app/openbot-1password.exe");
});

test("the Windows signature check requires the helper and checks it like the app, but not its version", () => {
  const script = readFileSync(
    join(scripts, "verify-windows-signatures.ps1"),
    "utf8",
  );
  expect(script).toContain(
    '[string]$HelperPath = "$PSScriptRoot/../signed-app/openbot-1password.exe"',
  );
  expect(script).toContain("Test-Path -LiteralPath $HelperPath -PathType Leaf");
  expect(script).toContain("$helper = Get-Item -LiteralPath $HelperPath");
  expect(script).toContain(
    "foreach ($file in @($application, $helper, $installers[0]))",
  );
  // The app or installer passed as the helper would skip its own version check, so it is refused.
  expect(script).toContain("if ($helper.FullName -eq $other.FullName) {");
  // Exempt from the version check only: a Go binary carries no version resource.
  expect(script).toContain(
    "if ($ExpectedVersion -and $file.FullName -ne $helper.FullName -and (",
  );
});

test("the sign script signs hardened, with the entitlements, and ad hoc with no timestamp", () => {
  const script = readFileSync(
    join(scripts, "sign-onepassword-helper.sh"),
    "utf8",
  );
  expect(script).toContain(
    'codesign --force --sign "$identity" --options runtime "$timestamp"',
  );
  expect(script).toContain('--entitlements "$entitlements"');
  expect(script).toContain("timestamp=--timestamp=none");
});

/**
 * The sign script with `codesign` replaced by a stand-in that records each call, one argument per
 * line and a blank line after each call, so no certificate is needed.
 */
function signRecorded(
  helper: string,
  identity: string,
  withEntitlements: string,
) {
  const bin = temp();
  const log = join(bin, "calls");
  writeFileSync(
    join(bin, "codesign"),
    `#!/bin/bash\nprintf '%s\\n' "$@" >>"$CODESIGN_LOG"\necho >>"$CODESIGN_LOG"\n`,
    { mode: 0o755 },
  );
  writeFileSync(log, "");
  const result = Bun.spawnSync(
    [
      "bash",
      join(scripts, "sign-onepassword-helper.sh"),
      helper,
      identity,
      withEntitlements,
    ],
    {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CODESIGN_LOG: log,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const calls = readFileSync(log, "utf8")
    .split("\n\n")
    .filter(Boolean)
    .map((call) => call.split("\n").filter(Boolean));
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
    calls,
  };
}

const withBash = process.platform !== "win32";

test.if(withBash)(
  "the sign script signs a Developer ID with a secure timestamp, then checks the signature",
  () => {
    const helper = join(temp(), "openbot-1password");
    writeFileSync(helper, "stand-in");
    const identity = "Developer ID Application: Stand-in (TEAMID1234)";
    const signed = signRecorded(helper, identity, entitlements);
    expect(signed.code, signed.output).toBe(0);
    expect(signed.calls).toEqual([
      [
        "--force",
        "--sign",
        identity,
        "--options",
        "runtime",
        "--timestamp",
        "--entitlements",
        entitlements,
        helper,
      ],
      ["--verify", "--strict", helper],
    ]);
  },
);

test.if(withBash)("the sign script signs ad hoc with no timestamp", () => {
  const helper = join(temp(), "openbot-1password");
  writeFileSync(helper, "stand-in");
  const signed = signRecorded(helper, "-", entitlements);
  expect(signed.code, signed.output).toBe(0);
  expect(signed.calls[0]).toEqual([
    "--force",
    "--sign",
    "-",
    "--options",
    "runtime",
    "--timestamp=none",
    "--entitlements",
    entitlements,
    helper,
  ]);
});

test.if(withBash)(
  "the sign script refuses a missing helper or missing entitlements, and signs nothing",
  () => {
    const missing = join(temp(), "openbot-1password");
    const noHelper = signRecorded(missing, "-", entitlements);
    expect(noHelper.code).not.toBe(0);
    expect(noHelper.output).toContain(`No helper at ${missing}`);
    expect(noHelper.calls).toEqual([]);

    const helper = join(temp(), "openbot-1password");
    writeFileSync(helper, "stand-in");
    const gone = join(temp(), "entitlements.plist");
    const noEntitlements = signRecorded(helper, "-", gone);
    expect(noEntitlements.code).not.toBe(0);
    expect(noEntitlements.output).toContain(`No entitlements at ${gone}`);
    expect(noEntitlements.calls).toEqual([]);
  },
);

// A blank identity (a secret holding only a space or a newline) is no identity: codesign would look
// it up in the keychain and could sign with whatever matches. The script refuses it before codesign.
test.if(withBash)(
  "the sign script refuses an identity that is only whitespace, and signs nothing",
  () => {
    for (const blank of [" ", "\t", " \n "]) {
      const helper = join(temp(), "openbot-1password");
      writeFileSync(helper, "stand-in");
      const signed = signRecorded(helper, blank, entitlements);
      expect(signed.calls).toEqual([]);
      expect(signed.code).not.toBe(0);
      expect(signed.output).toContain("::error::The signing identity is blank");
    }
  },
);

const onMac = process.platform === "darwin";

/** A compiled stand-in for the helper, with no signature. */
function standInHelper(path: string) {
  const dir = temp();
  const source = join(dir, "main.c");
  writeFileSync(source, "int main(void) { return 0; }\n");
  const built = run(["cc", "-o", path, source]);
  expect(built.code, built.output).toBe(0);
  // The arm64 linker signs ad hoc on its own; a stand-in for an unsigned helper has none.
  run(["codesign", "--remove-signature", path]);
}

/**
 * A stand-in OpenBot.app, itself unsigned (see `signApp`), with an unsigned helper unless
 * `withHelper` is false.
 */
function standInApp(withHelper = true) {
  const app = join(temp(), "OpenBot.app");
  const macos = join(app, "Contents", "MacOS");
  mkdirSync(macos, { recursive: true });
  copyFileSync("/usr/bin/true", join(macos, "openbot-desktop"));
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>openbot-desktop</string><key>CFBundleIdentifier</key><string>ai.openbot.stand-in</string></dict></plist>\n',
  );
  const helper = join(
    app,
    "Contents",
    "Resources",
    "onepassword-helper",
    "openbot-1password",
  );
  if (withHelper) {
    mkdirSync(join(helper, ".."), { recursive: true });
    standInHelper(helper);
  }
  return { app, helper };
}

/** Signs the stand-in app itself ad hoc: a signature with no team. */
function signApp(app: string) {
  const signed = run(["codesign", "--force", "--sign", "-", app]);
  expect(signed.code, signed.output).toBe(0);
}

function verify(app: string, mode = "adhoc", env: Record<string, string> = {}) {
  const result = Bun.spawnSync(
    [join(scripts, "verify-onepassword-helper.sh"), app, mode],
    { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

/**
 * Stand-ins for `codesign` and `plutil` that run the real ones, except as these say:
 * - STUB_TEAM: `codesign -dv` reports a Developer ID Application signature of that team, with a
 *   secure timestamp. STUB_HELPER_TEAM gives the helper another team, and STUB_NO_TIMESTAMP drops
 *   the timestamp. This is the developer-id check with no certificate.
 * - STUB_ENTITLEMENTS_FAIL: `codesign -d --entitlements` fails.
 * - STUB_PLUTIL_FAIL: `plutil` fails.
 */
function stubbedTools() {
  const bin = temp();
  writeFileSync(
    join(bin, "codesign"),
    `#!/bin/bash
target="\${*: -1}"
if [ "$1" = -d ] && [ "$2" = --entitlements ] && [ -n "$STUB_ENTITLEMENTS_FAIL" ]; then
  echo "stand-in: cannot read the entitlements" >&2
  exit 1
fi
if [ "$1" = -dv ] && [ -n "$STUB_TEAM" ]; then
  out="$(/usr/bin/codesign "$@" 2>&1)" || { printf '%s\\n' "$out" >&2; exit 1; }
  team="$STUB_TEAM"
  case "$target" in */openbot-1password) team="\${STUB_HELPER_TEAM:-$STUB_TEAM}" ;; esac
  {
    grep -v -e '^Authority=' -e '^TeamIdentifier=' -e '^Timestamp=' <<<"$out"
    echo "Authority=Developer ID Application: Stand-in ($team)"
    echo "TeamIdentifier=$team"
    [ -n "$STUB_NO_TIMESTAMP" ] || echo "Timestamp=Nov 25, 2026 at 1:00:00 AM"
  } >&2
  exit 0
fi
exec /usr/bin/codesign "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "plutil"),
    `#!/bin/bash
if [ -n "$STUB_PLUTIL_FAIL" ]; then
  echo "stand-in: cannot parse the plist" >&2
  exit 1
fi
exec /usr/bin/plutil "$@"
`,
    { mode: 0o755 },
  );
  return { PATH: `${bin}:${process.env.PATH}` };
}

/** A stand-in app with its helper signed by the sign script, and the app signed ad hoc. */
function signedStandInApp() {
  const { app, helper } = standInApp();
  const signed = sign(helper);
  expect(signed.code, signed.output).toBe(0);
  signApp(app);
  return { app, helper };
}

function sign(helper: string, withEntitlements = entitlements) {
  return run([
    join(scripts, "sign-onepassword-helper.sh"),
    helper,
    "-",
    withEntitlements,
  ]);
}

/** An entitlements file holding `keys`, each true. */
function entitlementsWith(...keys: string[]) {
  const path = join(temp(), "entitlements.plist");
  writeFileSync(
    path,
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${keys.map((key) => `<key>${key}</key><true/>`).join("")}</dict></plist>\n`,
  );
  return path;
}

// A mistyped mode must not fall through to the weaker ad hoc checks and pass.
test.if(onMac)(
  "the check refuses a mode other than developer-id or adhoc",
  () => {
    const { app } = signedStandInApp();
    for (const mode of ["developer_id", "Developer-ID", "ad-hoc", ""]) {
      const checked = verify(app, mode);
      expect(checked.code, checked.output).not.toBe(0);
      expect(checked.output).not.toContain(
        "The app carries the 1Password helper",
      );
    }
    const named = verify(app, "developer_id");
    expect(named.output).toContain(
      "::error::The mode must be developer-id or adhoc, not developer_id.",
    );
  },
);

test.if(onMac)("an app with no helper fails the check", () => {
  const { app } = standInApp(false);
  const checked = verify(app);
  expect(checked.code).not.toBe(0);
  expect(checked.output).toContain("has no 1Password helper");
});

test.if(onMac)("an unsigned helper fails the check", () => {
  const { app } = standInApp();
  const checked = verify(app);
  expect(checked.code).not.toBe(0);
  expect(checked.output).toContain(
    "Contents/Resources/onepassword-helper/openbot-1password is not validly signed.",
  );
});

// The app spawns the helper, so a file that cannot run fails here, not on a person's Mac.
test.if(onMac)("a helper that is not executable fails the check", () => {
  const { app, helper } = signedStandInApp();
  chmodSync(helper, 0o644);
  const checked = verify(app);
  expect(checked.code).not.toBe(0);
  expect(checked.output).toContain("is missing or not executable");
});

// The app copies the helper's whole folder, so anything else in it would ship: another platform's
// helper from an earlier build in the same tree, or a .DS_Store.
test.if(onMac)(
  "a helper folder that holds anything besides the helper fails the check, naming it",
  () => {
    for (const stray of ["openbot-1password.exe", ".DS_Store"]) {
      const { app, helper } = signedStandInApp();
      writeFileSync(join(helper, "..", stray), "stray");
      const checked = verify(app);
      expect(checked.code).not.toBe(0);
      expect(checked.output).toContain(
        `Contents/Resources/onepassword-helper must hold only the helper, but it also holds: ${stray}`,
      );
    }
  },
);

test.if(onMac)(
  "a codesign or plutil failure on the entitlements is reported as such, not as none",
  () => {
    const { app } = signedStandInApp();
    const tools = stubbedTools();
    const codesign = verify(app, "adhoc", {
      ...tools,
      STUB_ENTITLEMENTS_FAIL: "1",
    });
    expect(codesign.code).not.toBe(0);
    expect(codesign.output).toContain(
      "codesign could not read the entitlements of Contents/Resources/onepassword-helper/openbot-1password: stand-in: cannot read the entitlements",
    );
    expect(codesign.output).not.toContain("entitlements are: none");
    const plutil = verify(app, "adhoc", { ...tools, STUB_PLUTIL_FAIL: "1" });
    expect(plutil.code).not.toBe(0);
    expect(plutil.output).toContain(
      "plutil could not read the entitlements of Contents/Resources/onepassword-helper/openbot-1password: stand-in: cannot parse the plist",
    );
    expect(plutil.output).not.toContain("entitlements are: none");
  },
);

// developer-id mode, as the Mac signing workflow runs it. The stand-in codesign reports a Developer
// ID signature, since this machine has no certificate.
test.if(onMac)(
  "developer-id passes a helper signed with the app's own team and a secure timestamp",
  () => {
    const { app } = signedStandInApp();
    const checked = verify(app, "developer-id", {
      ...stubbedTools(),
      STUB_TEAM: "TEAMID1234",
    });
    expect(checked.code, checked.output).toBe(0);
    expect(checked.output).toContain("The app carries the 1Password helper");
  },
);

test.if(onMac)(
  "developer-id fails a helper signed by another team, or with no secure timestamp",
  () => {
    const { app } = signedStandInApp();
    const tools = stubbedTools();
    const otherTeam = verify(app, "developer-id", {
      ...tools,
      STUB_TEAM: "TEAMID1234",
      STUB_HELPER_TEAM: "OTHERTEAM9",
    });
    expect(otherTeam.code).not.toBe(0);
    expect(otherTeam.output).toContain(
      "is not signed with the app's own Developer ID (TEAMID1234).",
    );
    const noTimestamp = verify(app, "developer-id", {
      ...tools,
      STUB_TEAM: "TEAMID1234",
      STUB_NO_TIMESTAMP: "1",
    });
    expect(noTimestamp.code).not.toBe(0);
    expect(noTimestamp.output).toContain("has no secure timestamp.");
  },
);

test.if(onMac)(
  "developer-id fails an app with no team, and says why codesign could not read an unsigned one",
  () => {
    const { app } = signedStandInApp();
    const adHoc = verify(app, "developer-id");
    expect(adHoc.code).not.toBe(0);
    expect(adHoc.output).toContain("has no team to compare");

    // /usr/bin/true carries Apple's own signature, so this app's executable is a compiled one.
    const unsigned = standInApp();
    standInHelper(join(unsigned.app, "Contents", "MacOS", "openbot-desktop"));
    expect(sign(unsigned.helper).code).toBe(0);
    const checked = verify(unsigned.app, "developer-id");
    expect(checked.code).not.toBe(0);
    expect(checked.output).toContain(
      `codesign could not read the signature of ${unsigned.app}: ${unsigned.app}: code object is not signed at all`,
    );
  },
);

test.if(onMac)(
  "a helper the sign script signed passes, hardened, with its one entitlement",
  () => {
    const { app, helper } = standInApp();
    const signed = sign(helper);
    expect(signed.code, signed.output).toBe(0);
    const checked = verify(app);
    expect(checked.code, checked.output).toBe(0);
    expect(checked.output).toContain("The app carries the 1Password helper");
    const details = run(["codesign", "-dv", "--verbose=4", helper]);
    expect(details.output).toMatch(/flags=.*runtime/);
    const signedEntitlements = run([
      "codesign",
      "-d",
      "--entitlements",
      "-",
      "--xml",
      helper,
    ]);
    expect(signedEntitlements.output).toContain(
      "com.apple.security.cs.disable-library-validation",
    );
  },
);

test.if(onMac)(
  "a helper signed without the entitlement fails the check",
  () => {
    const { app, helper } = standInApp();
    expect(
      run([
        "codesign",
        "--force",
        "--sign",
        "-",
        "--options",
        "runtime",
        helper,
      ]).code,
    ).toBe(0);
    const checked = verify(app);
    expect(checked.code).not.toBe(0);
    expect(checked.output).toContain("disable-library-validation");
  },
);

test.if(onMac)(
  "a helper signed with allow-jit or get-task-allow beside it fails the check",
  () => {
    for (const extra of [
      "com.apple.security.cs.allow-jit",
      "com.apple.security.get-task-allow",
    ]) {
      const { app, helper } = standInApp();
      const signed = sign(
        helper,
        entitlementsWith(
          "com.apple.security.cs.disable-library-validation",
          extra,
        ),
      );
      expect(signed.code, signed.output).toBe(0);
      const checked = verify(app);
      expect(checked.code).not.toBe(0);
      // The dedicated line, not only the list of entitlements every refusal ends with.
      expect(checked.output).toContain(`requests ${extra}, which it must not.`);
    }
  },
);

test.if(onMac)(
  "a helper signed without the hardened runtime fails the check",
  () => {
    const { app, helper } = standInApp();
    expect(
      run([
        "codesign",
        "--force",
        "--sign",
        "-",
        "--entitlements",
        entitlements,
        helper,
      ]).code,
    ).toBe(0);
    const checked = verify(app);
    expect(checked.code).not.toBe(0);
    expect(checked.output).toContain("hardened runtime");
  },
);

// Unsigned builds: desktop-build.yml's app job (every pull request's installers, the internal build
// and the release candidate's) and local-build.sh. Each builds the helper before `tauri build`, so
// the overlay finds the folder it copies, and passes the overlay and OPENBOT_ONEPASSWORD_HELPER.
type WorkflowStep = {
  id?: string;
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  shell?: string;
  "working-directory"?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
};

function appSteps(): WorkflowStep[] {
  const text = readFileSync(
    join(repository, ".github/workflows/desktop-build.yml"),
    "utf8",
  );
  const parsed = Bun.YAML.parse(text) as {
    jobs: { app: { steps: WorkflowStep[] } };
  };
  return parsed.jobs.app.steps;
}

function stepIndex(steps: WorkflowStep[], name: string): number {
  const index = steps.findIndex((s) => s.name === name);
  expect(index, `no step "${name}"`).toBeGreaterThan(-1);
  return index;
}

/** The Go the CI app build uses for the helper: setup-go pinned to its commit, the exact release, no cache. */
const SETUP_GO = "actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5";
const ZIG_VERSION = "0.17.1";
const ZIG_SHA256 =
  "3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a";

test("the CI app build installs Go on every platform, pinned and uncached, before it builds the helper", () => {
  const steps = appSteps();
  const go = steps.findIndex((s) => s.uses?.startsWith("actions/setup-go@"));
  expect(go).toBeGreaterThan(-1);
  const step = steps[go] as WorkflowStep;
  expect(step.uses).toBe(SETUP_GO);
  expect(step.if).toBeUndefined();
  expect(String(step.with?.["go-version"])).toBe("1.26.11");
  expect(String(step.with?.cache)).toBe("false");
  expect(stepIndex(steps, "Build the 1Password helper")).toBeGreaterThan(go);
});

test("the CI Linux build installs Zig 0.17.1, checked against its SHA-256, before it builds the helper", () => {
  const steps = appSteps();
  const zig = stepIndex(steps, "Install Zig for the Linux helper");
  const step = steps[zig] as WorkflowStep;
  expect(step.if).toBe("matrix.platform == 'linux'");
  // Through .github/actions/cached-tool, which checks the SHA-256 on every run, from the cache or
  // the network, and puts the toolchain's folder on the PATH. Never cached for a release.
  expect(step.uses).toBe("$/.github/actions/cached-tool");
  expect(String(step.with?.version)).toBe(ZIG_VERSION);
  expect(step.with?.sha256).toBe(ZIG_SHA256);
  expect(step.with?.url).toBe(
    `https://ziglang.org/download/${ZIG_VERSION}/zig-x86_64-linux-${ZIG_VERSION}.tar.xz`,
  );
  expect(step.with?.extract).toBe(`zig-x86_64-linux-${ZIG_VERSION}`);
  expect(step.with?.cache).toBe(`$\{{ inputs.channel != 'release' }}`);
  expect(zig).toBeLessThan(stepIndex(steps, "Build the 1Password helper"));
  // No C compiler is installed for Windows: its helper is built without CGO. Every step that
  // installs one runs on Linux alone; a step with no `if` would run on Windows too.
  const compilers = steps.filter((s) =>
    /zig|mingw|llvm/i.test(`${s.uses ?? ""} ${s.run ?? ""}`),
  );
  expect(compilers.length).toBeGreaterThan(0);
  for (const s of compilers) {
    expect(s.if, s.name).toBe("matrix.platform == 'linux'");
  }
});

test("the CI app build builds the helper for its platform, signs it ad hoc on the Mac, and bundles it", () => {
  const steps = appSteps();
  const index = stepIndex(steps, "Build the 1Password helper");
  const helper = steps[index] as WorkflowStep;
  // "Build the installer" reads steps.helper.outputs.bundled: with another id it reads nothing, and
  // the installers silently leave the helper out.
  expect(helper.id).toBe("helper");
  expect(helper.if).toBeUndefined();
  const run = helper.run ?? "";
  expect(run).toContain(
    "bun desktop/scripts/onepassword-helper.ts darwin arm64",
  );
  expect(run).toContain("bun desktop/scripts/onepassword-helper.ts win32 x64");
  expect(run).toContain("bun desktop/scripts/onepassword-helper.ts linux x64");
  expect(run).toContain(
    "bash desktop/scripts/sign-onepassword-helper.sh desktop/src-tauri/onepassword-helper/openbot-1password - desktop/src-tauri/onepassword-helper.entitlements.plist",
  );
  // A tree from before the helper existed has no overlay, and builds without it.
  expect(run).toContain(`test -f desktop/${HELPER_OVERLAY}`);
  expect(run).toContain('echo "bundled=true" >> "$GITHUB_OUTPUT"');

  const build = steps[stepIndex(steps, "Build the installer")] as WorkflowStep;
  expect(stepIndex(steps, "Build the installer")).toBeGreaterThan(index);
  expect(build.env?.BUNDLED_HELPER).toBe(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    "${{ steps.helper.outputs.bundled }}",
  );
  expect(build.run).toContain(`args+=(--config ${HELPER_OVERLAY})`);
  expect(build.run).toContain("export OPENBOT_ONEPASSWORD_HELPER=1");

  // The Mac installer is checked for the helper it carries, as built: there, executable, alone in
  // its folder, signed hardened ad hoc with only its one entitlement. Not merely that it exists.
  const verify = steps[
    stepIndex(steps, "Verify packaged Mac version and ad-hoc signature")
  ] as WorkflowStep;
  expect(verify.run).toContain(
    'if [ "$BUNDLED_HELPER" = "true" ]; then\n  bash desktop/scripts/verify-onepassword-helper.sh "$mount/OpenBot.app" adhoc\nfi',
  );
});

// The helper's own Go tests, on the Mac app build: the library check is darwin and cgo only, and
// signs its test libraries with codesign. CGO_ENABLED is set, so they cannot be compiled out.
test("the CI Mac app build vets and tests the helper's Go with cgo on", () => {
  const steps = appSteps();
  const tests = stepIndex(steps, "1Password helper tests");
  const step = steps[tests] as WorkflowStep;
  expect(step.if).toBe(
    "matrix.platform == 'macos' && hashFiles('desktop/onepassword-helper/go.mod') != ''",
  );
  expect(step["working-directory"]).toBe("desktop/onepassword-helper");
  expect(String(step.env?.CGO_ENABLED)).toBe("1");
  expect(step.run).toContain("go vet ./...");
  expect(step.run).toContain("go test ./...");
  const go = steps.findIndex((s) => s.uses?.startsWith("actions/setup-go@"));
  expect(tests).toBeGreaterThan(go);
});

test("local-build.sh builds, signs ad hoc and bundles the helper, and checks the app carries it", () => {
  const script = readFileSync(join(scripts, "local-build.sh"), "utf8");
  expect(script).toContain(
    "bun desktop/scripts/onepassword-helper.ts darwin arm64",
  );
  expect(script).toContain(
    "bash desktop/scripts/sign-onepassword-helper.sh desktop/src-tauri/onepassword-helper/openbot-1password - desktop/src-tauri/onepassword-helper.entitlements.plist",
  );
  expect(script).toContain("OPENBOT_ONEPASSWORD_HELPER=1");
  expect(script).toContain(`--config ${HELPER_OVERLAY}`);
  expect(script).toContain(
    '[ -x "$APP/Contents/Resources/onepassword-helper/openbot-1password" ] || die',
  );
  // go is needed now, and is checked for with the other tools.
  expect(script).toMatch(/for tool in [^\n]*\bgo\b/);
  // Built, then signed, before the app build, which pins its digest: signing rewrites the file.
  const built = script.indexOf("onepassword-helper.ts darwin arm64");
  const signed = script.indexOf("sign-onepassword-helper.sh");
  expect(built).toBeGreaterThan(-1);
  expect(signed).toBeGreaterThan(built);
  expect(signed).toBeLessThan(script.indexOf('stage "app build"'));
});
