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
 * - A native Self-Contained build (Apple silicon, or Windows x64) is named by its parts policy:
 *   OPENBOT_NATIVE_PARTS_POLICY (a path) and OPENBOT_NATIVE_PARTS_POLICY_SHA256. build.rs compiles
 *   the policy into the app; the installer carries no backend runtime and no Computer image, which
 *   the app downloads at setup. The build adds the native identifier and, for Windows, names
 *   `x86_64-pc-windows-msvc`, so a Mac can cross-build it.
 * - A native stable release compiles in its own release's `container-images.json` too, since a
 *   native engine runs only from the images the build carries, and keeps its updater: an update is
 *   the next release's app with that release's images. Its record names them as `pinnedImages`,
 *   never `pinned`, which means "no updater" to the signing and attach scripts, with the
 *   SHA-256 of that `container-images.json` as `pinnedImagesSha256`.
 * - OPENBOT_RELEASE_IMAGES names a `container-images.json` already on this computer, for a build
 *   whose release isn't published yet. It is read in place of the release's own, with the same
 *   checks of its version and commit. Unset or empty, the release's is downloaded.
 * - A native build with the updater carries the stock key and archives, on a feed of its own
 *   (`native/desktop/<host_target>/latest/latest.json` on the downloads mirror), so native and
 *   stock never update into each other.
 *
 * Usage, from anywhere, after desktop-version.ts has written desktop/build-version.json:
 *
 *   bun desktop/scripts/signed-build.ts <darwin|win32> <arm64|x64> <overlay> [tauri build args...]
 *
 * `overlay` is the signing overlay, relative to desktop/. Writes `pinned` (the release tag, or
 * empty), `images` (the release whose images it carries, or empty) and `updater` (`true` or
 * `false`) to $GITHUB_OUTPUT when it is set.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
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
  /** The release this build is pinned to, with no updater, or null for an ordinary build. */
  pinned: string | null;
  /**
   * The release whose images the build compiles in (OPENBOT_PINNED_DEPLOYMENT), or null for none:
   * a pinned build's, or a native stable release's, which keeps its updater.
   */
  images: string | null;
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
const NATIVE_WINDOWS_OVERLAY = "src-tauri/tauri.native-vnext-windows.conf.json";
/** The parts policy a native build compiles in (build.rs `native_parts_policy`), and its pin. */
const NATIVE_POLICY = "OPENBOT_NATIVE_PARTS_POLICY";
const NATIVE_POLICY_PIN = "OPENBOT_NATIVE_PARTS_POLICY_SHA256";
const PROOF_BUILD = "OPENBOT_NATIVE_PROOF_BUILD";
const NATIVE_TARGET = "aarch64-apple-darwin";
const NATIVE_WINDOWS_TARGET = "x86_64-pc-windows-msvc";
const NATIVE_PROVIDER = "embedded-postgres";
// The Windows native build is the same native product, under the same identifier as the Mac one.
const NATIVE_IDENTIFIER = `ai.copilotkit.openbot.desktop.native.${NATIVE_PROVIDER}`;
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

/** A native Self-Contained build: its host target and the parts policy it compiles in. */
export type NativeBuild = {
  /** `aarch64-apple-darwin` or `x86_64-pc-windows-msvc`. */
  target: string;
  /** The policy file, as an absolute path: build.rs reads it from `src-tauri/`. */
  policy: string;
  /** Its approved SHA-256. */
  pin: string;
};

/** The host target a native build of this platform and architecture is for, if there is one. */
function nativeTargetFor(platform: Platform, arch: Arch): string | undefined {
  if (platform === "darwin" && arch === "arm64") return NATIVE_TARGET;
  if (platform === "win32" && arch === "x64") return NATIVE_WINDOWS_TARGET;
  return undefined;
}

/**
 * The native build this job asks for, or undefined for a stock build. A native build names its
 * parts policy and that policy's approved SHA-256 (OPENBOT_NATIVE_PARTS_POLICY and
 * OPENBOT_NATIVE_PARTS_POLICY_SHA256). The policy is all the installer carries of the native
 * product: the app downloads its backend runtime and its Computer at setup. So it is checked here,
 * before anything is built: both named, the pin a SHA-256, the bytes the approved ones, and the
 * policy for the build's own host target. build.rs checks the digest and the shape again and
 * compiles the policy in.
 */
export function nativeBuild(
  platform: Platform,
  arch: Arch,
  env: Record<string, string | undefined>,
): NativeBuild | undefined {
  // A proof build is a local proof feed's (build.rs `native_parts_policy`), never shipped: a
  // signed build that is named as one fails here, set to any value.
  if (env[PROOF_BUILD] !== undefined) {
    throw new Error(
      `A signed build is never a proof build: unset ${PROOF_BUILD}.`,
    );
  }
  const policy = env[NATIVE_POLICY];
  const pin = env[NATIVE_POLICY_PIN];
  if (!policy && !pin) return;
  if (!policy || !pin || !SHA256.test(pin)) {
    throw new Error(
      "A native build needs both a parts policy and its approved SHA-256.",
    );
  }
  const target = nativeTargetFor(platform, arch);
  if (!target) {
    throw new Error(
      "A native build is built for Apple silicon Macs or for Windows x64.",
    );
  }
  const path = resolve(policy);
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== pin) {
    throw new Error(
      "The native parts policy differs from its approved SHA-256.",
    );
  }
  const document = parseJson(bytes.toString("utf8"), path);
  if ("proof_root_ca" in document) {
    throw new Error(
      "A signed build is never a proof build: its parts policy carries a proof root.",
    );
  }
  const hostTarget = document.host_target;
  if (hostTarget !== target) {
    throw new Error(
      `The native parts policy is for ${String(hostTarget)}, not ${target}.`,
    );
  }
  return { target, policy: path, pin };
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

/** Where the downloads mirror keeps the stock feed (`app_update.rs`'s `STABLE_FEED`). */
const STOCK_FEED = "/latest/latest.json";

/**
 * The feed a native build updates from, on the same host as a stock feed, for one host target:
 * `native/desktop/<host_target>/latest/latest.json`. Its channel is `latest`, as the stock feed's
 * is, so a test build still finds its own channel beside it (`app_update::channel_feeds`).
 */
export function nativeFeed(stockFeed: string, hostTarget: string): string {
  const url = new URL(stockFeed);
  url.pathname = `${url.pathname.slice(0, -STOCK_FEED.length)}/native/desktop/${hostTarget}${STOCK_FEED}`;
  return url.toString();
}

/**
 * The overlay for a native build: the same updater, key and archives as stock, reading only the
 * native feed (`nativeFeed`) beside each downloads-mirror feed, so a native app and a stock app
 * never update into each other. GitHub's feed names the stock archive, so it is left out.
 */
export function withNativeUpdater(overlay: Json, hostTarget: string): Json {
  const copy = structuredClone(overlay);
  const updater = object(copy.plugins) ? copy.plugins.updater : undefined;
  if (!object(updater)) return copy;
  const feeds = Array.isArray(updater.endpoints) ? updater.endpoints : [];
  const native = feeds.flatMap((feed) => {
    const url = typeof feed === "string" ? URL.parse(feed) : null;
    return url && !url.search && url.pathname.endsWith(STOCK_FEED)
      ? [nativeFeed(url.href, hostTarget)]
      : [];
  });
  if (native.length === 0) {
    throw new Error(
      `A native build updates from the downloads mirror, but the signing overlay names no ${STOCK_FEED} feed.`,
    );
  }
  updater.endpoints = native;
  // latest.json is not signed. The native app takes an update only when its signature names the
  // version the feed announces (sign-update-archive.sh signs it so), so an older signed app is never
  // offered as a newer one. Native has no installed base whose older signatures this would refuse.
  updater.requireSignedVersion = true;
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
  /** A native Self-Contained build (`nativeBuild`), or undefined for a stock build. */
  native?: NativeBuild;
  /**
   * The `container-images.json` to read in place of the release's own (OPENBOT_RELEASE_IMAGES).
   * Unset or empty, the release's is downloaded.
   */
  releaseImages?: string;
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
    images: null,
    updater: false,
    configs: [],
    env: {},
    unset: [],
  };
  const native = options.native;
  if (native && native.target !== nativeTargetFor(platform, arch)) {
    throw new Error(
      `A native ${native.target} build cannot be a ${platform}/${arch} build.`,
    );
  }
  // An internal build's version is not a release version, so it is asked only of a release build.
  const prerelease = record.channel === "release" && isPrerelease(version);

  // A release build of a candidate or beta, or of a native stable release: each compiles in its own
  // release's images. A native engine runs only from images the build compiles in
  // (native_engine_image.rs), so a native stable build without them could Start no engine but
  // langgraph-ts. A native stable build keeps its updater: an update is the next release's app with
  // that release's images, so the app and its images always move together. An internal build is
  // named after its commit and has no release to pin to.
  if (record.channel === "release" && (prerelease || native)) {
    const tag = `v${version}`;
    if (!repository && !options.releaseImages) {
      throw new Error(
        `${tag} is a release build, and pinning its images needs GITHUB_REPOSITORY to find its release.`,
      );
    }
    let manifestPath = join(workDir, "container-images.json");
    if (options.releaseImages) {
      // build.rs reads the file from `src-tauri/`, so its path is absolute.
      manifestPath = resolve(options.releaseImages);
    } else {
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
    }
    const manifestBytes = readFileSync(manifestPath);
    const manifest = parseJson(manifestBytes.toString("utf8"), manifestPath);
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
    plan.images = tag;
    plan.env.OPENBOT_PINNED_DEPLOYMENT = manifestPath;
    if (prerelease) {
      // `pinned` in the record is what the signing and attach scripts read as "no updater".
      plan.pinned = tag;
      plan.unset.push(...UPDATER_KEYS);
      writeFileSync(
        recordPath,
        `${JSON.stringify({ ...record, pinned: tag }, null, 2)}\n`,
      );
    } else {
      writeFileSync(
        recordPath,
        `${JSON.stringify(
          {
            ...record,
            pinnedImages: tag,
            pinnedImagesSha256: createHash("sha256")
              .update(manifestBytes)
              .digest("hex"),
          },
          null,
          2,
        )}\n`,
      );
    }
  }

  if (native) {
    // Named, so build.rs checks the policy for this target wherever it is built (a Mac
    // cross-builds the Windows installer).
    plan.target = native.target;
    plan.env[NATIVE_POLICY] = native.policy;
    plan.env[NATIVE_POLICY_PIN] = native.pin;
  }

  const signing = readJson(join(desktop, overlay));
  if (plan.pinned) {
    writeFileSync(
      join(desktop, PINNED_OVERLAY),
      `${JSON.stringify(withoutUpdater(signing), null, 2)}\n`,
    );
    plan.configs.push(PINNED_OVERLAY);
  } else if (native) {
    // The same generated file as a pinned build's: the signing overlay, here on the native feed.
    const updating = withNativeUpdater(signing, native.target);
    writeFileSync(
      join(desktop, PINNED_OVERLAY),
      `${JSON.stringify(updating, null, 2)}\n`,
    );
    plan.configs.push(PINNED_OVERLAY);
    plan.updater = object(updating.plugins) && "updater" in updating.plugins;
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
  if (native) {
    plan.configs.push(
      native.target === NATIVE_WINDOWS_TARGET
        ? NATIVE_WINDOWS_OVERLAY
        : NATIVE_MAC_OVERLAY,
      JSON.stringify({ identifier: NATIVE_IDENTIFIER }),
    );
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

/**
 * The environment the build runs with: this one, with the plan's changes. The parts policy reaches
 * build.rs only from the plan, checked and as an absolute path, never as inherited. A signed build
 * is never a proof build (local proof feed only, never shipped), so the proof flag is dropped.
 */
export function buildEnv(
  base: Record<string, string | undefined>,
  plan: Plan,
): Record<string, string> {
  const dropped = [
    NATIVE_POLICY,
    NATIVE_POLICY_PIN,
    PROOF_BUILD,
    ...plan.unset,
  ];
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !dropped.includes(key)) env[key] = value;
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
  build(
    desktop,
    platform,
    arch,
    overlay,
    extra,
    nativeBuild(platform, arch, process.env),
  );
}

function build(
  desktop: string,
  platform: Platform,
  arch: Arch,
  overlay: string,
  extra: string[],
  native?: NativeBuild,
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
    native,
    releaseImages: process.env.OPENBOT_RELEASE_IMAGES,
    ...signingFromEnv(platform, process.env),
  });
  if (native) {
    console.log(
      `Native ${native.target} build, parts policy SHA-256: ${native.pin}.`,
    );
  }
  console.log(
    plan.pinned
      ? `Pinned to ${plan.pinned}, with no updater.`
      : plan.images
        ? `Carries the images of ${plan.images}. Updater: ${plan.updater}.`
        : `Not pinned. Updater: ${plan.updater}.`,
  );
  if (plan.target) console.log(`Rust target: ${plan.target}.`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `pinned=${plan.pinned ?? ""}\nimages=${plan.images ?? ""}\nupdater=${plan.updater}\n`,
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
