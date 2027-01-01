import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  sign as signBytes,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  buildCommand,
  buildEnv,
  CLI_OVERLAY,
  HELPER_OVERLAY,
  type NativeBuild,
  nativeBuild,
  nativeFeed,
  PINNED_OVERLAY,
  planSignedBuild,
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

const policyEnv = "OPENBOT_NATIVE_PARTS_POLICY";
const policyPinEnv = "OPENBOT_NATIVE_PARTS_POLICY_SHA256";
const MAC_CI_POLICY = "src-tauri/native-parts-policy.ci.json";
const WINDOWS_CI_POLICY = "src-tauri/native-parts-policy.windows.ci.json";
const MAC_STABLE_POLICY = "src-tauri/native-parts-policy.stable.json";
const WINDOWS_STABLE_POLICY =
  "src-tauri/native-parts-policy.windows.stable.json";
const sha256 = (bytes: string | Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/** The environment that names a checked-in parts policy, as the signing workflows name it. */
function policyEnvFor(policy: string) {
  const path = join(import.meta.dir, "..", policy);
  return { [policyEnv]: path, [policyPinEnv]: sha256(readFileSync(path)) };
}

/** The native build a checked-in policy names. */
function nativeFor(
  platform: "darwin" | "win32",
  arch: "arm64" | "x64",
  policy: string,
): NativeBuild {
  const native = nativeBuild(platform, arch, policyEnvFor(policy));
  if (!native) throw new Error(`${policy} named no native build.`);
  return native;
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

/** The runner a native stable release build needs: its release carries its own images. */
const stableRelease = () =>
  fakeRun({ version: "v0.3.0", commit: SHA, images: {} });

function plan(
  dir: string,
  run: Runner,
  platform: "darwin" | "win32" = "darwin",
  native?: NativeBuild,
  releaseImages?: string,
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
    native,
    releaseImages,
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

test("a stock build never takes the parts policy from the environment it inherits", () => {
  const dir = desktop(stable);
  const { run } = fakeRun();
  const env = {
    PATH: "/bin",
    [policyEnv]: "native-parts-policy.json",
    [policyPinEnv]: "a".repeat(64),
  };
  expect(nativeBuild("darwin", "arm64", { PATH: "/bin" })).toBeUndefined();
  expect(
    nativeBuild("darwin", "arm64", { [policyEnv]: "", [policyPinEnv]: "" }),
  ).toBeUndefined();
  expect(buildEnv(env, plan(dir, run))).toEqual({ PATH: "/bin" });
});

// A proof build is a local proof feed's, never shipped: a signed build never inherits the flag.
test("a signed build never inherits the proof-build flag", () => {
  const dir = desktop(stable);
  const { run } = fakeRun();
  const env = { PATH: "/bin", OPENBOT_NATIVE_PROOF_BUILD: "1" };
  expect(buildEnv(env, plan(dir, run))).toEqual({ PATH: "/bin" });
  const native = nativeFor("darwin", "arm64", MAC_CI_POLICY);
  const nativeEnv = buildEnv(
    env,
    plan(dir, stableRelease().run, "darwin", native),
  );
  expect(nativeEnv).not.toHaveProperty("OPENBOT_NATIVE_PROOF_BUILD");
});

// A proof build is never shipped: a signed build named as one, or given a proof parts policy (one
// with a proof root), fails before anything is built.
test("a signed build fails on the proof-build flag or a proof parts policy", () => {
  for (const value of ["1", "0", ""]) {
    expect(() =>
      nativeBuild("darwin", "arm64", {
        PATH: "/bin",
        OPENBOT_NATIVE_PROOF_BUILD: value,
      }),
    ).toThrow(/never a proof build/);
    expect(() =>
      nativeBuild("win32", "x64", {
        ...policyEnvFor(WINDOWS_CI_POLICY),
        OPENBOT_NATIVE_PROOF_BUILD: value,
      }),
    ).toThrow(/never a proof build/);
  }
  const dir = mkdtempSync(join(tmpdir(), "signed-build-proof-"));
  temps.push(dir);
  const path = join(dir, "native-parts-policy.proof.json");
  const proof = `${JSON.stringify({
    ...JSON.parse(real(MAC_CI_POLICY)),
    proof_root_ca: "-----BEGIN CERTIFICATE-----\n",
  })}\n`;
  writeFileSync(path, proof);
  expect(() =>
    nativeBuild("darwin", "arm64", {
      [policyEnv]: path,
      [policyPinEnv]: sha256(proof),
    }),
  ).toThrow(/never a proof build/);
  // The checked-in policies are not proof policies.
  expect(
    nativeBuild("darwin", "arm64", policyEnvFor(MAC_CI_POLICY)),
  ).toBeDefined();
});

// The native installer is the app and its compiled policy. Before, it also carried the backend
// runtime, `native-vnext/` (1.67 GB), which made a 652 MB DMG.
test("the native Mac build compiles in its parts policy, carries no native-vnext, and updates from the native feed", () => {
  const dir = desktop(stable);
  const { run, calls } = stableRelease();
  const native = nativeFor("darwin", "arm64", MAC_CI_POLICY);
  expect(native).toEqual({
    target: "aarch64-apple-darwin",
    policy: join(import.meta.dir, "..", MAC_CI_POLICY),
    pin: sha256(real(MAC_CI_POLICY)),
  });
  const result = plan(dir, run, "darwin", native);
  expect(result.pinned).toBeNull();
  expect(result.updater).toBe(true);
  expect(result.target).toBe("aarch64-apple-darwin");
  expect(result.configs[0]).toBe(PINNED_OVERLAY);
  expect(result.configs.at(-1)).toBe(
    JSON.stringify({
      identifier: "ai.copilotkit.openbot.desktop.native.embedded-postgres",
    }),
  );
  // No resources, as nothing native is packaged beside the app, and the regular app's own minimum
  // macOS: on a Mac too old for the runtime it downloads, the app opens and says so
  // (`mac_runtime.rs`). Only the runtime needs 15.0, the lowest proven on a real Mac (QEMU and its
  // libraries are built from source for it): build-native-runtime.rb refuses an input with a binary
  // that needs a newer macOS than this, or that calls a system API newer than it.
  for (const config of result.configs.filter((config) =>
    config.endsWith(".json"),
  ))
    expect(
      JSON.parse(readFileSync(join(dir, config), "utf8")).bundle?.macOS
        ?.minimumSystemVersion,
    ).toBeUndefined();
  expect(real("src-tauri/native-runtime-macos-minimum.txt")).toBe("15.0\n");
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  const stock = JSON.parse(real("src-tauri/tauri.macos-signing.conf.json"));
  // The stock key and archives; only the feed is the native one, never the stock or GitHub feed.
  expect(overlay.plugins.updater).toEqual({
    ...stock.plugins.updater,
    endpoints: [
      "https://downloads.copilotkit.ai/native/desktop/aarch64-apple-darwin/latest/latest.json",
    ],
    requireSignedVersion: true,
  });
  expect(overlay.bundle).toEqual(stock.bundle);
  // The updater key and the checked policy reach the build, which compiles the policy in.
  expect(result.unset).toEqual([]);
  expect(
    buildEnv(
      {
        PATH: "/bin",
        TAURI_SIGNING_PRIVATE_KEY: "fixture",
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "fixture",
        [policyEnv]: "relative/policy.json",
        [policyPinEnv]: "b".repeat(64),
      },
      result,
    ),
  ).toEqual({
    PATH: "/bin",
    TAURI_SIGNING_PRIVATE_KEY: "fixture",
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "fixture",
    OPENBOT_PINNED_DEPLOYMENT: join(dir, "work", "container-images.json"),
    [policyEnv]: native.policy,
    [policyPinEnv]: native.pin,
  });
  // The one call: its release's images.
  expect(calls.map((call) => call.slice(0, 4))).toEqual([
    ["gh", "release", "download", "v0.3.0"],
  ]);
});

test("a native candidate is pinned like any candidate and carries no updater", () => {
  const dir = desktop(candidate);
  const { run } = fakeRun({ version: "v0.3.0-rc.1", commit: SHA, images: {} });
  const native = nativeFor("darwin", "arm64", MAC_CI_POLICY);
  const result = plan(dir, run, "darwin", native);
  expect(result.pinned).toBe("v0.3.0-rc.1");
  expect(result.updater).toBe(false);
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  expect(overlay.plugins).toBeUndefined();
  expect(result.unset).toEqual([
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  ]);
});

// A native engine runs only from the images the build compiles in (native_engine_image.rs), so a
// stable native build that carried none could Start only langgraph-ts: a CrewAI or Agno pick made in
// Regular would not Start. So a native stable release compiles in its own release's images, as a
// candidate does, and keeps its updater: an update is a newer app with that newer release's images,
// so the app and its images always move together.
for (const [platform, arch, policy, feedTarget] of [
  ["darwin", "arm64", MAC_STABLE_POLICY, "aarch64-apple-darwin"],
  ["win32", "x64", WINDOWS_STABLE_POLICY, "x86_64-pc-windows-msvc"],
] as const) {
  test(`a native ${platform} stable release is pinned to its own release's images and keeps its updater`, () => {
    const dir = desktop(stable);
    const { run, calls } = fakeRun({
      version: "v0.3.0",
      commit: SHA,
      images: {},
    });
    const native = nativeFor(platform, arch, policy);
    const result = plan(dir, run, platform, native);
    expect(calls[0]).toEqual([
      "gh",
      "release",
      "download",
      "v0.3.0",
      "--repo",
      "CopilotKit/OpenBot",
      "--pattern",
      "container-images.json",
      "--dir",
      join(dir, "work"),
      "--clobber",
    ]);
    // The images, compiled in.
    expect(result.env.OPENBOT_PINNED_DEPLOYMENT).toBe(
      join(dir, "work", "container-images.json"),
    );
    expect(result.images).toBe("v0.3.0");
    // And the updater: not a pinned build, the key kept, the native feed in the overlay.
    expect(result.pinned).toBeNull();
    expect(result.updater).toBe(true);
    expect(result.unset).toEqual([]);
    const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
    expect(overlay.plugins.updater.endpoints).toEqual([
      `https://downloads.copilotkit.ai/native/desktop/${feedTarget}/latest/latest.json`,
    ]);
    // latest.json is not signed: the native app takes an update only when its signature names the
    // version the feed announces, so an older signed app is never offered as a newer one.
    expect(overlay.plugins.updater.requireSignedVersion).toBe(true);
    const env = buildEnv(
      { PATH: "/bin", TAURI_SIGNING_PRIVATE_KEY: "fixture" },
      result,
    );
    expect(env.TAURI_SIGNING_PRIVATE_KEY).toBe("fixture");
    expect(env.OPENBOT_PINNED_DEPLOYMENT).toBe(
      join(dir, "work", "container-images.json"),
    );
    // The record says which images it carries, and never `pinned`, which the signing and attach
    // scripts read as "no updater" (sign-windows-update.sh, publish-signed-*.sh).
    const record = JSON.parse(
      readFileSync(join(dir, "build-version.json"), "utf8"),
    );
    expect(record.pinned).toBeUndefined();
    expect(record.pinnedImages).toBe("v0.3.0");
  });
}

test("a native stable release refuses images from another commit or release, and one with no release", () => {
  const native = nativeFor("darwin", "arm64", MAC_STABLE_POLICY);
  const other = fakeRun({ version: "v0.3.0", commit: OTHER_SHA, images: {} });
  expect(() => plan(desktop(stable), other.run, "darwin", native)).toThrow(
    /Sign the release from its tag/,
  );
  const wrong = fakeRun({ version: "v0.2.9", commit: SHA, images: {} });
  expect(() => plan(desktop(stable), wrong.run, "darwin", native)).toThrow(
    /names v0.2.9, not v0.3.0/,
  );
  const none = fakeRun();
  expect(() => plan(desktop(stable), none.run, "darwin", native)).toThrow(
    /release not found/,
  );
});

// A release not published yet has no container-images.json to download: the build is given the file.
test("a native stable release reads the images it is given, checks them the same, and records their digest", () => {
  const native = nativeFor("darwin", "arm64", MAC_STABLE_POLICY);
  const given = (manifest: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "release-images-"));
    temps.push(dir);
    const path = join(dir, "container-images.json");
    // Spaced as no formatter writes it: the digest is of these exact bytes.
    const bytes = `${JSON.stringify(manifest, null, 7)}\n\n`;
    writeFileSync(path, bytes);
    return { path, bytes };
  };
  const images = { version: "v0.3.0", commit: SHA, images: {} };

  const dir = desktop(stable);
  const { path, bytes } = given(images);
  const { run, calls } = fakeRun();
  const result = plan(dir, run, "darwin", native, path);
  expect(calls).toEqual([]);
  expect(result.images).toBe("v0.3.0");
  // The build compiles in that very file, unchanged.
  expect(result.env.OPENBOT_PINNED_DEPLOYMENT).toBe(path);
  expect(readFileSync(path, "utf8")).toBe(bytes);
  const record = JSON.parse(
    readFileSync(join(dir, "build-version.json"), "utf8"),
  );
  expect(record.pinnedImages).toBe("v0.3.0");
  expect(record.pinnedImagesSha256).toBe(sha256(bytes));

  const other = given({ ...images, commit: OTHER_SHA });
  expect(() =>
    plan(desktop(stable), run, "darwin", native, other.path),
  ).toThrow(/Sign the release from its tag/);
  const wrong = given({ ...images, version: "v0.2.9" });
  expect(() =>
    plan(desktop(stable), run, "darwin", native, wrong.path),
  ).toThrow(/names v0.2.9, not v0.3.0/);

  // Empty is not set: the release's own is downloaded, and its digest recorded.
  const downloaded = desktop(stable);
  const release = stableRelease();
  const pinned = plan(downloaded, release.run, "darwin", native, "");
  expect(release.calls[0]?.slice(0, 3)).toEqual([
    "gh",
    "release",
    "download",
  ]);
  expect(
    JSON.parse(readFileSync(join(downloaded, "build-version.json"), "utf8"))
      .pinnedImagesSha256,
  ).toBe(
    sha256(readFileSync(pinned.env.OPENBOT_PINNED_DEPLOYMENT as string)),
  );
});

test("a stock stable release is still built from no images and asks GitHub nothing", () => {
  const { run, calls } = fakeRun();
  const result = plan(desktop(stable), run);
  expect(result.images).toBeNull();
  expect(result.env.OPENBOT_PINNED_DEPLOYMENT).toBeUndefined();
  expect(calls).toEqual([]);
});

test("a native build refuses a signing overlay with no downloads-mirror feed to put its own beside", () => {
  const dir = desktop(stable);
  const overlay = "src-tauri/tauri.macos-signing.conf.json";
  const signing = JSON.parse(real(overlay));
  signing.plugins.updater.endpoints = [
    "https://github.com/CopilotKit/OpenBot/releases/latest/download/latest.json",
  ];
  writeFileSync(join(dir, overlay), JSON.stringify(signing));
  const { run } = stableRelease();
  const native = nativeFor("darwin", "arm64", MAC_CI_POLICY);
  expect(() => plan(dir, run, "darwin", native)).toThrow(
    /names no \/latest\/latest\.json feed/,
  );
  expect(
    nativeFeed(
      "https://mirror.example.test/openbot/latest/latest.json",
      "x86_64-pc-windows-msvc",
    ),
  ).toBe(
    "https://mirror.example.test/openbot/native/desktop/x86_64-pc-windows-msvc/latest/latest.json",
  );
});

test("a native build refuses a half-named, changed or foreign parts policy before anything is built", () => {
  const dir = desktop(stable);
  const mac = policyEnvFor(MAC_CI_POLICY);
  expect(() =>
    nativeBuild("darwin", "arm64", { [policyEnv]: mac[policyEnv] }),
  ).toThrow(/needs both/);
  expect(() =>
    nativeBuild("darwin", "arm64", { [policyPinEnv]: mac[policyPinEnv] }),
  ).toThrow(/needs both/);
  expect(() =>
    nativeBuild("darwin", "arm64", { ...mac, [policyPinEnv]: "bad-pin" }),
  ).toThrow(/needs both/);
  // Not the approved bytes.
  expect(() =>
    nativeBuild("darwin", "arm64", { ...mac, [policyPinEnv]: "0".repeat(64) }),
  ).toThrow(/differs from its approved SHA-256/);
  // Another host target's policy.
  expect(() =>
    nativeBuild("darwin", "arm64", policyEnvFor(WINDOWS_CI_POLICY)),
  ).toThrow(/is for x86_64-pc-windows-msvc, not aarch64-apple-darwin/);
  expect(() => nativeBuild("win32", "x64", mac)).toThrow(
    /is for aarch64-apple-darwin, not x86_64-pc-windows-msvc/,
  );
  // No native build for these.
  for (const [platform, arch] of [
    ["darwin", "x64"],
    ["win32", "arm64"],
  ] as const) {
    expect(() => nativeBuild(platform, arch, mac)).toThrow(
      /Apple silicon Macs or for Windows x64/,
    );
  }
  // A policy that is not there.
  const missing = join(dir, "missing.json");
  expect(() =>
    nativeBuild("darwin", "arm64", {
      [policyEnv]: missing,
      [policyPinEnv]: "a".repeat(64),
    }),
  ).toThrow(/ENOENT/);
  // And the plan holds a native build to its own platform.
  const { run } = fakeRun();
  const native = nativeBuild("darwin", "arm64", mac);
  expect(() => plan(dir, run, "win32", native)).toThrow(
    /cannot be a win32\/x64 build/,
  );
});

test("the native Windows build names its target and identifier, carries no native-vnext, and updates from its native feed", () => {
  const dir = desktop(stable);
  const { run } = stableRelease();
  const native = nativeFor("win32", "x64", WINDOWS_CI_POLICY);
  expect(native.target).toBe("x86_64-pc-windows-msvc");
  const result = plan(dir, run, "win32", native);
  expect(result.target).toBe("x86_64-pc-windows-msvc");
  expect(result.updater).toBe(true);
  expect(result.configs[0]).toBe(PINNED_OVERLAY);
  expect(result.configs.slice(-2)).toEqual([
    "src-tauri/tauri.native-vnext-windows.conf.json",
    JSON.stringify({
      identifier: "ai.copilotkit.openbot.desktop.native.embedded-postgres",
    }),
  ]);
  // NSIS only, and no resources: the installer is the app and what stock ships beside it.
  expect(
    JSON.parse(real("src-tauri/tauri.native-vnext-windows.conf.json")),
  ).toEqual({ bundle: { targets: ["nsis"], createUpdaterArtifacts: false } });
  const overlay = JSON.parse(readFileSync(join(dir, PINNED_OVERLAY), "utf8"));
  const stock = JSON.parse(real("src-tauri/tauri.windows-signing.conf.json"));
  // The stock key and passive install; the Windows host target's native feed alone.
  expect(overlay.plugins.updater).toEqual({
    ...stock.plugins.updater,
    endpoints: [
      "https://downloads.copilotkit.ai/native/desktop/x86_64-pc-windows-msvc/latest/latest.json",
    ],
    requireSignedVersion: true,
  });
  expect(
    buildEnv({ PATH: "/bin", TAURI_SIGNING_PRIVATE_KEY: "fixture" }, result),
  ).toEqual({
    PATH: "/bin",
    TAURI_SIGNING_PRIVATE_KEY: "fixture",
    OPENBOT_PINNED_DEPLOYMENT: join(dir, "work", "container-images.json"),
    [policyEnv]: native.policy,
    [policyPinEnv]: native.pin,
  });
});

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
    expect(workflow.on[trigger]?.inputs.native).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(workflow.on[trigger]?.inputs["native-guest-stage"]).toBeUndefined();
  }
  expect(workflow.jobs.sign.environment).toBe("macos-signing");
  expect(workflow.jobs.sign.permissions).toEqual({
    contents: "read",
    actions: "read",
  });
  // A native build compiles in the checked-in CI policy; nothing is staged or downloaded for it.
  const native = others.find((step) => step.id === "native");
  expect(native?.if).toBe(
    "inputs.native == true && matrix.platform.arch == 'arm64'",
  );
  expect(native?.run).toContain(
    '"$PWD/desktop/src-tauri/native-parts-policy.ci.json"',
  );
  expect(workflow.jobs.sign["runs-on"]).toContain(
    `${native?.if} && 'depot-macos-27' || matrix.platform.runner`,
  );
  expect(workflow.jobs.publish.if).toContain("inputs.native != true");
  const upload = others.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  // Only a native build whose release gate ran and passed is named `release`, the one name Native
  // part publish's desktop feed takes; the CI-policy qualification build is `qualified`. The feed
  // takes it by its Rust target (scripts/native-part-publish.test.ts runs the two together).
  expect(upload?.with?.name).toContain(
    "steps.native.outputs.release == 'true' && 'openbot-native-macos-release' || 'openbot-native-macos-qualified', matrix.platform.rust-target",
  );
  const gate = others.find((step) => step.name === "Native parts release gate");
  expect(gate?.if).toBe("steps.native.outputs.release == 'true'");
  expect(others.indexOf(gate as (typeof others)[number])).toBeLessThan(
    others.indexOf(upload as (typeof others)[number]),
  );
  expect(build?.env?.[policyEnv]).toBe(
    expression("steps.native.outputs.policy"),
  );
  expect(build?.env?.[policyPinEnv]).toBe(
    expression("steps.native.outputs.pin"),
  );
  const text = JSON.stringify(workflow);
  for (const gone of [
    "OPENBOT_NATIVE_MAC_STAGE_SPEC",
    "OPENBOT_NATIVE_MAC_INPUT",
    "OPENBOT_BUNDLED_NATIVE_VNEXT",
    "native_guest",
  ]) {
    expect(text).not.toContain(gone);
  }
  // The image it checks holds no native-vnext, and the app's preflight passes.
  const verify = others.find(
    (step) => step.name === "Verify the app is built for its architecture",
  );
  expect(verify?.env?.NATIVE).toBe(
    expression("steps.native.outputs.policy != ''"),
  );
  expect(verify?.run).toContain(
    'test ! -e "$app/Contents/Resources/native-vnext"',
  );
  expect(verify?.run).toContain("--self-contained-native-preflight");
});

// The Windows counterpart: a native installer built with the checked-in Windows CI policy, its
// bundle under the named target, and never attached to a release.
test("Desktop Windows signing builds a native installer with the Windows CI policy and never attaches it", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../../.github/workflows/desktop-signing.yml"),
      "utf8",
    ),
  ) as {
    on: Record<
      string,
      { inputs: Record<string, { type: string; default: boolean }> }
    >;
    jobs: Record<
      string,
      {
        if?: string;
        env?: Record<string, string>;
        steps?: {
          id?: string;
          name?: string;
          run?: string;
          if?: string;
          env?: Record<string, string>;
          with?: Record<string, string>;
        }[];
      }
    >;
  };
  for (const trigger of ["workflow_dispatch", "workflow_call"]) {
    expect(workflow.on[trigger]?.inputs.native).toMatchObject({
      type: "boolean",
      default: false,
    });
  }
  const sign = workflow.jobs.sign;
  const steps = sign?.steps ?? [];
  const native = steps.find((step) => step.id === "native");
  expect(native?.if).toBe("inputs.native == true");
  expect(native?.run).toContain(
    '"$PWD/desktop/src-tauri/native-parts-policy.windows.ci.json"',
  );
  const build = steps.find((step) => step.name === "Build and sign");
  expect(build?.env?.[policyEnv]).toBe(
    expression("steps.native.outputs.policy"),
  );
  expect(build?.env?.[policyPinEnv]).toBe(
    expression("steps.native.outputs.pin"),
  );
  expect(sign?.env?.NSIS_BUNDLE).toBe(
    expression(
      "inputs.native == true && 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis' || 'desktop/src-tauri/target/release/bundle/nsis'",
    ),
  );
  const text = JSON.stringify(steps);
  expect(text).not.toContain("target/release/bundle/nsis/*-setup.exe");
  const verify = steps.find(
    (step) => step.name === "Verify the native installer carries only the app",
  );
  expect(verify?.if).toBe("inputs.native == true");
  expect(verify?.run).toContain("native-vnext");
  expect(verify?.run).toContain("--self-contained-native-preflight");
  // Signed for the updater like a stock release build (the native Desktop feed needs the .sig), but
  // never attached to a release.
  expect(workflow.jobs["sign-update"]?.if).not.toContain("native");
  expect(workflow.jobs.publish?.if).toContain("inputs.native != true");
});

/**
 * WHY. The native Windows app is built to update from
 * native/desktop/x86_64-pc-windows-msvc/latest/latest.json, but no run could write that feed: on
 * Windows the updater installs the -setup.exe itself, and only `sign-update` signs it (the updater
 * key is not in `windows-signing`). `sign-update` skipped native builds, the signing job's artifact
 * is `openbot-windows-signed-*` (the feed takes `openbot-native-*` only), and it keeps the installer
 * nested under src-tauri/target/<triple>/... (the feed looks at the top level only). So native
 * Windows apps never got a Desktop update.
 *
 * So this runs the chain from the workflows' own text: the signing job's artifact as
 * download-artifact gives it back, sign-windows-update.sh (with the Tauri CLI's signer and
 * minisign's self-check standing in), `sign-update`'s native collect step and upload, then
 * desktop-feed's download step (GitHub's API answering from local files) and its feed writer.
 */
test("a native Windows release run leaves the artifact the native Desktop feed publishes", () => {
  type Step = {
    id?: string;
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
  };
  type Jobs = Record<
    string,
    { if?: string; env?: Record<string, string>; steps?: Step[] }
  >;
  const repoRoot = join(import.meta.dir, "../..");
  const parse = (path: string) =>
    Bun.YAML.parse(readFileSync(join(repoRoot, path), "utf8")) as {
      env?: Record<string, string>;
      jobs: Jobs;
    };
  const signing = parse(".github/workflows/desktop-signing.yml");
  const publishing = parse(".github/workflows/native-part-publish.yml");
  const dir = mkdtempSync(join(tmpdir(), "native-windows-feed-"));
  temps.push(dir);
  const version = "0.3.0";
  const installer = `OpenBot_${version}_x64-setup.exe`;
  const bash = (script: string, cwd: string, env: Record<string, string>) => {
    const file = join(dir, `step-${Math.random().toString(36).slice(2)}.sh`);
    writeFileSync(file, script);
    const proc = Bun.spawnSync(
      ["bash", "--noprofile", "--norc", "-eo", "pipefail", file],
      { cwd, env: { ...process.env, ...env } },
    );
    return {
      ok: proc.exitCode === 0,
      out: proc.stdout.toString() + proc.stderr.toString(),
    };
  };

  // The signing job's upload, with the native NSIS path, as download-artifact gives it back: paths
  // below the matched files' least common ancestor (desktop/).
  const nsis = /inputs\.native == true && '([^']+)'/.exec(
    signing.jobs.sign?.env?.NSIS_BUNDLE ?? "",
  )?.[1];
  expect(nsis).toBe(
    "desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis",
  );
  const retain = signing.jobs.sign?.steps?.find(
    (step) => step.name === "Retain verified binaries",
  );
  const uploaded = (retain?.with?.path ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line
        .replace(expression("env.NSIS_BUNDLE"), nsis ?? "")
        .replace("*-setup.exe", installer),
    );
  const job = join(dir, "sign-update");
  const installerBytes = Buffer.from(`Authenticode-signed ${installer}`);
  for (const path of uploaded) {
    expect(path.startsWith("desktop/")).toBe(true);
    const at = join(job, "artifacts", path.slice("desktop/".length));
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(
      at,
      path.endsWith("build-version.json")
        ? JSON.stringify({ version, channel: "release" })
        : path.endsWith(installer)
          ? installerBytes
          : "exe",
    );
  }

  // A native installer is signed by sign-update-archive.sh with minisign itself, the version in the
  // trusted comment (requireSignedVersion), and its .sig is base64 of the minisign signature
  // (prehashed Ed25519). Here minisign writes this one, signed with a throwaway key.
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyId = Buffer.from("0123456789abcdef", "hex");
  const signature = signBytes(
    null,
    createHash("blake2b512").update(installerBytes).digest(),
    privateKey,
  );
  const trusted = `timestamp:1\tfile:${installer}\tversion:${version}`;
  const global = signBytes(
    null,
    Buffer.concat([signature, Buffer.from(trusted)]),
    privateKey,
  );
  const minisig = `untrusted comment: signature from tauri secret key\n${Buffer.concat([Buffer.from("ED"), keyId, signature]).toString("base64")}\ntrusted comment: ${trusted}\n${global.toString("base64")}\n`;
  const sig = Buffer.from(minisig).toString("base64");
  const stubs = join(dir, "stubs");
  mkdirSync(stubs);
  writeFileSync(join(dir, "fixture.minisig"), minisig);
  // minisign -S writes the fixture to its -x path (reading the password from standard input); -V
  // stands in for the check against the app's public key.
  writeFileSync(
    join(stubs, "minisign"),
    `#!/bin/bash\nout=""\nsign=false\nwhile [ $# -gt 0 ]; do case "$1" in -S) sign=true ;; -x) out="$2"; shift ;; esac; shift; done\nif $sign; then cat > /dev/null; cp "${join(dir, "fixture.minisig")}" "$out"; fi\nexit 0\n`,
    { mode: 0o755 },
  );
  const step = signing.jobs["sign-update"]?.steps?.find(
    (entry) => entry.name === "Sign and verify against the app's public key",
  );
  expect(step?.env?.NATIVE).toBe(expression("inputs.native == true"));
  const env = {
    PATH: `${stubs}:${process.env.PATH ?? ""}`,
    TAURI_SIGNING_PRIVATE_KEY: Buffer.from("fixture key").toString("base64"),
    NATIVE: "true",
    RUNNER_TEMP: dir,
  };
  const signed = bash(
    `"${join(repoRoot, "desktop/scripts/sign-windows-update.sh")}"`,
    job,
    env,
  );
  expect(signed.out).toContain("Signed");
  expect(signed.ok).toBe(true);

  // sign-update, on a native release run: the installer, its .sig and the build record side by side
  // in one `openbot-native-` artifact.
  const update = signing.jobs["sign-update"]?.steps ?? [];
  const collect = update.find((step) => step.id === "collect");
  expect(collect?.if).toContain("inputs.native == true");
  mkdirSync(join(job, "scripts"));
  writeFileSync(
    join(job, "scripts/release-build-kind.sh"),
    readFileSync(join(repoRoot, "scripts/release-build-kind.sh")),
  );
  const output = join(dir, "github-output");
  writeFileSync(output, "");
  const collected = bash(collect?.run ?? "exit 1", job, {
    ...env,
    GITHUB_OUTPUT: output,
    GITHUB_REF: `refs/tags/v${version}`,
    GITHUB_REF_TYPE: "tag",
    RELEASE_TAG: `v${version}`,
    RUN_ID: "4242",
    RUN_ATTEMPT: "1",
  });
  expect(collected.ok).toBe(true);
  const name = /^name=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
  expect(name).toBe(
    "openbot-native-windows-release-x86_64-pc-windows-msvc-4242-1",
  );
  const upload = update.find(
    (step) =>
      step.uses?.startsWith("actions/upload-artifact@") &&
      step.if?.includes("inputs.native == true"),
  );
  expect(upload?.with?.name).toBe(expression("steps.collect.outputs.name"));
  expect(upload?.with?.path).toBe("native/");
  const zip = join(dir, "artifact.zip");
  expect(
    Bun.spawnSync(["zip", "-q", "-r", "-X", zip, "."], {
      cwd: join(job, "native"),
    }).exitCode,
  ).toBe(0);

  // desktop-feed takes that artifact, picks its installer and writes the Windows feed.
  const feed = publishing.jobs["desktop-feed"]?.steps ?? [];
  const checkout = join(dir, "checkout");
  mkdirSync(join(checkout, "scripts"), { recursive: true });
  const repo = "CopilotKit/OpenBot";
  // The commit the release tag names, which the signing run built, on main.
  const tagged = "c".repeat(40);
  writeFileSync(
    join(dir, "artifact.json"),
    JSON.stringify({
      id: 77,
      name,
      expired: false,
      digest: `sha256:${sha256(readFileSync(zip))}`,
      workflow_run: {
        id: 4242,
        repository_id: 9,
        head_repository_id: 9,
        head_branch: `v${version}`,
        head_sha: tagged,
      },
    }),
  );
  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify({
      id: 4242,
      path: ".github/workflows/desktop-signing.yml",
      status: "completed",
      conclusion: "success",
      event: "workflow_dispatch",
      head_branch: `v${version}`,
      head_sha: tagged,
    }),
  );
  writeFileSync(join(dir, "tag.json"), JSON.stringify({ sha: tagged }));
  writeFileSync(
    join(dir, "compare.json"),
    JSON.stringify({ status: "identical", behind_by: 0 }),
  );
  writeFileSync(
    join(checkout, "scripts/gh.sh"),
    [
      "set -euo pipefail",
      `case "$1 $2" in`,
      `  "api repos/${repo}/actions/artifacts/77/zip") cat "${zip}" ;;`,
      `  "api repos/${repo}/actions/artifacts/77") cat "${join(dir, "artifact.json")}" ;;`,
      `  "api repos/${repo}/actions/runs/4242") cat "${join(dir, "run.json")}" ;;`,
      `  "api repos/${repo}/commits/refs/tags/v${version}") cat "${join(dir, "tag.json")}" ;;`,
      `  "api repos/${repo}/compare/${tagged}...refs/heads/main") cat "${join(dir, "compare.json")}" ;;`,
      `  *) echo "no answer for $*" >&2; exit 1 ;;`,
      "esac",
      "",
    ].join("\n"),
  );
  const download = feed.find(
    (step) => step.name === "Download the native signing run's updater archive",
  );
  writeFileSync(join(dir, "download.rb"), download?.run ?? "");
  const feedTemp = join(dir, "feed-temp");
  mkdirSync(feedTemp);
  const feedOutput = join(dir, "feed-output");
  writeFileSync(feedOutput, "");
  const feedEnv = {
    GITHUB_REPOSITORY: repo,
    GITHUB_REPOSITORY_ID: "9",
    GITHUB_OUTPUT: feedOutput,
    RUNNER_TEMP: feedTemp,
    HOST_TARGET: "x86_64-pc-windows-msvc",
    DESKTOP_VERSION: version,
    RUN_ID: "4242",
    ARTIFACT_ID: "77",
  };
  const picked = Bun.spawnSync(["ruby", join(dir, "download.rb")], {
    cwd: checkout,
    env: { ...process.env, ...feedEnv },
  });
  expect(picked.stderr.toString()).toBe("");
  const archive = /^path=(.*)$/m.exec(readFileSync(feedOutput, "utf8"))?.[1];
  expect(archive?.endsWith(`/${installer}`)).toBe(true);
  // The feed writer checks the .sig against the updater key the signing build commits: a checkout
  // whose Windows signing config holds the throwaway key above.
  const feedRoot = join(dir, "feed-root");
  mkdirSync(join(feedRoot, "desktop/scripts"), { recursive: true });
  mkdirSync(join(feedRoot, "desktop/src-tauri"), { recursive: true });
  writeFileSync(
    join(feedRoot, "CHANGELOG.md"),
    readFileSync(join(repoRoot, "CHANGELOG.md")),
  );
  writeFileSync(
    join(feedRoot, "desktop/scripts/publish-native-desktop-update.rb"),
    readFileSync(
      join(repoRoot, "desktop/scripts/publish-native-desktop-update.rb"),
    ),
  );
  const rawPublicKey = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  const publicKeyText = `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), keyId, rawPublicKey]).toString("base64")}\n`;
  writeFileSync(
    join(feedRoot, "desktop/src-tauri/tauri.windows-signing.conf.json"),
    JSON.stringify({
      plugins: {
        updater: { pubkey: Buffer.from(publicKeyText).toString("base64") },
      },
    }),
  );
  const write = feed.find((step) => step.name === "Write the feed");
  const written = bash(write?.run ?? "exit 1", feedRoot, {
    ...feedEnv,
    ARCHIVE: archive ?? "",
    DOWNLOADS_ORIGIN: publishing.env?.DOWNLOADS_ORIGIN ?? "",
  });
  expect(written.ok).toBe(true);
  const latest = JSON.parse(
    readFileSync(
      join(
        feedTemp,
        "layout/native/desktop/x86_64-pc-windows-msvc/latest/latest.json",
      ),
      "utf8",
    ),
  );
  expect(latest.version).toBe(version);
  expect(latest.platforms).toEqual({
    "windows-x86_64": {
      signature: sig,
      url: `https://downloads.copilotkit.ai/native/desktop/x86_64-pc-windows-msvc/${version}/${installer}`,
    },
  });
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
