/** Explicit bridge from an internal build to a signed, pinned preview installer. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  object,
  previewCandidate,
  previewChannel,
} from "../../scripts/preview-release";

function https(value: unknown): string {
  if (typeof value !== "string")
    throw new Error("Missing compiled preview HTTPS endpoint");
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password || u.hash)
    throw new Error(
      "Preview endpoints require HTTPS without credentials or fragments",
    );
  return u.href;
}
export function previewSignedBuild(
  metadata: unknown,
  manifestInput: unknown,
  overlayInput: unknown,
  env: Record<string, string | undefined>,
) {
  const channel = previewChannel(env.OPENBOT_UPDATE_BUILD_CHANNEL);
  const candidate = previewCandidate(
    metadata,
    channel,
    env.GITHUB_REPOSITORY || "CopilotKit/OpenBot",
  );
  const endpoint = https(
    env[
      channel === "nightly"
        ? "OPENBOT_NIGHTLY_UPDATE_ENDPOINT"
        : "OPENBOT_DEV_UPDATE_ENDPOINT"
    ],
  );
  const manifest = object(manifestInput, "pinned runtime"),
    images = object(manifest.images, "pinned images");
  if (
    manifest.version !== `v${candidate.version}` ||
    manifest.commit !== candidate.sourceSha
  )
    throw new Error(
      "Pinned runtime version/commit must match this exact preview build",
    );
  if (!images.openbot || !images.server)
    throw new Error("Preview requires its OpenBot and server images");
  for (const [name, image] of Object.entries(images))
    if (
      !/^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$/.test(
        String(object(image, name).reference),
      )
    )
      throw new Error(`Preview image ${name} is not pinned by digest`);
  const overlay = object(overlayInput, "signing overlay"),
    plugins = object(overlay.plugins, "signing plugins"),
    updater = object(plugins.updater, "signed updater");
  if (
    typeof updater.pubkey !== "string" ||
    !updater.pubkey.trim() ||
    !Array.isArray(updater.endpoints) ||
    !updater.endpoints.length
  )
    throw new Error(
      "Preview packaging requires the compiled updater trust and stable endpoints",
    );
  for (const value of updater.endpoints) https(value);
  if (!env.TAURI_SIGNING_PRIVATE_KEY?.trim())
    throw new Error(
      "Preview packaging requires TAURI_SIGNING_PRIVATE_KEY; unsigned installers are not channel updates",
    );
  return { channel, candidate, endpoint, manifest, updater };
}
if (import.meta.main) {
  try {
    const [platform, arch, overlayPath, manifestPath] = process.argv.slice(2);
    if (
      (platform !== "darwin" && platform !== "win32") ||
      (arch !== "arm64" && arch !== "x64") ||
      !overlayPath ||
      !manifestPath ||
      process.argv.length !== 6
    )
      throw new Error(
        "Usage: bun desktop/scripts/preview-signed-build.ts <darwin|win32> <arm64|x64> <signing-overlay-relative-to-desktop> <pinned-manifest>",
      );
    const desktop = resolve(import.meta.dir, "..");
    const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
    const plan = previewSignedBuild(
      read(resolve(desktop, "build-version.json")),
      read(resolve(manifestPath)),
      read(resolve(desktop, overlayPath)),
      process.env,
    );
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: desktop });
    if (
      head.exitCode !== 0 ||
      head.stdout.toString().trim() !== plan.candidate.sourceSha
    )
      throw new Error(
        "Preview packaging must run from the exact candidate commit",
      );
    const count = Bun.spawnSync(["git", "rev-list", "--count", "HEAD"], {
      cwd: desktop,
    });
    const shallow = Bun.spawnSync(
      ["git", "rev-parse", "--is-shallow-repository"],
      { cwd: desktop },
    );
    if (
      count.exitCode !== 0 ||
      count.stdout.toString().trim() !== String(plan.candidate.sequence) ||
      shallow.exitCode !== 0 ||
      shallow.stdout.toString().trim() !== "false"
    ) {
      throw new Error(
        "Preview sequence requires the complete source commit history",
      );
    }
    const built = Bun.spawnSync(
      [
        process.execPath,
        resolve(import.meta.dir, "signed-build.ts"),
        platform,
        arch,
        overlayPath,
        "--bundles",
        platform === "darwin" ? "app,dmg" : "nsis",
        "--config",
        JSON.stringify({ bundle: { createUpdaterArtifacts: true } }),
      ],
      {
        cwd: desktop,
        env: {
          ...process.env,
          OPENBOT_PINNED_DEPLOYMENT: resolve(manifestPath),
        },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if (built.exitCode !== 0)
      throw new Error(`Preview signed build failed (${built.exitCode})`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
