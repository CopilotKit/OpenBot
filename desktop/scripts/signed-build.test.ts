import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  buildCommand,
  buildEnv,
  CLI_OVERLAY,
  HELPER_OVERLAY,
  PINNED_OVERLAY,
  planSignedBuild,
  prepareNativeMacStage,
  prepareNativeWindowsStage,
  type Runner,
  rustTarget,
  signingFromEnv,
} from "./signed-build";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (3 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const real = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");

/**
 * A desktop/ folder with the real signing overlays and a build record, and, when asked, the
 * bundled CLI's and the 1Password helper's overlays.
 */
function desktop(
  record: Record<string, unknown>,
  cliOverlay = false,
  helperOverlay = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "signed-build-"));
  temps.push(dir);
  mkdirSync(join(dir, "src-tauri"));
  for (const overlay of [
    "src-tauri/tauri.macos-signing.conf.json",
    "src-tauri/tauri.windows-signing.conf.json",
  ]) {
    writeFileSync(join(dir, overlay), real(overlay));
  }
  if (cliOverlay) writeFileSync(join(dir, CLI_OVERLAY), "{}\n");
  if (helperOverlay) writeFileSync(join(dir, HELPER_OVERLAY), "{}\n");
  writeFileSync(
    join(dir, "build-version.json"),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  return dir;
}

const stable = {
  version: "0.3.0",
  releaseVersion: "0.3.0",
  sourceSha: SHA,
  channel: "release",
};
const candidate = {
  version: "0.3.0-rc.1",
  releaseVersion: "0.3.0-rc.1",
  sourceSha: SHA,
  channel: "release",
};

const nativeMac = process.platform === "darwin" && process.arch === "arm64";
const specEnv = "OPENBOT_NATIVE_MAC_STAGE_SPEC";
const specPinEnv = "OPENBOT_NATIVE_MAC_STAGE_SPEC_SHA256";
const nativeFlag = "OPENBOT_BUNDLED_NATIVE_VNEXT";
const sha256 = (bytes: string | Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * Runs the real stage script, then, for `fault`, changes what it left the way a broken or raced
 * producer would. The checks it runs first fail the stage when the script is given anything but
 * the bare PATH, so the build's environment never reaches it.
 */
function stageWrapper(fault: string) {
  return `abort "unexpected stage environment" unless ENV["PATH"] == "/usr/bin:/bin" && !ENV.key?("OPENBOT_STAGE_CANARY")
FAULT = ${JSON.stringify(fault)}
Dir.mkdir("src-tauri/native-vnext") if FAULT == "stage-appears"
load File.join(__dir__, "stage-native-guest-pilot.real.rb")
pair = File.join(ARGV[4], "paired")
thin = File.join(pair, "thin", "embedded-postgres")
receipt_path = File.join(pair, "receipt.json")
receipt = JSON.parse(File.read(receipt_path))
case FAULT
when "receipt-policy" then receipt["policy_sha256"] = "0" * 64
when "receipt-bundled" then receipt["bundled_manifest_sha256"] = "0" * 64
when "receipt-target" then receipt["target"] = "x86_64-apple-darwin"
when "receipt-provider" then receipt["provider"] = "external-postgres"
when "thin-policy" then File.write(File.join(thin, "computer-vm/guest-delivery.json"), "{}\\n")
when "thin-manifest" then File.write(File.join(thin, "manifest.json"), File.read(File.join(thin, "manifest.json")) + " ")
when "thin-guest" then File.write(File.join(thin, "computer-vm/base.qcow2"), "guest\\n")
end
File.write(receipt_path, JSON.generate(receipt))
`;
}

/** A real packaged policy, written by publish-native-guest.rb with a throwaway Ed25519 key. */
const policyFixture = join(
  import.meta.dir,
  "fixtures",
  "native-guest-policy.json",
);

function nativeFixture(fault = "none") {
  const dir = realpathSync(desktop(stable));
  const input = join(dir, "inputs");
  const spec = join(input, "stage-spec.json");
  const policy = readFileSync(policyFixture, "utf8");
  const guest = "computer-vm/base.qcow2";
  const programs = [
    "computer-vm/bin/qemu-system-aarch64",
    "computer-vm/bin/qemu-img",
    "database/bin/postgres",
    "intelligence/bin/intelligence-api",
    "openbot/bin/openbot",
  ];
  const data = [
    guest,
    "computer-vm/share/edk2-aarch64-code.fd",
    "computer-vm/share/edk2-arm-vars.fd",
  ];
  mkdirSync(input, { mode: 0o700 });
  mkdirSync(join(dir, "scripts"));
  copyFileSync(
    join(import.meta.dir, "stage-native-guest-pilot.rb"),
    join(dir, "scripts", "stage-native-guest-pilot.real.rb"),
  );
  writeFileSync(
    join(dir, "scripts", "stage-native-guest-pilot.rb"),
    stageWrapper(fault),
  );
  const resources = join(input, "embedded-postgres");
  const files = Object.fromEntries(
    [...programs, ...data].map((name) => {
      const path = join(resources, name);
      const bytes = `fixture bytes for ${name}\n`;
      const executable = programs.includes(name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes, { mode: executable ? 0o755 : 0o644 });
      return [name, { sha256: sha256(bytes), executable }];
    }),
  );
  const manifest = JSON.stringify({
    version: 1,
    target: "aarch64-apple-darwin",
    provider: "embedded-postgres",
    intelligence_commit: SHA,
    files,
  });
  writeFileSync(join(resources, "manifest.json"), manifest);
  writeFileSync(join(input, "guest-policy.json"), policy);
  const makeEnv = (overrides: Record<string, unknown> = {}) => {
    const record = JSON.stringify({
      version: 1,
      target: "aarch64-apple-darwin",
      source_sha: SHA,
      review_sha256: "b".repeat(64),
      bundled_resources: "embedded-postgres",
      bundled_manifest_sha256: sha256(manifest),
      policy_file: "guest-policy.json",
      policy_sha256: sha256(policy),
      ...overrides,
    });
    writeFileSync(spec, record, { mode: 0o600 });
    return { [specEnv]: spec, [specPinEnv]: sha256(record) };
  };
  return { dir, input, spec, policy, guest, makeEnv };
}

/**
 * A runner standing in for gh and every script planSignedBuild runs (cli-bundle.ts,
 * onepassword-helper.ts and the sign scripts). `manifest` is the release's asset. A command whose
 * text contains a key of `failing` exits 1 with that key's value as its stderr.
 */
function fakeRun(
  manifest?: Record<string, unknown>,
  failing: Record<string, string> = {},
) {
  const calls: string[][] = [];
  const run: Runner = (cmd) => {
    calls.push(cmd);
    for (const [part, stderr] of Object.entries(failing)) {
      if (cmd.join(" ").includes(part)) return { code: 1, stdout: "", stderr };
    }
    if (cmd[0] === "gh") {
      if (!manifest)
        return { code: 1, stdout: "", stderr: "release not found" };
      const dir = cmd[cmd.indexOf("--dir") + 1] as string;
      writeFileSync(
        join(dir, "container-images.json"),
        JSON.stringify(manifest),
      );
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}

function plan(
  dir: string,
  run: Runner,
  platform: "darwin" | "win32" = "darwin",
  nativeMac = false,
) {
  return planSignedBuild({
    desktop: dir,
    platform,
    arch: platform === "darwin" ? "arm64" : "x64",
    overlay:
      platform === "darwin"
        ? "src-tauri/tauri.macos-signing.conf.json"
        : "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    nativeMac,
  });
}

test("a stable release is signed unpinned, with the updater, from the signing overlay as it is", () => {
  const dir = desktop(stable);
  const { run, calls } = fakeRun();
  const result = plan(dir, run);
  expect(result.pinned).toBeNull();
  expect(result.updater).toBe(true);
  expect(result.configs).toEqual([
    "src-tauri/tauri.macos-signing.conf.json",
    "src-tauri/tauri.build-version.conf.json",
  ]);
  expect(result.env).toEqual({});
  expect(result.unset).toEqual([]);
  expect(calls).toEqual([]);
});

test("an inherited native mode flag cannot select a native signed build", () => {
  const dir = desktop(stable);
  const { run } = fakeRun();
  const env = {
    PATH: "/bin",
    [nativeFlag]: "1",
    [specEnv]: "",
    [specPinEnv]: "",
  };
  expect(prepareNativeMacStage(dir, "darwin", "arm64", env)).toBeUndefined();
  expect(buildEnv(env, plan(dir, run))).toEqual({ PATH: "/bin" });
});

test("the approved native Mac stage uses its own identifier with the stock updater disabled", () => {
  const dir = desktop(stable);
  const { run, calls } = fakeRun();
  const result = plan(dir, run, "darwin", true);
  expect(result.pinned).toBeNull();
  expect(result.updater).toBe(false);
  expect(result.configs[0]).toBe(PINNED_OVERLAY);
  expect(result.configs.slice(-2)).toEqual([
    "src-tauri/tauri.native-vnext-macos.conf.json",
    JSON.stringify({
      identifier: "ai.copilotkit.openbot.desktop.native.embedded-postgres",
    }),
  ]);
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  expect(overlay.plugins).toBeUndefined();
  expect(overlay.bundle.createUpdaterArtifacts).toBeUndefined();
  expect(
    buildEnv(
      {
        PATH: "/bin",
        TAURI_SIGNING_PRIVATE_KEY: "fixture",
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "fixture",
      },
      result,
    ),
  ).toEqual({ PATH: "/bin", [nativeFlag]: "1" });
  expect(calls).toEqual([]);
});

test("a half-configured native stage and wrong architecture are rejected before build planning", () => {
  const dir = desktop(stable);
  expect(() =>
    prepareNativeMacStage(dir, "darwin", "arm64", {
      [specEnv]: "/does-not-exist",
    }),
  ).toThrow(/needs both/);
  expect(() =>
    prepareNativeMacStage(dir, "darwin", "arm64", {
      [specEnv]: "/does-not-exist",
      [specPinEnv]: "bad-pin",
    }),
  ).toThrow(/needs both/);
  expect(() =>
    prepareNativeMacStage(dir, "darwin", "x64", {
      [specEnv]: "/does-not-exist",
      [specPinEnv]: "a".repeat(64),
    }),
  ).toThrow(/Apple Silicon/);
  expect(() =>
    prepareNativeMacStage(dir, "win32", "x64", {
      [specEnv]: "/does-not-exist",
      [specPinEnv]: "a".repeat(64),
    }),
  ).toThrow(/Apple Silicon/);
});

test.skipIf(!nativeMac)(
  "the real stage producer installs only verified thin resources and cleans them up",
  () => {
    const { dir, policy, guest, makeEnv } = nativeFixture();
    const root = join(dir, "src-tauri", "native-vnext");
    const spec = makeEnv();
    process.env.OPENBOT_STAGE_CANARY = "the build's environment";
    let staged: ReturnType<typeof prepareNativeMacStage>;
    try {
      staged = prepareNativeMacStage(dir, "darwin", "arm64", spec);
    } finally {
      delete process.env.OPENBOT_STAGE_CANARY;
    }
    const target = join(dir, "src-tauri", "target");
    try {
      const manifest = readFileSync(join(root, "manifest.json"));
      expect(staged?.manifestPin).toBe(sha256(manifest));
      expect(
        readFileSync(join(root, "computer-vm/guest-delivery.json"), "utf8"),
      ).toBe(policy);
      expect(existsSync(join(root, guest))).toBe(false);
      expect(readdirSync(target).sort()).toEqual([".native-vnext-stage-lock"]);
    } finally {
      staged?.cleanup();
    }
    expect(existsSync(root)).toBe(false);
    expect(readdirSync(target)).toEqual([]);
  },
);

test.skipIf(!nativeMac)(
  "a resource stage replaced during the build is left alone and fails the cleanup",
  () => {
    const { dir, makeEnv } = nativeFixture();
    const root = join(dir, "src-tauri", "native-vnext");
    const staged = prepareNativeMacStage(dir, "darwin", "arm64", makeEnv());
    renameSync(root, `${root}.moved`);
    mkdirSync(root);
    writeFileSync(join(root, "owner-sentinel"), "replacement");
    expect(() => staged?.cleanup()).toThrow(/changed during the build/);
    expect(readFileSync(join(root, "owner-sentinel"), "utf8")).toBe(
      "replacement",
    );
    expect(readdirSync(join(dir, "src-tauri", "target"))).toEqual([]);
  },
);

test.skipIf(!nativeMac)(
  "a stage receipt or thin tree that disagrees with the approved inputs is refused and removed",
  () => {
    for (const fault of [
      "receipt-policy",
      "receipt-bundled",
      "receipt-target",
      "receipt-provider",
      "thin-policy",
      "thin-manifest",
      "thin-guest",
    ]) {
      const { dir, makeEnv } = nativeFixture(fault);
      expect(() =>
        prepareNativeMacStage(dir, "darwin", "arm64", makeEnv()),
      ).toThrow(/receipt does not match the thin resources/);
      expect(existsSync(join(dir, "src-tauri", "native-vnext"))).toBe(false);
      expect(readdirSync(join(dir, "src-tauri", "target"))).toEqual([]);
    }
  },
);

test.skipIf(!nativeMac)(
  "a resource stage that appears while the guest is staged is not replaced",
  () => {
    const { dir, makeEnv } = nativeFixture("stage-appears");
    const root = join(dir, "src-tauri", "native-vnext");
    expect(() =>
      prepareNativeMacStage(dir, "darwin", "arm64", makeEnv()),
    ).toThrow(/already exists/);
    expect(readdirSync(root)).toEqual([]);
    expect(readdirSync(join(dir, "src-tauri", "target"))).toEqual([]);
  },
);

test.skipIf(!nativeMac)(
  "a stage spec that is malformed or readable by others is refused before staging",
  () => {
    const { dir, spec, makeEnv } = nativeFixture();
    for (const overrides of [
      { extra: true },
      { version: 2 },
      { source_sha: "A".repeat(40) },
      { source_sha: "a".repeat(39) },
      { review_sha256: "B".repeat(64) },
      { review_sha256: "b".repeat(63) },
    ]) {
      expect(() =>
        prepareNativeMacStage(dir, "darwin", "arm64", makeEnv(overrides)),
      ).toThrow(/Invalid native Mac stage spec/);
    }
    const env = makeEnv();
    chmodSync(spec, 0o640);
    expect(() => prepareNativeMacStage(dir, "darwin", "arm64", env)).toThrow(
      /must be private and owned by this user/,
    );
    chmodSync(spec, 0o600);
    expect(existsSync(join(dir, "src-tauri", "native-vnext"))).toBe(false);
  },
);

test("the approved native Windows stage names its target and identifier, with no updater", () => {
  const dir = desktop(stable);
  const { run } = fakeRun();
  const result = planSignedBuild({
    desktop: dir,
    platform: "win32",
    arch: "x64",
    overlay: "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    nativeWindows: true,
  });
  expect(result.target).toBe("x86_64-pc-windows-msvc");
  expect(result.updater).toBe(false);
  expect(result.configs[0]).toBe(PINNED_OVERLAY);
  expect(result.configs.slice(-2)).toEqual([
    "src-tauri/tauri.native-vnext-windows.conf.json",
    JSON.stringify({
      identifier: "ai.copilotkit.openbot.desktop.native.embedded-postgres",
    }),
  ]);
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  expect(overlay.plugins).toBeUndefined();
  expect(
    buildEnv(
      {
        PATH: "/bin",
        TAURI_SIGNING_PRIVATE_KEY: "fixture",
        OPENBOT_NATIVE_WINDOWS_STAGE_SPEC: "/spec",
        OPENBOT_NATIVE_WINDOWS_STAGE_SPEC_SHA256: "a".repeat(64),
      },
      result,
    ),
  ).toEqual({ PATH: "/bin", [nativeFlag]: "1" });
  expect(() =>
    prepareNativeWindowsStage(dir, "darwin", "arm64", {
      OPENBOT_NATIVE_WINDOWS_STAGE_SPEC: "/does-not-exist",
      OPENBOT_NATIVE_WINDOWS_STAGE_SPEC_SHA256: "a".repeat(64),
    }),
  ).toThrow(/Windows x64 build/);
});

test.skipIf(process.platform !== "darwin")(
  "the real stage producer stages a Windows thin bundle that never had a guest",
  () => {
    const dir = realpathSync(desktop(stable));
    const input = join(dir, "inputs");
    const resources = join(input, "embedded-postgres");
    const programs = [
      "computer-vm/bin/qemu-system-x86_64.exe",
      "computer-vm/bin/qemu-img.exe",
      "database/bin/postgres.exe",
      "intelligence/bin/intelligence-api.exe",
      "openbot/bin/openbot.exe",
      "intelligence/bin/psql.exe",
      "intelligence/bin/graphile-migrate.exe",
      "intelligence/bin/buffer-guard.exe",
      "intelligence/bin/learning-queue-migrate.exe",
      "openbot/bin/esbuild.exe",
    ];
    const data = [
      "computer-vm/share/edk2-x86_64-code.fd",
      "computer-vm/share/edk2-i386-vars.fd",
    ];
    mkdirSync(input, { mode: 0o700 });
    mkdirSync(join(dir, "scripts"));
    copyFileSync(
      join(import.meta.dir, "stage-native-guest-pilot.rb"),
      join(dir, "scripts", "stage-native-guest-pilot.rb"),
    );
    const files = Object.fromEntries(
      [...programs, ...data].map((name) => {
        const path = join(resources, name);
        const bytes = `fixture bytes for ${name}\n`;
        const executable = programs.includes(name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes, { mode: executable ? 0o755 : 0o644 });
        return [name, { sha256: sha256(bytes), executable }];
      }),
    );
    const manifest = JSON.stringify({
      version: 1,
      target: "x86_64-pc-windows-msvc",
      provider: "embedded-postgres",
      intelligence_commit: SHA,
      files,
    });
    writeFileSync(join(resources, "manifest.json"), manifest);
    const policy = '{"host_target":"x86_64-pc-windows-msvc"}\n';
    writeFileSync(join(input, "guest-delivery.json"), policy);
    const spec = join(input, "stage-spec.json");
    const record = JSON.stringify({
      version: 1,
      target: "x86_64-pc-windows-msvc",
      source_sha: SHA,
      review_sha256: "b".repeat(64),
      bundled_resources: "embedded-postgres",
      bundled_manifest_sha256: sha256(manifest),
      policy_file: "guest-delivery.json",
      policy_sha256: sha256(policy),
    });
    writeFileSync(spec, record, { mode: 0o600 });
    const root = join(dir, "src-tauri", "native-vnext");
    const staged = prepareNativeWindowsStage(dir, "win32", "x64", {
      OPENBOT_NATIVE_WINDOWS_STAGE_SPEC: spec,
      OPENBOT_NATIVE_WINDOWS_STAGE_SPEC_SHA256: sha256(record),
    });
    try {
      const thin = JSON.parse(
        readFileSync(join(root, "manifest.json"), "utf8"),
      );
      expect(thin.target).toBe("x86_64-pc-windows-msvc");
      expect(Object.keys(thin.files).sort()).toEqual(
        [...programs, ...data, "computer-vm/guest-delivery.json"].sort(),
      );
      expect(
        readFileSync(join(root, "computer-vm/guest-delivery.json"), "utf8"),
      ).toBe(policy);
      expect(existsSync(join(root, "computer-vm/base.qcow2"))).toBe(false);
    } finally {
      staged?.cleanup();
    }
    expect(existsSync(root)).toBe(false);
  },
);

test.skipIf(!nativeMac)(
  "native staging refuses unpinned, missing, linked and escaping inputs and preserves a stale stage",
  () => {
    const { dir, input, makeEnv } = nativeFixture();
    const root = join(dir, "src-tauri", "native-vnext");
    const spec = makeEnv();
    expect(() =>
      prepareNativeMacStage(dir, "darwin", "arm64", {
        ...spec,
        [specPinEnv]: "0".repeat(64),
      }),
    ).toThrow(/differs from its approved/);
    expect(() =>
      prepareNativeMacStage(
        dir,
        "darwin",
        "arm64",
        makeEnv({
          target: "x86_64-apple-darwin",
        }),
      ),
    ).toThrow(/Invalid native Mac stage spec/);
    expect(() =>
      prepareNativeMacStage(
        dir,
        "darwin",
        "arm64",
        makeEnv({
          policy_file: "../outside.json",
        }),
      ),
    ).toThrow(/inside the stage spec directory/);
    symlinkSync(
      join(input, "guest-policy.json"),
      join(input, "linked-policy.json"),
    );
    expect(() =>
      prepareNativeMacStage(
        dir,
        "darwin",
        "arm64",
        makeEnv({
          policy_file: "linked-policy.json",
        }),
      ),
    ).toThrow(/without symlinks/);
    expect(() =>
      prepareNativeMacStage(
        dir,
        "darwin",
        "arm64",
        makeEnv({
          bundled_resources: "unavailable",
        }),
      ),
    ).toThrow(/ENOENT/);
    expect(() =>
      prepareNativeMacStage(
        dir,
        "darwin",
        "arm64",
        makeEnv({
          bundled_manifest_sha256: "0".repeat(64),
        }),
      ),
    ).toThrow(/staging failed.*approved SHA-256/);
    expect(existsSync(root)).toBe(false);
    mkdirSync(root);
    writeFileSync(join(root, "owner-sentinel"), "existing");
    expect(() =>
      prepareNativeMacStage(dir, "darwin", "arm64", makeEnv()),
    ).toThrow(/already exists/);
    expect(readFileSync(join(root, "owner-sentinel"), "utf8")).toBe("existing");
  },
);

test("a candidate is pinned to its own release's images, and carries no updater", () => {
  const dir = desktop(candidate);
  const { run, calls } = fakeRun({
    version: "v0.3.0-rc.1",
    commit: SHA,
    images: {},
  });
  const result = plan(dir, run);

  expect(calls[0]).toEqual([
    "gh",
    "release",
    "download",
    "v0.3.0-rc.1",
    "--repo",
    "CopilotKit/OpenBot",
    "--pattern",
    "container-images.json",
    "--dir",
    join(dir, "work"),
    "--clobber",
  ]);
  expect(result.pinned).toBe("v0.3.0-rc.1");
  expect(result.env.OPENBOT_PINNED_DEPLOYMENT).toBe(
    join(dir, "work", "container-images.json"),
  );
  expect(result.updater).toBe(false);
  expect(result.configs).toEqual([
    PINNED_OVERLAY,
    "src-tauri/tauri.build-version.conf.json",
  ]);

  // The signing overlay without its updater: still the app and the dmg, no feed, no archives.
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  expect(overlay.plugins).toBeUndefined();
  expect(overlay.bundle.createUpdaterArtifacts).toBeUndefined();
  expect(overlay.bundle.targets).toEqual(["app", "dmg"]);

  // The updater key never reaches a build that makes no updater archive.
  expect(result.unset).toEqual([
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  ]);
  const env = buildEnv(
    {
      PATH: "/bin",
      TAURI_SIGNING_PRIVATE_KEY: "secret",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "pw",
    },
    result,
  );
  expect(env.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();
  expect(env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).toBeUndefined();
  expect(env.PATH).toBe("/bin");

  // The record the publish job reads says what the build was pinned to.
  const record = JSON.parse(
    readFileSync(join(dir, "build-version.json"), "utf8"),
  );
  expect(record.pinned).toBe("v0.3.0-rc.1");
});

test("a beta is pinned the same way", () => {
  const dir = desktop({
    ...candidate,
    version: "0.3.0-beta.2",
    releaseVersion: "0.3.0-beta.2",
  });
  const { run } = fakeRun({
    version: "v0.3.0-beta.2",
    commit: SHA,
    images: {},
  });
  expect(plan(dir, run).pinned).toBe("v0.3.0-beta.2");
});

test("a candidate refuses a manifest from another commit", () => {
  const dir = desktop(candidate);
  const { run } = fakeRun({
    version: "v0.3.0-rc.1",
    commit: OTHER_SHA,
    images: {},
  });
  expect(() => plan(dir, run)).toThrow(
    /was built from b{40}, but this build is a{40}/,
  );
  expect(existsSync(join(dir, PINNED_OVERLAY))).toBe(false);
});

test("a candidate refuses a manifest for another release", () => {
  const dir = desktop(candidate);
  const { run } = fakeRun({ version: "v0.3.0-rc.2", commit: SHA, images: {} });
  expect(() => plan(dir, run)).toThrow(/names v0.3.0-rc.2, not v0.3.0-rc.1/);
});

test("a candidate with no release to pin to is not built", () => {
  const dir = desktop(candidate);
  const { run } = fakeRun();
  expect(() => plan(dir, run)).toThrow(
    /gh release download v0.3.0-rc.1 .* failed: release not found/,
  );
});

// The Windows signing runner may have no bash for scripts/gh.sh, so the download is tried again
// here, the same way: a 5xx, a rate limit or a dropped connection again, anything else at once.
test("a candidate's release download rides out GitHub's blips, and a missing release fails at once", () => {
  const manifest = { version: "v0.3.0-rc.1", commit: SHA, images: {} };
  const blips = [
    "HTTP 502: Bad Gateway (https://api.github.com/repos/CopilotKit/OpenBot/releases/tags/v0.3.0-rc.1)",
    "You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)",
    "error connecting to api.github.com",
  ];
  const { run: answer } = fakeRun(manifest);
  const calls: string[][] = [];
  const run: Runner = (cmd, cwd) => {
    calls.push(cmd);
    const blip = blips[calls.length - 1];
    return blip ? { code: 1, stdout: "", stderr: blip } : answer(cmd, cwd);
  };
  const waits: number[] = [];
  const dir = desktop(candidate);
  const result = planSignedBuild({
    desktop: dir,
    platform: "win32",
    arch: "x64",
    overlay: "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    wait: (seconds) => waits.push(seconds),
    // Every wait drawn at the top of its range, so the waits are the same every run.
    random: () => 1,
  });
  expect(result.pinned).toBe("v0.3.0-rc.1");
  expect(calls.filter((cmd) => cmd[0] === "gh")).toHaveLength(4);
  // Up to 5 s, then a rate limit's 60 s and up to a tenth more, then up to 20 s.
  expect(waits).toEqual([5, 66, 20]);

  // Drawn at random under each ceiling, so release jobs a blip hit together don't ask together.
  const drawn: number[] = [];
  const { run: answerAgain } = fakeRun(manifest);
  let tries = 0;
  planSignedBuild({
    desktop: desktop(candidate),
    platform: "win32",
    arch: "x64",
    overlay: "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work-drawn"),
    bun: "bun",
    run: (cmd, cwd) => {
      const blip = cmd[0] === "gh" ? blips[tries++] : undefined;
      return blip
        ? { code: 1, stdout: "", stderr: blip }
        : answerAgain(cmd, cwd);
    },
    wait: (seconds) => drawn.push(seconds),
    random: () => 0.5,
  });
  expect(drawn).toEqual([3, 63, 10]);

  const missing: number[] = [];
  const { run: none, calls: tried } = fakeRun();
  expect(() =>
    planSignedBuild({
      desktop: desktop(candidate),
      platform: "win32",
      arch: "x64",
      overlay: "src-tauri/tauri.windows-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work-missing"),
      bun: "bun",
      run: none,
      wait: (seconds) => missing.push(seconds),
    }),
  ).toThrow(/release not found/);
  expect(tried.filter((cmd) => cmd[0] === "gh")).toHaveLength(1);
  expect(missing).toEqual([]);
});

test("an internal signed build is never pinned, even from a candidate's branch", () => {
  const dir = desktop({
    version: "0.3.0-rc.1-internal.gaaaaaaaaaaaa",
    releaseVersion: "0.3.0-rc.1",
    sourceSha: SHA,
    channel: "internal",
  });
  const { run, calls } = fakeRun();
  const result = plan(dir, run);
  expect(result.pinned).toBeNull();
  expect(calls).toEqual([]);
});

// Before, the Windows overlay had no updater, so a signed Windows app never read the feed, was
// never offered a release and could not install one.
test("a Windows stable release is signed unpinned, with the updater the Mac carries", () => {
  const dir = desktop(stable);
  const { run, calls } = fakeRun();
  const result = plan(dir, run, "win32");
  expect(result.pinned).toBeNull();
  expect(result.updater).toBe(true);
  expect(result.configs).toEqual([
    "src-tauri/tauri.windows-signing.conf.json",
    "src-tauri/tauri.build-version.conf.json",
  ]);
  expect(calls).toEqual([]);
  const windows = JSON.parse(real("src-tauri/tauri.windows-signing.conf.json"));
  const mac = JSON.parse(real("src-tauri/tauri.macos-signing.conf.json"));
  const { windows: install, ...updater } = windows.plugins.updater;
  // The same key and the same feed: one latest.json serves both, and one key signs both.
  expect(updater).toEqual(mac.plugins.updater);
  // A small progress window and no questions: the update was already asked for in the app.
  expect(install).toEqual({ installMode: "passive" });
  // No updater artifacts from the build, which would need the updater key in this environment.
  expect(windows.bundle.createUpdaterArtifacts).toBeUndefined();
});

test("a Windows candidate is pinned, and its overlay keeps the signing command", () => {
  const dir = desktop(candidate);
  const { run } = fakeRun({ version: "v0.3.0-rc.1", commit: SHA, images: {} });
  const result = plan(dir, run, "win32");
  expect(result.pinned).toBe("v0.3.0-rc.1");
  expect(result.updater).toBe(false);
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  expect(overlay.bundle.windows.signCommand.args).toContain(
    "../scripts/sign-windows.ps1",
  );
  // Never offered anything: the updater is taken out with the rest of `plugins`.
  expect(overlay.plugins).toBeUndefined();
});

test("the CLI is bundled whenever the tree has the overlay for it, pinned or not", () => {
  for (const record of [stable, candidate]) {
    const dir = desktop(record, true);
    const { run, calls } = fakeRun({
      version: "v0.3.0-rc.1",
      commit: SHA,
      images: {},
    });
    const result = planSignedBuild({
      desktop: dir,
      platform: "darwin",
      arch: "x64",
      overlay: "src-tauri/tauri.macos-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work"),
      bun: "bun",
      run,
    });
    expect(calls.at(-1)).toEqual([
      "bun",
      join(dir, "scripts", "cli-bundle.ts"),
      "darwin",
      "x64",
    ]);
    expect(result.configs.at(-1)).toBe(CLI_OVERLAY);
    expect(result.env.OPENBOT_BUNDLED_CLI).toBe("1");
  }
});

// Cargo.lock as committed: an unlocked cargo rewrote it before build.rs read the tree, and every
// release said it was built from a `-dirty` commit.
test("the build command passes every overlay in order, the caller's arguments, then --locked to cargo", () => {
  const dir = desktop(candidate, true);
  const { run } = fakeRun({ version: "v0.3.0-rc.1", commit: SHA, images: {} });
  const result = plan(dir, run, "win32");
  expect(buildCommand("bun", result, ["--bundles", "nsis"])).toEqual([
    "bun",
    "run",
    "tauri",
    "build",
    "--config",
    PINNED_OVERLAY,
    "--config",
    "src-tauri/tauri.build-version.conf.json",
    "--config",
    CLI_OVERLAY,
    "--bundles",
    "nsis",
    "--",
    "--locked",
  ]);
});

// The signing workflow is what ships, so it must build through this script rather than call
// `tauri build` itself, which builds every candidate unpinned.
test("Desktop macOS signing builds through signed-build.ts", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(
      join(
        import.meta.dir,
        "../../.github/workflows/desktop-macos-signing.yml",
      ),
      "utf8",
    ),
  ) as {
    on: Record<
      string,
      { inputs: Record<string, { type: string; default: boolean }> }
    >;
    jobs: {
      sign: {
        environment: string;
        "runs-on": string;
        permissions: Record<string, string>;
        steps: {
          id?: string;
          name?: string;
          run?: string;
          if?: string;
          uses?: string;
          env?: Record<string, string>;
          with?: Record<string, string>;
        }[];
      };
      publish: { if: string };
    };
  };
  const build = workflow.jobs.sign.steps.find(
    (step) => step.name === "Build, sign and notarize",
  );
  // Beside the xcrun that staples Tauri's .app through the retry (staple-with-retry.test.ts).
  expect(build?.run?.split("\n").map((line) => line.trim())).toContain(
    'bun desktop/scripts/signed-build.ts darwin "$ARCH" src-tauri/tauri.macos-signing.conf.json',
  );
  const others = workflow.jobs.sign.steps.filter((step) => step !== build);
  expect(others.some((step) => /tauri build/.test(step.run ?? ""))).toBe(false);
  for (const trigger of ["workflow_dispatch", "workflow_call"]) {
    expect(workflow.on[trigger]?.inputs["native-guest-stage"]).toMatchObject({
      type: "boolean",
      default: false,
    });
  }
  expect(workflow.jobs.sign.environment).toBe("macos-signing");
  expect(workflow.jobs.sign.permissions).toEqual({
    contents: "read",
    actions: "read",
  });
  const native = others.find((step) => step.id === "native_guest");
  expect(native?.if).toBe(
    "inputs.native-guest-stage == true && matrix.platform.arch == 'arm64'",
  );
  expect(workflow.jobs.sign["runs-on"]).toContain(
    `${native?.if} && 'depot-macos-27' || matrix.platform.runner`,
  );
  expect(workflow.jobs.publish.if).toContain(
    "inputs.native-guest-stage != true",
  );
  const upload = others.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  expect(upload?.with?.name).toContain(
    "steps.native_guest.outputs.spec != '' && 'openbot-native-macos-qualified' || 'openbot-macos-signed'",
  );
  expect(native?.env?.INPUT_RUN_ID).toContain(
    "vars.OPENBOT_NATIVE_MAC_INPUT_RUN_ID",
  );
  expect(native?.env?.INPUT_ARTIFACT_ID).toContain(
    "vars.OPENBOT_NATIVE_MAC_INPUT_ARTIFACT_ID",
  );
  expect(native?.env?.SPEC_PIN).toContain(
    "vars.OPENBOT_NATIVE_MAC_STAGE_SPEC_SHA256",
  );
  expect(build?.env?.[specEnv]).toContain("steps.native_guest.outputs.spec");
  expect(build?.env?.[specPinEnv]).toContain("steps.native_guest.outputs.pin");
  expect(build?.env?.[nativeFlag]).toBeUndefined();
});

// A release's installers are attached to it, so they are built from the tree and the lockfiles
// alone. A release branch can restore caches written on main.
test("desktop-build.yml restores no cache for a release", () => {
  const text = readFileSync(
    join(import.meta.dir, "../../.github/workflows/desktop-build.yml"),
    "utf8",
  );
  const workflow = Bun.YAML.parse(text) as {
    jobs: {
      app: {
        steps: { uses?: string; if?: string; with?: Record<string, unknown> }[];
      };
    };
  };
  const steps = workflow.jobs.app.steps;
  const bun = steps.find((step) => step.uses === "$/.github/actions/setup-bun");
  expect(bun?.with?.cache).toBe(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    "${{ inputs.channel != 'release' }}",
  );
  const rust = steps.find((step) =>
    step.uses?.startsWith("Swatinem/rust-cache@"),
  );
  expect(rust?.if).toBe("inputs.channel != 'release'");
  // Any other cache, the Linux system libraries' among them, is skipped for a release too.
  const caches = steps.filter((step) => step.uses?.startsWith("actions/cache"));
  expect(caches.length).toBeGreaterThan(0);
  for (const cache of caches) {
    expect(cache.if ?? "").toContain("inputs.channel != 'release'");
  }
});

// Since 2026-11-11 every startup (windows-latest) run failed in setup-bun with "Unable to locate
// executable file: C:\Users\runneradmin\.bun\bin\bun.exe": the cached bun.exe is kept relative to
// the workspace, so one saved on a C: workspace restored beside D: on a runner whose workspace is
// there. A Windows job installs Bun without the cache: .github/actions/setup-bun, which every job
// installs Bun through, never hands cached-tool the cache on Windows.
test("setup-bun on a Windows job never restores the cached Bun", () => {
  const action = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../../.github/actions/setup-bun/action.yml"),
      "utf8",
    ),
  ) as { runs: { steps: { uses?: string; with?: Record<string, unknown> }[] } };
  const install = action.runs.steps.find(
    (step) => step.uses === "$/.github/actions/cached-tool",
  );
  expect(install?.with?.cache).toEqual(
    expect.stringContaining("runner.os != 'Windows'"),
  );
  for (const file of ["ci.yml", "desktop-build.yml"]) {
    const text = readFileSync(
      join(import.meta.dir, "../../.github/workflows", file),
      "utf8",
    );
    const workflow = Bun.YAML.parse(text) as {
      jobs: Record<
        string,
        {
          "runs-on"?: unknown;
          strategy?: unknown;
          steps?: { uses?: string; with?: Record<string, unknown> }[];
        }
      >;
    };
    for (const [name, job] of Object.entries(workflow.jobs)) {
      // A job that can run on Windows names it in its runner or its matrix.
      const onWindows = /windows/i.test(
        JSON.stringify([job["runs-on"], job.strategy]),
      );
      if (!onWindows) continue;
      // Bun only through the action, whose rule above holds on Windows.
      for (const step of job.steps ?? [])
        expect({ file, name, uses: step.uses ?? "" }).not.toEqual({
          file,
          name,
          uses: expect.stringMatching(/^oven-sh\/setup-bun@/),
        });
    }
  }
});

// The Intel signing job ran on macos-15-intel and took 22 minutes for a build macos-15 makes in 12.
// Both Mac builds now name their Rust target, the Intel one x86_64-apple-darwin, as Tauri documents
// for building it on Apple silicon, and the CLI bundle is assembled for the same architecture.
test("every Mac build names its Rust target, and the Intel one is x86_64", () => {
  for (const [arch, target] of [
    ["x64", "x86_64-apple-darwin"],
    ["arm64", "aarch64-apple-darwin"],
  ] as const) {
    expect(rustTarget("darwin", arch)).toBe(target);
    const dir = desktop(stable, true);
    const { run, calls } = fakeRun();
    const result = planSignedBuild({
      desktop: dir,
      platform: "darwin",
      arch,
      overlay: "src-tauri/tauri.macos-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work"),
      bun: "bun",
      run,
    });
    expect(result.target).toBe(target);
    const command = buildCommand("bun", result, []);
    expect(command.slice(command.indexOf("--target"), -2)).toEqual([
      "--target",
      target,
    ]);
    // The CLI and its Node runtime for the same architecture.
    expect(calls.at(-1)?.slice(-2)).toEqual(["darwin", arch]);
  }
  expect(rustTarget("win32", "x64")).toBeNull();
});

test("Desktop macOS signing builds both Macs on the Apple silicon runner and checks each is its own architecture", () => {
  const text = readFileSync(
    join(import.meta.dir, "../../.github/workflows/desktop-macos-signing.yml"),
    "utf8",
  );
  const workflow = Bun.YAML.parse(text) as {
    jobs: {
      sign: {
        env: Record<string, string>;
        strategy: {
          matrix: {
            platform: {
              runner: string;
              target: string;
              arch: "arm64" | "x64";
              "rust-target": string;
              "lipo-arch": string;
            }[];
          };
        };
        steps: {
          name?: string;
          uses?: string;
          run?: string;
          env?: Record<string, string>;
          with?: Record<string, string>;
        }[];
      };
    };
  };
  const sign = workflow.jobs.sign;
  const platforms = sign.strategy.matrix.platform;
  expect(platforms.map((platform) => platform.target).sort()).toEqual([
    "darwin-aarch64",
    "darwin-x86_64",
  ]);
  for (const platform of platforms) {
    // Depot's Apple silicon macOS 15, clear of GitHub's five-macOS-job cap.
    expect(platform.runner).toBe("depot-macos-15");
    expect(platform["rust-target"]).toBe(
      rustTarget("darwin", platform.arch) as string,
    );
    expect(platform["lipo-arch"]).toBe(
      platform.arch === "x64" ? "x86_64" : "arm64",
    );
  }
  expect(text).not.toContain("macos-15-intel");
  const rustTargetExpression = expression("matrix.platform.rust-target");
  expect(sign.env.BUNDLE).toBe(
    `desktop/src-tauri/target/${rustTargetExpression}/release/bundle`,
  );
  // The runner's rustup installs the standard library for the matrix's own target.
  const toolchain = sign.steps.find((step) =>
    step.run?.includes("rustup toolchain install"),
  );
  expect(toolchain?.env?.RUST_TARGET).toBe(rustTargetExpression);
  expect(toolchain?.run).toContain('--target "$RUST_TARGET"');
  // Every path into the bundle goes through BUNDLE; the untargeted one is empty now.
  for (const step of sign.steps) {
    expect(step.run ?? "").not.toContain("target/release/bundle");
  }
  const check = sign.steps.find(
    (step) => step.name === "Verify the app is built for its architecture",
  );
  expect(check?.env?.LIPO_ARCH).toBe(expression("matrix.platform.lipo-arch"));
  expect(check?.run).toContain(
    'desktop/scripts/verify-mac-arch.sh "$BUNDLE/macos/OpenBot.app" "$LIPO_ARCH"',
  );
  expect(check?.run).toContain(
    'desktop/scripts/verify-mac-arch.sh "$mount/OpenBot.app" "$LIPO_ARCH"',
  );
});

// The helper is built for the Mac's own architecture, Intel cross-built on Apple silicon, and signed
// before `tauri build` runs, because build.rs pins its digest and signing rewrites the file. `tauri
// build` runs later in main(), outside the fake runner, so building and signing inside
// planSignedBuild is what puts both first.
test("a signed Mac build builds the 1Password helper for its architecture, then signs it, before the app", () => {
  for (const [arch, target] of [
    ["x64", "x86_64-apple-darwin"],
    ["arm64", "aarch64-apple-darwin"],
  ] as const) {
    const dir = desktop(stable, true, true);
    const { run, calls } = fakeRun();
    const result = planSignedBuild({
      desktop: dir,
      platform: "darwin",
      arch,
      overlay: "src-tauri/tauri.macos-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work"),
      bun: "bun",
      run,
      signingIdentity: "Developer ID Application: Example (TEAM123456)",
    });
    const build = calls.findIndex(
      (call) =>
        call.join(" ") ===
        `bun ${join(dir, "scripts", "onepassword-helper.ts")} darwin ${arch}`,
    );
    const sign = calls.findIndex(
      (call) => call[0] === join(dir, "scripts", "sign-onepassword-helper.sh"),
    );
    expect(build).toBeGreaterThan(-1);
    expect(sign).toBeGreaterThan(build);
    expect(calls[sign]).toEqual([
      join(dir, "scripts", "sign-onepassword-helper.sh"),
      join(dir, "src-tauri", "onepassword-helper", "openbot-1password"),
      "Developer ID Application: Example (TEAM123456)",
      join(dir, "src-tauri", "onepassword-helper.entitlements.plist"),
    ]);
    const command = buildCommand("bun", result, []);
    expect(command.slice(command.indexOf("--target"), -2)).toEqual([
      "--target",
      target,
    ]);
    const configs = command.filter((_, i) => command[i - 1] === "--config");
    expect(configs).toContain(HELPER_OVERLAY);
    expect(HELPER_OVERLAY).toBe("src-tauri/tauri.onepassword-helper.conf.json");
    expect(result.env.OPENBOT_ONEPASSWORD_HELPER).toBe("1");
  }
});

// An empty APPLE_SIGNING_IDENTITY (a lost secret, or an identity named only in the overlay) must not
// bundle and pin a helper that is unsigned (Intel) or only linker-signed without the hardened
// runtime (Apple silicon). It is signed ad hoc with its entitlement, as local-build.sh and
// desktop-build.yml sign it, and the build says so.
test("a Mac build with no signing identity signs the helper ad hoc with its entitlement, and warns", () => {
  const dir = desktop(stable, false, true);
  const { run, calls } = fakeRun();
  const lines: string[] = [];
  const result = planSignedBuild({
    desktop: dir,
    platform: "darwin",
    arch: "x64",
    overlay: "src-tauri/tauri.macos-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    signingIdentity: "",
    log: (line) => lines.push(line),
  });
  expect(calls).toEqual([
    ["bun", join(dir, "scripts", "onepassword-helper.ts"), "darwin", "x64"],
    [
      join(dir, "scripts", "sign-onepassword-helper.sh"),
      join(dir, "src-tauri", "onepassword-helper", "openbot-1password"),
      "-",
      join(dir, "src-tauri", "onepassword-helper.entitlements.plist"),
    ],
  ]);
  expect(lines).toEqual([
    "Warning: APPLE_SIGNING_IDENTITY is empty, so the 1Password helper is signed ad hoc, not with a Developer ID. Notarization refuses it.",
  ]);
  expect(result.configs.at(-1)).toBe(HELPER_OVERLAY);
  expect(result.env.OPENBOT_ONEPASSWORD_HELPER).toBe("1");
});

// A blank APPLE_SIGNING_IDENTITY (a secret holding only a space or a newline) is no identity:
// codesign would take " " as a name to look up in the keychain. It takes the ad hoc path above, and
// the bundled CLI is left unsigned as it is with no identity, rather than reaching either sign script.
test("a Mac build whose signing identity is only whitespace signs the helper ad hoc, and warns", () => {
  for (const blank of [" ", "\t", " \n "]) {
    const dir = desktop(stable, true, true);
    const { run, calls } = fakeRun();
    const lines: string[] = [];
    planSignedBuild({
      desktop: dir,
      platform: "darwin",
      arch: "arm64",
      overlay: "src-tauri/tauri.macos-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work"),
      bun: "bun",
      run,
      signingIdentity: blank,
      log: (line) => lines.push(line),
    });
    expect(calls.some((call) => call[0]?.endsWith("sign-cli-bundle.sh"))).toBe(
      false,
    );
    expect(
      calls.find((call) =>
        call[0]?.endsWith("sign-onepassword-helper.sh"),
      )?.[2],
    ).toBe("-");
    expect(lines).toEqual([
      "Warning: APPLE_SIGNING_IDENTITY is empty, so the 1Password helper is signed ad hoc, not with a Developer ID. Notarization refuses it.",
    ]);
  }
});

test("a tree with no helper overlay builds no helper", () => {
  for (const platform of ["darwin", "win32"] as const) {
    const dir = desktop(stable, true);
    const { run, calls } = fakeRun();
    const result = plan(dir, run, platform);
    expect(
      calls.some((call) => call.join(" ").includes("onepassword-helper")),
    ).toBe(false);
    expect(result.configs).not.toContain(HELPER_OVERLAY);
    expect(result.env.OPENBOT_ONEPASSWORD_HELPER).toBeUndefined();
  }
});

// The helper is built for darwin/arm64, darwin/x64 and win32/x64 only. A pair it refuses is refused
// before any work: no release download, no CLI bundle, no helper build.
test("a target the helper is not built for is refused before anything runs", () => {
  const dir = desktop(candidate, true, true);
  const { run, calls } = fakeRun({
    version: "v0.3.0-rc.1",
    commit: SHA,
    images: {},
  });
  expect(() =>
    planSignedBuild({
      desktop: dir,
      platform: "win32",
      arch: "arm64",
      overlay: "src-tauri/tauri.windows-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(dir, "work"),
      bun: "bun",
      run,
      windowsSigning: true,
    }),
  ).toThrow(/not "win32\/arm64"/);
  expect(calls).toEqual([]);
  expect(existsSync(join(dir, PINNED_OVERLAY))).toBe(false);
});

test("a helper build that fails stops the signed build with its error", () => {
  for (const platform of ["darwin", "win32"] as const) {
    const dir = desktop(stable, false, true);
    const { run, calls } = fakeRun(undefined, {
      "onepassword-helper.ts": "go build failed: compile error",
    });
    expect(() => plan(dir, run, platform)).toThrow(
      /onepassword-helper\.ts .* failed: go build failed: compile error/,
    );
    expect(calls).toHaveLength(1);
  }
});

test("a helper signature that fails stops the signed build with the signer's error", () => {
  const mac = desktop(stable, false, true);
  const failingMac = fakeRun(undefined, {
    "sign-onepassword-helper.sh": "errSecInternalComponent",
  });
  expect(() =>
    planSignedBuild({
      desktop: mac,
      platform: "darwin",
      arch: "arm64",
      overlay: "src-tauri/tauri.macos-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(mac, "work"),
      bun: "bun",
      run: failingMac.run,
      signingIdentity: "Developer ID Application: Example (TEAM123456)",
    }),
  ).toThrow(/sign-onepassword-helper\.sh .* failed: errSecInternalComponent/);

  const windows = desktop(stable, false, true);
  const failingWindows = fakeRun(undefined, {
    "sign-windows.ps1": "AzureSignTool: access denied",
  });
  expect(() =>
    planSignedBuild({
      desktop: windows,
      platform: "win32",
      arch: "x64",
      overlay: "src-tauri/tauri.windows-signing.conf.json",
      repository: "CopilotKit/OpenBot",
      workDir: join(windows, "work"),
      bun: "bun",
      run: failingWindows.run,
      windowsSigning: true,
    }),
  ).toThrow(/sign-windows\.ps1 .* failed: AzureSignTool: access denied/);
});

// A candidate is pinned and signed like any other build: the helper overlay comes last, after the
// pinned overlay, the build version and the CLI, and the helper is still signed.
test("a pinned candidate with the CLI and the helper merges every overlay in order and signs the helper", () => {
  const dir = desktop(candidate, true, true);
  const { run, calls } = fakeRun({
    version: "v0.3.0-rc.1",
    commit: SHA,
    images: {},
  });
  const result = planSignedBuild({
    desktop: dir,
    platform: "darwin",
    arch: "arm64",
    overlay: "src-tauri/tauri.macos-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    signingIdentity: "Developer ID Application: Example (TEAM123456)",
  });
  expect(result.pinned).toBe("v0.3.0-rc.1");
  expect(result.configs).toEqual([
    PINNED_OVERLAY,
    "src-tauri/tauri.build-version.conf.json",
    CLI_OVERLAY,
    HELPER_OVERLAY,
  ]);
  expect(calls.at(-1)).toEqual([
    join(dir, "scripts", "sign-onepassword-helper.sh"),
    join(dir, "src-tauri", "onepassword-helper", "openbot-1password"),
    "Developer ID Application: Example (TEAM123456)",
    join(dir, "src-tauri", "onepassword-helper.entitlements.plist"),
  ]);
});

test("each platform signs the helper only its own way", () => {
  // A Mac build never runs the Windows signer, even when asked to.
  const mac = desktop(stable, false, true);
  const macRun = fakeRun();
  planSignedBuild({
    desktop: mac,
    platform: "darwin",
    arch: "arm64",
    overlay: "src-tauri/tauri.macos-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(mac, "work"),
    bun: "bun",
    run: macRun.run,
    signingIdentity: "Developer ID Application: Example (TEAM123456)",
    windowsSigning: true,
    log: () => {},
  });
  expect(macRun.calls.some((call) => call[0] === "pwsh")).toBe(false);
  // A Windows build never runs the Mac signer, even with an identity.
  const windows = desktop(stable, false, true);
  const windowsRun = fakeRun();
  planSignedBuild({
    desktop: windows,
    platform: "win32",
    arch: "x64",
    overlay: "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(windows, "work"),
    bun: "bun",
    run: windowsRun.run,
    signingIdentity: "Developer ID Application: Example (TEAM123456)",
    windowsSigning: true,
  });
  expect(
    windowsRun.calls.some((call) =>
      call[0]?.endsWith("sign-onepassword-helper.sh"),
    ),
  ).toBe(false);
  expect(windowsRun.calls.map((call) => call[0])).toEqual(["bun", "pwsh"]);
});

// main() reads these from the job: desktop-macos-signing.yml sets APPLE_SIGNING_IDENTITY, and
// desktop-signing.yml sets WINDOWS_SIGNING=keyvault (signing-workflows.test.ts checks the workflow).
test("the signing settings come from APPLE_SIGNING_IDENTITY on a Mac and WINDOWS_SIGNING=keyvault on Windows", () => {
  const env = {
    APPLE_SIGNING_IDENTITY: "Developer ID Application: Example (TEAM123456)",
    WINDOWS_SIGNING: "keyvault",
  };
  expect(signingFromEnv("darwin", env)).toEqual({
    signingIdentity: "Developer ID Application: Example (TEAM123456)",
    windowsSigning: false,
  });
  expect(signingFromEnv("win32", env)).toEqual({
    signingIdentity: "",
    windowsSigning: true,
  });
  expect(signingFromEnv("darwin", {})).toEqual({
    signingIdentity: "",
    windowsSigning: false,
  });
  for (const blank of [" ", "\t", " \n "]) {
    expect(
      signingFromEnv("darwin", { APPLE_SIGNING_IDENTITY: blank })
        .signingIdentity,
    ).toBe("");
  }
  expect(
    signingFromEnv("darwin", {
      APPLE_SIGNING_IDENTITY:
        " Developer ID Application: Example (TEAM123456)\n",
    }).signingIdentity,
  ).toBe("Developer ID Application: Example (TEAM123456)");
  for (const value of [undefined, "", "KeyVault", "true", "1"]) {
    expect(
      signingFromEnv("win32", { WINDOWS_SIGNING: value }).windowsSigning,
    ).toBe(false);
  }
});

/** A Windows signed build with the helper's overlay, its calls recorded with the folder each ran in. */
function windowsHelperBuild(windowsSigning: boolean) {
  const dir = desktop(stable, false, true);
  const calls: { cmd: string[]; cwd: string }[] = [];
  const lines: string[] = [];
  const run: Runner = (cmd, cwd) => {
    calls.push({ cmd, cwd });
    return { code: 0, stdout: "", stderr: "" };
  };
  const result = planSignedBuild({
    desktop: dir,
    platform: "win32",
    arch: "x64",
    overlay: "src-tauri/tauri.windows-signing.conf.json",
    repository: "CopilotKit/OpenBot",
    workDir: join(dir, "work"),
    bun: "bun",
    run,
    windowsSigning,
    log: (line) => lines.push(line),
  });
  return { dir, calls, result, lines };
}

// Tauri's signCommand signs only what Tauri builds, not its resources, so the helper is signed here
// with sign-windows.ps1, before `tauri build` pins its digest. `tauri build` runs later in main(),
// outside the fake runner, so building and signing inside planSignedBuild is what puts both first.
// Every path is absolute, so the call does not depend on the folder the job runs it from (desktop/).
test("a signed Windows build builds the 1Password helper, then signs it with Key Vault, before the app", () => {
  const { dir, calls, result, lines } = windowsHelperBuild(true);
  expect(lines).toEqual([]);
  const build = calls.findIndex(
    ({ cmd }) =>
      cmd.join(" ") ===
      `bun ${join(dir, "scripts", "onepassword-helper.ts")} win32 x64`,
  );
  const sign = calls.findIndex(({ cmd }) => cmd[0] === "pwsh");
  expect(build).toBeGreaterThan(-1);
  expect(sign).toBeGreaterThan(build);
  expect(calls[build]?.cwd).toBe(dir);
  expect(calls[sign]).toEqual({
    cmd: [
      "pwsh",
      "-NoProfile",
      "-NonInteractive",
      "-File",
      join(dir, "scripts", "sign-windows.ps1"),
      "-Path",
      join(dir, "src-tauri", "onepassword-helper", "openbot-1password.exe"),
    ],
    cwd: dir,
  });
  for (const path of calls[sign]?.cmd
    .slice(4)
    .filter((arg) => arg !== "-Path") ?? []) {
    expect(isAbsolute(path)).toBe(true);
  }
  expect(result.configs).toContain(HELPER_OVERLAY);
  expect(result.env.OPENBOT_ONEPASSWORD_HELPER).toBe("1");
});

test("a Windows build without Key Vault builds the helper, signs nothing, and says the helper is not signed", () => {
  const { dir, calls, result, lines } = windowsHelperBuild(false);
  expect(calls.map(({ cmd }) => cmd.join(" "))).toEqual([
    `bun ${join(dir, "scripts", "onepassword-helper.ts")} win32 x64`,
  ]);
  expect(lines).toEqual([
    "Warning: 1Password helper NOT signed: WINDOWS_SIGNING is not keyvault. verify-windows-signatures.ps1 refuses it.",
  ]);
  expect(result.configs.at(-1)).toBe(HELPER_OVERLAY);
  expect(result.env.OPENBOT_ONEPASSWORD_HELPER).toBe("1");
});

/** A workflow expression, as the YAML holds it. */
function expression(body: string) {
  return `\${{ ${body} }}`;
}
