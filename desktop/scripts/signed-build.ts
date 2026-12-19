/**
 * Builds a signed installer the same way desktop-build.yml builds the unsigned one it replaces.
 *
 * The signing workflows build their own app, so a signed installer is a separate build from the
 * ad-hoc one a release first carries. It must still be the same product:
 *
 * - A candidate or beta is pinned to the images its release was published with. The release's own
 *   `container-images.json` is compiled in through `OPENBOT_PINNED_DEPLOYMENT`, exactly as
 *   desktop-build.yml pins the unsigned candidate, so whoever installs the signed candidate runs
 *   the images the final will ship. build.rs refuses a manifest from another commit.
 * - A pinned build carries no updater. It never asks `releases/latest` for anything, and it makes
 *   no updater archive, so the updater key never signs one. The signing overlay is copied without
 *   its updater for that build.
 * - The Intelligence CLI is bundled whenever the tree can bundle one, as desktop-build.yml does.
 * - A Mac or Windows build bundles the 1Password helper whenever the tree has its overlay, built
 *   for the build's architecture and signed before the app is built. A Mac helper is always
 *   signed: with the Developer ID, or ad hoc with a warning when APPLE_SIGNING_IDENTITY is empty.
 *   A Windows helper is signed with Key Vault when WINDOWS_SIGNING=keyvault, and otherwise the
 *   build says it is not signed. The helper is built for darwin/arm64, darwin/x64 and win32/x64,
 *   and any other pair is refused before anything runs.
 * - A Mac build names its Rust target, so both architectures build on one Apple silicon runner:
 *   `x86_64-apple-darwin` for Intel, `aarch64-apple-darwin` for Apple silicon. The bundle is then
 *   under `src-tauri/target/<target>/release/bundle`. The CLI bundle and its Node runtime are
 *   assembled for the same architecture.
 * - An approved native Apple silicon build stages a thin Self-Contained bundle before Tauri
 *   runs. The separate guest disk stays outside the installer.
 * - An approved native Windows x64 build (OPENBOT_NATIVE_WINDOWS_STAGE_SPEC and its SHA-256) stages
 *   the same thin bundle for `x86_64-pc-windows-msvc`, on a Mac that cross-builds the NSIS
 *   installer. It names that target, carries no updater, and never carries the guest disk.
 *
 * Usage, from anywhere, after desktop-version.ts has written desktop/build-version.json:
 *
 *   bun desktop/scripts/signed-build.ts <darwin|win32> <arm64|x64> <overlay> [tauri build args...]
 *
 * `overlay` is the signing overlay, relative to desktop/. Writes `pinned` (the release tag, or
 * empty) and `updater` (`true` or `false`) to $GITHUB_OUTPUT when it is set.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isPrerelease } from "../../scripts/release-version";
import { fullJitter } from "../../shared/retry-wait";
import { plan as helperPlan } from "./onepassword-helper";

export type Platform = "darwin" | "win32";
export type Arch = "arm64" | "x64";

export type Runner = (
  cmd: string[],
  cwd: string,
) => { code: number; stdout: string; stderr: string };

export type Plan = {
  /** The Rust target triple Tauri builds for, or null to build for the runner's own. */
  target: string | null;
  /** The release this build is pinned to, or null for an ordinary build. */
  pinned: string | null;
  /** Whether the build carries the updater and makes updater archives. */
  updater: boolean;
  /** The config paths and inline overrides in the order Tauri merges them. */
  configs: string[];
  /** Set for the build. */
  env: Record<string, string>;
  /** Removed from the build's environment. */
  unset: string[];
};

export const CLI_OVERLAY = "src-tauri/tauri.bundled-cli.conf.json";
export const HELPER_OVERLAY = "src-tauri/tauri.onepassword-helper.conf.json";
export const PINNED_OVERLAY = "src-tauri/tauri.signed-pinned.conf.json";
const BUILD_VERSION_OVERLAY = "src-tauri/tauri.build-version.conf.json";
const NATIVE_MAC_OVERLAY = "src-tauri/tauri.native-vnext-macos.conf.json";
const NATIVE_MAC_SPEC = "OPENBOT_NATIVE_MAC_STAGE_SPEC";
const NATIVE_MAC_SPEC_PIN = "OPENBOT_NATIVE_MAC_STAGE_SPEC_SHA256";
const NATIVE_WINDOWS_OVERLAY = "src-tauri/tauri.native-vnext-windows.conf.json";
const NATIVE_WINDOWS_SPEC = "OPENBOT_NATIVE_WINDOWS_STAGE_SPEC";
const NATIVE_WINDOWS_SPEC_PIN = "OPENBOT_NATIVE_WINDOWS_STAGE_SPEC_SHA256";
const NATIVE_FLAG = "OPENBOT_BUNDLED_NATIVE_VNEXT";
const NATIVE_TARGET = "aarch64-apple-darwin";
const NATIVE_WINDOWS_TARGET = "x86_64-pc-windows-msvc";
const NATIVE_PROVIDER = "embedded-postgres";
const NATIVE_MAC_IDENTIFIER = `ai.copilotkit.openbot.desktop.native.${NATIVE_PROVIDER}`;
// The Windows native build is the same native product, under the same identifier as the Mac one.
const NATIVE_WINDOWS_IDENTIFIER = NATIVE_MAC_IDENTIFIER;
const NATIVE_POLICY = "computer-vm/guest-delivery.json";
const NATIVE_GUEST = "computer-vm/base.qcow2";
const SHA256 = /^[0-9a-f]{64}$/;
const UPDATER_KEYS = [
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
];

type Json = Record<string, unknown>;

/**
 * The Rust target a signed build names. Every Mac build names one, so the Intel app is built on the
 * Apple silicon runner as Tauri documents (`--target x86_64-apple-darwin`), and both architectures
 * leave their bundle in the same place, `target/<triple>/release/bundle`. Windows builds for the
 * runner it is on, as before.
 */
export function rustTarget(platform: Platform, arch: Arch): string | null {
  if (platform !== "darwin") return null;
  return arch === "x64" ? "x86_64-apple-darwin" : "aarch64-apple-darwin";
}

function object(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path: string): Json {
  return parseJson(readFileSync(path, "utf8"), path);
}

function parseJson(bytes: string, path: string): Json {
  const value: unknown = JSON.parse(bytes);
  if (!object(value)) throw new Error(`${path} is not a JSON object.`);
  return value;
}

function digest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function pinnedStagePath(
  label: string,
  root: string,
  name: string,
  directory: boolean,
) {
  const path = resolve(root, name);
  if (isAbsolute(name) || !path.startsWith(root + sep)) {
    throw new Error(
      `Native ${label} stage path must stay inside the stage spec directory.`,
    );
  }
  const entry = lstatSync(path);
  if (
    realpathSync(path) !== path ||
    !(directory ? entry.isDirectory() : entry.isFile())
  ) {
    throw new Error(
      `Native ${label} stage inputs must be regular files and directories without symlinks.`,
    );
  }
  return path;
}

type NativeStage = { manifestPin: string; cleanup: () => void };

export function prepareNativeMacStage(
  desktop: string,
  platform: Platform,
  arch: Arch,
  env: Record<string, string | undefined>,
): NativeStage | undefined {
  const specPath = env[NATIVE_MAC_SPEC];
  const specPin = env[NATIVE_MAC_SPEC_PIN];
  if (!specPath && !specPin) return;
  if (!specPath || !specPin || !SHA256.test(specPin)) {
    throw new Error(
      "Native Mac staging needs both a stage spec and its approved SHA-256.",
    );
  }
  if (
    platform !== "darwin" ||
    arch !== "arm64" ||
    process.platform !== "darwin" ||
    process.arch !== "arm64"
  ) {
    throw new Error("Native Mac staging requires an Apple Silicon Mac build.");
  }
  return prepareNativeStage(desktop, "Mac", NATIVE_TARGET, specPath, specPin);
}

/**
 * The Windows x64 thin native stage: the same spec, staging script and receipt as the Mac one, for
 * `x86_64-pc-windows-msvc`. The installer carries the native host resources and the guest policy,
 * never the guest disk (NSIS cannot hold it, and the app downloads it). The staging script uses
 * macOS tools, so the stage is made on a Mac that cross-builds the Windows installer.
 */
export function prepareNativeWindowsStage(
  desktop: string,
  platform: Platform,
  arch: Arch,
  env: Record<string, string | undefined>,
): NativeStage | undefined {
  const specPath = env[NATIVE_WINDOWS_SPEC];
  const specPin = env[NATIVE_WINDOWS_SPEC_PIN];
  if (!specPath && !specPin) return;
  if (!specPath || !specPin || !SHA256.test(specPin)) {
    throw new Error(
      "Native Windows staging needs both a stage spec and its approved SHA-256.",
    );
  }
  if (platform !== "win32" || arch !== "x64") {
    throw new Error("Native Windows staging requires a Windows x64 build.");
  }
  if (process.platform !== "darwin") {
    throw new Error(
      "Native Windows staging runs on a Mac that cross-builds the Windows installer.",
    );
  }
  return prepareNativeStage(
    desktop,
    "Windows",
    NATIVE_WINDOWS_TARGET,
    specPath,
    specPin,
  );
}

function prepareNativeStage(
  desktop: string,
  label: string,
  nativeTarget: string,
  specPath: string,
  specPin: string,
): NativeStage {
  const path = resolve(specPath);
  const root = dirname(path);
  const specEntry = lstatSync(path);
  const rootEntry = lstatSync(root);
  if (
    !specEntry.isFile() ||
    !rootEntry.isDirectory() ||
    realpathSync(path) !== path ||
    specEntry.uid !== process.getuid?.() ||
    rootEntry.uid !== process.getuid?.() ||
    (specEntry.mode & 0o077) !== 0 ||
    (rootEntry.mode & 0o077) !== 0
  ) {
    throw new Error(
      `Native ${label} stage spec and its directory must be private and owned by this user.`,
    );
  }
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== specPin) {
    throw new Error(
      `Native ${label} stage spec differs from its approved SHA-256.`,
    );
  }
  const spec = parseJson(bytes.toString("utf8"), path);
  const {
    target,
    source_sha,
    review_sha256,
    bundled_resources,
    bundled_manifest_sha256,
    policy_file,
    policy_sha256,
  } = spec;
  if (
    Object.keys(spec).length !== 8 ||
    spec.version !== 1 ||
    target !== nativeTarget ||
    typeof source_sha !== "string" ||
    !/^[0-9a-f]{40}$/.test(source_sha) ||
    typeof review_sha256 !== "string" ||
    !SHA256.test(review_sha256) ||
    typeof bundled_resources !== "string" ||
    typeof policy_file !== "string" ||
    typeof bundled_manifest_sha256 !== "string" ||
    !SHA256.test(bundled_manifest_sha256) ||
    typeof policy_sha256 !== "string" ||
    !SHA256.test(policy_sha256)
  ) {
    throw new Error(`Invalid native ${label} stage spec.`);
  }
  const bundled = pinnedStagePath(label, root, bundled_resources, true);
  const policy = pinnedStagePath(label, root, policy_file, false);
  const resourceRoot = join(desktop, "src-tauri", "native-vnext");
  const stagingRoot = join(desktop, "src-tauri", "target");
  mkdirSync(stagingRoot, { recursive: true });
  if (realpathSync(stagingRoot) !== resolve(stagingRoot)) {
    throw new Error(
      `Native ${label} staging needs a local target directory without symlinks.`,
    );
  }
  const lock = join(stagingRoot, ".native-vnext-stage-lock");
  mkdirSync(lock, { mode: 0o700 });

  let scratch: string | undefined;
  let installed: Stats | undefined;
  const cleanup = () => {
    try {
      if (installed) {
        const current = lstatSync(resourceRoot, { throwIfNoEntry: false });
        if (current?.dev !== installed.dev || current.ino !== installed.ino) {
          throw new Error(
            `Native ${label} resource stage changed during the build.`,
          );
        }
        rmSync(resourceRoot, { recursive: true });
      }
    } finally {
      try {
        if (scratch) rmSync(scratch, { recursive: true });
      } finally {
        rmdirSync(lock);
      }
    }
  };

  try {
    if (lstatSync(resourceRoot, { throwIfNoEntry: false })) {
      throw new Error(`Native ${label} resource stage already exists.`);
    }
    scratch = mkdtempSync(join(stagingRoot, ".native-guest-stage-"));
    const result = Bun.spawnSync(
      [
        "/usr/bin/ruby",
        join(desktop, "scripts", "stage-native-guest-pilot.rb"),
        bundled,
        bundled_manifest_sha256,
        policy,
        policy_sha256,
        scratch,
      ],
      {
        cwd: desktop,
        env: { PATH: "/usr/bin:/bin" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `Native ${label} guest staging failed: ${result.stderr.toString().trim()}`,
      );
    }
    const pair = join(scratch, "paired");
    const thin = join(pair, "thin", NATIVE_PROVIDER);
    const receipt = readJson(join(pair, "receipt.json"));
    const manifestPin = receipt.thin_manifest_sha256;
    if (
      receipt.target !== nativeTarget ||
      receipt.provider !== NATIVE_PROVIDER ||
      receipt.bundled_manifest_sha256 !== bundled_manifest_sha256 ||
      receipt.policy_sha256 !== policy_sha256 ||
      typeof manifestPin !== "string" ||
      !SHA256.test(manifestPin) ||
      digest(join(thin, "manifest.json")) !== manifestPin ||
      digest(join(thin, NATIVE_POLICY)) !== policy_sha256 ||
      lstatSync(join(thin, NATIVE_GUEST), { throwIfNoEntry: false })
    ) {
      throw new Error(
        `Native ${label} guest staging receipt does not match the thin resources.`,
      );
    }
    if (lstatSync(resourceRoot, { throwIfNoEntry: false })) {
      throw new Error(`Native ${label} resource stage already exists.`);
    }
    const stage = lstatSync(thin);
    renameSync(thin, resourceRoot);
    installed = stage;
    rmSync(scratch, { recursive: true });
    scratch = undefined;
    return { manifestPin, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function runChecked(run: Runner, cmd: string[], cwd: string): string {
  const result = run(cmd, cwd);
  if (result.code !== 0) {
    throw new Error(`${cmd.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/**
 * gh's words when GitHub's API failed for a moment, as scripts/gh.sh reads them
 * (scripts/ci-downloads.test.ts holds this copy to its words).
 */
const GH_TRANSIENT =
  /HTTP (5[0-9][0-9]|408|429)|rate limit|abuse detection|error connecting to|connection (reset|refused)|i\/o timeout|TLS handshake timeout|no such host|unexpected EOF|unexpected end of JSON input|looking for beginning of value|context deadline exceeded|timed out|server error/i;

/**
 * A gh command, tried again the way scripts/gh.sh tries it: a Windows signing runner may have no
 * bash to run the script with. A 5xx, a rate limit or a dropped connection is tried again, 4 times in
 * all, after a random wait up to 5, 10 and 20 seconds (full jitter); a rate limit waits at least 60,
 * plus up to a tenth more at random. Anything else fails at once. Every release job asks GitHub at
 * once, so a fixed beat would bring them all back together.
 */
function runGh(
  run: Runner,
  cmd: string[],
  cwd: string,
  wait = (seconds: number) => Bun.sleepSync(seconds * 1000),
  random: () => number = Math.random,
): string {
  for (let attempt = 1, delay = 5; ; attempt++, delay *= 2) {
    const result = run(cmd, cwd);
    if (result.code === 0) return result.stdout;
    if (attempt >= 4 || !GH_TRANSIENT.test(result.stderr))
      throw new Error(`${cmd.join(" ")} failed: ${result.stderr.trim()}`);
    const least = Math.max(delay, 60);
    wait(
      /rate limit/i.test(result.stderr)
        ? least + fullJitter(least / 10, random())
        : fullJitter(delay, random()),
    );
  }
}

/** The overlay without the updater: no `plugins.updater` and no updater archives. */
export function withoutUpdater(overlay: Json): Json {
  const copy = structuredClone(overlay);
  if (object(copy.plugins)) {
    delete copy.plugins.updater;
    if (Object.keys(copy.plugins).length === 0) delete copy.plugins;
  }
  if (object(copy.bundle)) delete copy.bundle.createUpdaterArtifacts;
  return copy;
}

/**
 * The signing settings `main` reads from the job: the Developer ID a Mac build signs with
 * (APPLE_SIGNING_IDENTITY, trimmed, so empty when unset or blank), and whether a Windows build
 * signs the 1Password helper with Key Vault (WINDOWS_SIGNING=keyvault, exactly). Each applies to
 * its own platform only.
 */
export function signingFromEnv(
  platform: Platform,
  env: Record<string, string | undefined>,
): { signingIdentity: string; windowsSigning: boolean } {
  return {
    signingIdentity:
      platform === "darwin" ? (env.APPLE_SIGNING_IDENTITY ?? "").trim() : "",
    windowsSigning: platform === "win32" && env.WINDOWS_SIGNING === "keyvault",
  };
}

/**
 * Decides how a signed installer is built, and prepares what that needs: the pinned manifest,
 * the overlay without its updater, the bundled CLI and the 1Password helper.
 */
export function planSignedBuild(options: {
  desktop: string;
  platform: Platform;
  arch: Arch;
  overlay: string;
  repository: string;
  workDir: string;
  bun: string;
  run: Runner;
  /** Whether the approved native Mac resource stage is ready for Tauri. */
  nativeMac?: boolean;
  /** Whether the approved native Windows x64 resource stage is ready for Tauri. */
  nativeWindows?: boolean;
  /**
   * The Developer ID a Mac build signs with. The bundled CLI's binaries and the 1Password helper are
   * signed with it. Without one, or with one that is only whitespace, the helper is still signed,
   * ad hoc, and the CLI is not.
   */
  signingIdentity?: string;
  /**
   * Whether a Windows build signs the 1Password helper with Key Vault (sign-windows.ps1). Tauri's
   * signCommand signs only what Tauri builds, not its resources.
   */
  windowsSigning?: boolean;
  /** Where warnings go. Default: stderr. */
  log?: (line: string) => void;
  /** Waits between tries of a gh call, in seconds. Default: sleeps. */
  wait?: (seconds: number) => void;
  /** A draw in [0, 1) for each of those waits (`runGh`). Default: Math.random. */
  random?: () => number;
}): Plan {
  const { desktop, platform, arch, overlay, repository, workDir, run } =
    options;
  const log = options.log ?? ((line: string) => console.warn(line));
  // A blank identity is no identity: codesign would look " " up in the keychain.
  const signingIdentity = (options.signingIdentity ?? "").trim();
  // The helper's build refuses a pair it is not built for (win32/arm64). Asked here, before any
  // download or build, so such a run stops at once rather than after the CLI is bundled.
  const helper = existsSync(join(desktop, HELPER_OVERLAY))
    ? join(
        desktop,
        "src-tauri",
        "onepassword-helper",
        basename(helperPlan(platform, arch).output),
      )
    : null;
  const recordPath = join(desktop, "build-version.json");
  const record = readJson(recordPath);
  const version = String(record.version ?? "");
  const plan: Plan = {
    target: rustTarget(platform, arch),
    pinned: null,
    updater: false,
    configs: [],
    env: {},
    unset: [],
  };

  // A release build of a candidate or beta. An internal build is named after its commit and has
  // no release to pin to.
  if (record.channel === "release" && isPrerelease(version)) {
    const tag = `v${version}`;
    if (!repository) {
      throw new Error(
        `${tag} is a candidate, and pinning it needs GITHUB_REPOSITORY to find its release.`,
      );
    }
    mkdirSync(workDir, { recursive: true });
    runGh(
      run,
      [
        // retried: runGh, as scripts/gh.sh
        "gh",
        "release",
        "download",
        tag,
        "--repo",
        repository,
        "--pattern",
        "container-images.json",
        "--dir",
        workDir,
        "--clobber",
      ],
      desktop,
      options.wait,
      options.random,
    );
    const manifestPath = join(workDir, "container-images.json");
    const manifest = readJson(manifestPath);
    if (manifest.version !== tag) {
      throw new Error(
        `The container-images.json on ${tag} names ${String(manifest.version)}, not ${tag}.`,
      );
    }
    if (manifest.commit !== record.sourceSha) {
      throw new Error(
        `The container-images.json on ${tag} was built from ${String(manifest.commit)}, but this build is ${String(record.sourceSha)}. Sign the release from its tag.`,
      );
    }
    plan.pinned = tag;
    plan.env.OPENBOT_PINNED_DEPLOYMENT = manifestPath;
    plan.unset.push(...UPDATER_KEYS);
    writeFileSync(
      recordPath,
      `${JSON.stringify({ ...record, pinned: tag }, null, 2)}\n`,
    );
  }

  if (options.nativeWindows) {
    if (platform !== "win32" || arch !== "x64") {
      throw new Error("Native Windows staging requires a Windows x64 build.");
    }
    // Named, so the native build checks its resources for this target wherever it is built.
    plan.target = NATIVE_WINDOWS_TARGET;
  }

  const signing = readJson(join(desktop, overlay));
  if (plan.pinned || options.nativeMac || options.nativeWindows) {
    writeFileSync(
      join(desktop, PINNED_OVERLAY),
      `${JSON.stringify(withoutUpdater(signing), null, 2)}\n`,
    );
    plan.configs.push(PINNED_OVERLAY);
    if (!plan.pinned) plan.unset.push(...UPDATER_KEYS);
  } else {
    plan.configs.push(overlay);
    plan.updater = object(signing.plugins) && "updater" in signing.plugins;
  }
  plan.configs.push(BUILD_VERSION_OVERLAY);

  // A tree from before the bundled CLI existed has no overlay to add it, and builds without one,
  // as desktop-build.yml does. cli-bundle.ts records the CLI in build-version.json, after the pin
  // above, so the record keeps both.
  if (existsSync(join(desktop, CLI_OVERLAY))) {
    runChecked(
      run,
      [options.bun, join(desktop, "scripts", "cli-bundle.ts"), platform, arch],
      desktop,
    );
    // Notarization refuses any Mach-O in the app that is not signed with a Developer ID, hardened
    // and timestamped, and Tauri signs none of its resources: Node ships with get-task-allow, and
    // npm installs native modules signed for the Mac App Store. Signed here, before the build pins
    // the runtime's digest, since signing rewrites the file.
    if (platform === "darwin" && signingIdentity) {
      runChecked(
        run,
        [
          join(desktop, "scripts", "sign-cli-bundle.sh"),
          join(desktop, "src-tauri", "cli-bundle"),
          signingIdentity,
          join(desktop, "src-tauri", "cli-bundle.entitlements.plist"),
        ],
        desktop,
      );
    }
    plan.configs.push(CLI_OVERLAY);
    plan.env.OPENBOT_BUNDLED_CLI = "1";
  }

  // The 1Password helper, a resource like the CLI. A tree from before it existed has no overlay for
  // it. onepassword-helper.ts builds it for this architecture, the Intel one cross-built on the
  // Apple silicon runner, into src-tauri/onepassword-helper/ (its HELPER_OUTPUT, the same folder
  // `helper` names). It is signed here, before the build pins its digest (build.rs), since signing
  // rewrites the file: hardened runtime and the one entitlement that lets it load 1Password's own
  // library, with the Developer ID and a secure timestamp when there is one. Without an identity
  // it is signed ad hoc, as local-build.sh and desktop-build.yml sign it, never left unsigned or
  // without the hardened runtime. On Windows, when WINDOWS_SIGNING=keyvault, it is signed with Key
  // Vault by sign-windows.ps1, which reads its configuration from the job's environment and gets
  // its own token through the job's az login.
  if (helper) {
    runChecked(
      run,
      [
        options.bun,
        join(desktop, "scripts", "onepassword-helper.ts"),
        platform,
        arch,
      ],
      desktop,
    );
    if (platform === "darwin") {
      if (!signingIdentity) {
        log(
          "Warning: APPLE_SIGNING_IDENTITY is empty, so the 1Password helper is signed ad hoc, not with a Developer ID. Notarization refuses it.",
        );
      }
      runChecked(
        run,
        [
          join(desktop, "scripts", "sign-onepassword-helper.sh"),
          helper,
          signingIdentity || "-",
          join(desktop, "src-tauri", "onepassword-helper.entitlements.plist"),
        ],
        desktop,
      );
    }
    if (platform === "win32" && !options.windowsSigning) {
      log(
        "Warning: 1Password helper NOT signed: WINDOWS_SIGNING is not keyvault. verify-windows-signatures.ps1 refuses it.",
      );
    }
    if (platform === "win32" && options.windowsSigning) {
      runChecked(
        run,
        [
          "pwsh",
          "-NoProfile",
          "-NonInteractive",
          "-File",
          join(desktop, "scripts", "sign-windows.ps1"),
          "-Path",
          helper,
        ],
        desktop,
      );
    }
    plan.configs.push(HELPER_OVERLAY);
    plan.env.OPENBOT_ONEPASSWORD_HELPER = "1";
  }
  if (options.nativeMac) {
    plan.configs.push(
      NATIVE_MAC_OVERLAY,
      JSON.stringify({ identifier: NATIVE_MAC_IDENTIFIER }),
    );
    plan.env[NATIVE_FLAG] = "1";
  }
  if (options.nativeWindows) {
    plan.configs.push(
      NATIVE_WINDOWS_OVERLAY,
      JSON.stringify({ identifier: NATIVE_WINDOWS_IDENTIFIER }),
    );
    plan.env[NATIVE_FLAG] = "1";
  }
  return plan;
}

/**
 * The `bun run tauri build` command line for a plan.
 *
 * Cargo gets `--locked`, so the build uses Cargo.lock as committed. Without it cargo may rewrite the
 * file before build.rs reads the tree, and the app then says it was built from a `-dirty` commit.
 */
export function buildCommand(
  bun: string,
  plan: Plan,
  extra: string[],
): string[] {
  return [
    bun,
    "run",
    "tauri",
    "build",
    ...plan.configs.flatMap((config) => ["--config", config]),
    ...(plan.target ? ["--target", plan.target] : []),
    ...extra,
    "--",
    "--locked",
  ];
}

/** The environment the build runs with: this one, with the plan's changes. */
export function buildEnv(
  base: Record<string, string | undefined>,
  plan: Plan,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (
      value !== undefined &&
      key !== NATIVE_FLAG &&
      key !== NATIVE_MAC_SPEC &&
      key !== NATIVE_MAC_SPEC_PIN &&
      key !== NATIVE_WINDOWS_SPEC &&
      key !== NATIVE_WINDOWS_SPEC_PIN &&
      !plan.unset.includes(key)
    )
      env[key] = value;
  }
  return { ...env, ...plan.env };
}

const realRun: Runner = (cmd, cwd) => {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
};

function main(argv: string[]) {
  const [platform, arch, overlay, ...extra] = argv;
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error(`Platform must be darwin or win32, got "${platform}".`);
  }
  if (arch !== "arm64" && arch !== "x64") {
    throw new Error(`Architecture must be arm64 or x64, got "${arch}".`);
  }
  if (!overlay)
    throw new Error("Name the signing overlay, relative to desktop/.");
  const desktop = join(import.meta.dir, "..");
  if (
    (process.env[NATIVE_MAC_SPEC] || process.env[NATIVE_MAC_SPEC_PIN]) &&
    (process.env[NATIVE_WINDOWS_SPEC] || process.env[NATIVE_WINDOWS_SPEC_PIN])
  ) {
    throw new Error("Name either a native Mac or a native Windows stage.");
  }
  const windows = prepareNativeWindowsStage(
    desktop,
    platform,
    arch,
    process.env,
  );
  const stage =
    windows ?? prepareNativeMacStage(desktop, platform, arch, process.env);
  try {
    build(
      desktop,
      platform,
      arch,
      overlay,
      extra,
      stage?.manifestPin,
      windows !== undefined,
    );
  } finally {
    stage?.cleanup();
  }
}

function build(
  desktop: string,
  platform: Platform,
  arch: Arch,
  overlay: string,
  extra: string[],
  manifestPin?: string,
  nativeWindows = false,
) {
  const bun = process.execPath;
  const plan = planSignedBuild({
    desktop,
    platform,
    arch,
    overlay,
    repository: process.env.GITHUB_REPOSITORY ?? "",
    workDir: join(process.env.RUNNER_TEMP ?? tmpdir(), "signed-build"),
    bun,
    run: realRun,
    nativeMac: manifestPin !== undefined && !nativeWindows,
    nativeWindows,
    ...signingFromEnv(platform, process.env),
  });
  if (manifestPin) {
    console.log(
      `Native ${nativeWindows ? "Windows" : "Mac"} resource manifest SHA-256: ${manifestPin}.`,
    );
  }
  console.log(
    plan.pinned
      ? `Pinned to ${plan.pinned}, with no updater.`
      : `Not pinned. Updater: ${plan.updater}.`,
  );
  if (plan.target) console.log(`Rust target: ${plan.target}.`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `pinned=${plan.pinned ?? ""}\nupdater=${plan.updater}\n`,
    );
  }
  const command = buildCommand(bun, plan, extra);
  console.log(command.slice(1).join(" "));
  const build = Bun.spawnSync(command, {
    cwd: desktop,
    env: buildEnv(process.env, plan),
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) {
    throw new Error(`tauri build exited with ${build.exitCode}.`);
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
