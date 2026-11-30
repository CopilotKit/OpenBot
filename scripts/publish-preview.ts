/** Promote an already signed, complete prerelease. This never builds or signs code. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildPreviewFeed, object, previewChannel } from "./preview-release";

export type Command = (args: string[]) => string;
export function verifyPreviewSignature(
  archive: string,
  signature: string,
  publicKey: string,
  run: Command,
) {
  const dir = mkdtempSync(join(tmpdir(), "preview-signature-"));
  try {
    const key = join(dir, "updater.pub"),
      sig = join(dir, "archive.minisig");
    writeFileSync(key, Buffer.from(publicKey, "base64"));
    writeFileSync(sig, Buffer.from(signature, "base64"));
    run(["minisign", "-V", "-q", "-p", key, "-m", archive, "-x", sig]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function main() {
  const { values } = parseArgs({
    options: {
      channel: { type: "string" },
      tag: { type: "string" },
      directory: { type: "string" },
      repository: { type: "string" },
    },
  });
  const channel = previewChannel(values.channel),
    tag = values.tag ?? "",
    repository = values.repository ?? "",
    dir = resolve(values.directory ?? "");
  if (
    !values.directory ||
    !/^v\d+\.\d+\.\d+-internal\.[1-9]\d*\.[01]\.g[0-9a-f]{12}$/.test(tag) ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository)
  )
    throw new Error(
      "Expected --channel nightly|dev --tag vX.Y.Z-internal.N.CHANNEL.gSHA --directory <downloaded-release> --repository owner/repo",
    );
  const run: Command = (args) => {
    const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0)
      throw new Error(
        `${args[0]} ${args[1]} failed: ${r.stderr.toString().trim()}`,
      );
    return r.stdout.toString().trim();
  };
  const json = (file: string) =>
    JSON.parse(readFileSync(join(dir, file), "utf8"));
  const releaseState = JSON.parse(
    run([
      "gh",
      "release",
      "view",
      tag,
      "--repo",
      repository,
      "--json",
      "tagName,isPrerelease,isDraft",
    ]),
  );
  if (
    releaseState.tagName !== tag ||
    releaseState.isPrerelease !== true ||
    releaseState.isDraft !== false
  )
    throw new Error(
      "Only a published preview prerelease can be promoted; never Stable or a draft",
    );
  const candidate = object(json("preview-candidate.json"), "preview candidate");
  if (candidate.channel !== channel)
    throw new Error("Requested channel does not match the candidate");
  const tagCommit = run(["git", "rev-parse", "--verify", `${tag}^{commit}`]);
  if (tagCommit !== candidate.sourceSha)
    throw new Error(
      "Published preview tag does not point at the candidate source commit",
    );
  run([
    "git",
    "merge-base",
    "--is-ancestor",
    String(candidate.sourceSha),
    "origin/main",
  ]);
  if (
    run(["git", "rev-list", "--count", String(candidate.sourceSha)]) !==
    String(candidate.sequence)
  ) {
    throw new Error(
      "Preview sequence does not match the source commit history",
    );
  }
  const pointerTag = `updates-${channel}`;
  const pointer = Bun.spawnSync(
    [
      "gh",
      "release",
      "view",
      pointerTag,
      "--repo",
      repository,
      "--json",
      "tagName,isPrerelease,isDraft,assets",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  let current: unknown;
  let currentText: string | undefined;
  const pointerAssets = new Set<string>();
  const readPointerAsset = (name: string) => {
    const currentDir = mkdtempSync(join(tmpdir(), "preview-current-"));
    try {
      run([
        "gh",
        "release",
        "download",
        pointerTag,
        "--repo",
        repository,
        "--pattern",
        name,
        "--dir",
        currentDir,
      ]);
      return readFileSync(join(currentDir, name), "utf8");
    } finally {
      rmSync(currentDir, { recursive: true, force: true });
    }
  };
  if (pointer.exitCode === 0) {
    const state = JSON.parse(pointer.stdout.toString());
    if (state.isPrerelease !== true || state.isDraft !== false)
      throw new Error("Preview pointer must remain a published prerelease");
    if (!Array.isArray(state.assets))
      throw new Error(
        "Preview pointer assets are unreadable; operator recovery is required",
      );
    for (const asset of state.assets)
      pointerAssets.add(String(object(asset, "pointer asset").name));
    if (!pointerAssets.has("latest.json")) {
      throw new Error(
        `Existing ${pointerTag} has no latest.json; operator recovery is required. Restore its highest validated publication checkpoint before retrying. Do not reinitialize an existing pointer.`,
      );
    }
    currentText = readPointerAsset("latest.json");
    try {
      current = JSON.parse(currentText);
    } catch {
      throw new Error(
        `Existing ${pointerTag}/latest.json is corrupt; restore its highest validated publication checkpoint before retrying.`,
      );
    }
  } else if (!/HTTP 404|release not found/i.test(pointer.stderr.toString()))
    throw new Error(
      `Could not read preview pointer: ${pointer.stderr.toString().trim()}`,
    );
  const feedInput = {
    candidate,
    release: json("release-manifest.json"),
    pins: json("container-images.json"),
    feed: json("latest.json"),
    repository,
    releaseTag: tag,
    current,
  };
  const plan = buildPreviewFeed(feedInput);
  // Immutable intent checkpoints preserve ordering even if an upload's outcome is ambiguous.
  const checkpoints = [...pointerAssets].filter((name) =>
    name.startsWith("publication-"),
  );
  const checkpointPattern =
    /^publication-v(\d+\.\d+\.\d+-internal\.[1-9]\d*\.[01]\.g[0-9a-f]{12})\.json$/;
  for (const name of checkpoints)
    if (!checkpointPattern.test(name))
      throw new Error(
        "Malformed publication checkpoint; operator recovery is required",
      );
  checkpoints.sort((a, b) =>
    Bun.semver.order(
      checkpointPattern.exec(b)?.[1] ?? "",
      checkpointPattern.exec(a)?.[1] ?? "",
    ),
  );
  const highest = checkpoints[0];
  if (highest) {
    const checkpoint = object(
      JSON.parse(readPointerAsset(highest)),
      "publication checkpoint",
    );
    if (checkpoint.version !== checkpointPattern.exec(highest)?.[1])
      throw new Error(
        "Publication checkpoint identity does not match its immutable name",
      );
    buildPreviewFeed({ ...feedInput, current: checkpoint });
    const checkpointIdentity = object(
      checkpoint.preview,
      "checkpoint identity",
    );
    run([
      "git",
      "merge-base",
      "--is-ancestor",
      String(checkpointIdentity.sourceSha),
      String(candidate.sourceSha),
    ]);
  }
  if (current) {
    const old = object(object(current, "current").preview, "previous identity");
    run([
      "git",
      "merge-base",
      "--is-ancestor",
      String(old.sourceSha),
      String(candidate.sourceSha),
    ]);
  }
  if (plan.unchanged) {
    console.log(
      `${pointerTag} already names this exact preview; nothing changes.`,
    );
    return;
  }
  const prefix = `https://github.com/${repository}/releases/download/${tag}/`;
  if (
    !plan.source.url.startsWith(prefix) ||
    !/^[\w.-]+$/.test(plan.source.url.slice(prefix.length))
  )
    throw new Error(
      "Source archive must belong to this immutable preview release",
    );
  const sourceBytes = readFileSync(
    join(dir, plan.source.url.slice(prefix.length)),
  );
  if (
    createHash("sha256").update(sourceBytes).digest("hex") !==
    plan.source.sha256
  )
    throw new Error("Source archive does not match release-manifest.json");
  // The compiled key is read from trusted checkout configuration, never from downloaded metadata.
  const signing = object(
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dir,
          "../desktop/src-tauri/tauri.macos-signing.conf.json",
        ),
        "utf8",
      ),
    ),
    "signing overlay",
  );
  const updater = object(object(signing.plugins, "plugins").updater, "updater");
  if (typeof updater.pubkey !== "string" || !updater.pubkey)
    throw new Error("Missing trusted updater key");
  for (const archive of plan.archives)
    verifyPreviewSignature(
      join(dir, archive.name),
      archive.signature,
      updater.pubkey,
      run,
    );
  // Nothing changes remotely before every archive has passed cryptographic verification.
  if (pointer.exitCode !== 0)
    run([
      "gh",
      "release",
      "create",
      pointerTag,
      "--repo",
      repository,
      "--target",
      String(candidate.sourceSha),
      "--title",
      `OpenBot ${channel} update feed`,
      "--notes",
      `Mutable ${channel} feed; artifacts remain on immutable preview releases.`,
      "--prerelease",
      "--latest=false",
    ]);
  const output = mkdtempSync(join(tmpdir(), "preview-feed-"));
  try {
    const persistCheckpoint = (feed: unknown, text: string) => {
      const version = String(object(feed, "checkpoint feed").version);
      const name = `publication-v${version}.json`;
      if (!checkpointPattern.test(name))
        throw new Error("Refusing malformed immutable publication checkpoint");
      if (pointerAssets.has(name)) {
        if (readPointerAsset(name) !== text)
          throw new Error(
            "An immutable publication checkpoint cannot be replaced",
          );
        return;
      }
      const file = join(output, name);
      writeFileSync(file, text);
      run(["gh", "release", "upload", pointerTag, file, "--repo", repository]);
      pointerAssets.add(name);
    };
    if (currentText !== undefined) persistCheckpoint(current, currentText);
    const nextText = `${JSON.stringify(plan.feed, null, 2)}\n`;
    persistCheckpoint(plan.feed, nextText);
    const file = join(output, "latest.json");
    writeFileSync(file, nextText);
    const uploadLatest = () =>
      run([
        "gh",
        "release",
        "upload",
        pointerTag,
        file,
        "--repo",
        repository,
        "--clobber",
      ]);
    try {
      uploadLatest();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (currentText !== undefined) {
        writeFileSync(file, currentText);
        try {
          uploadLatest();
        } catch {
          throw new Error(
            `${message}. Previous feed restoration failed; operator recovery is required. Immutable publication checkpoints remain on ${pointerTag}.`,
          );
        }
        throw new Error(
          `${message}. Previous feed restored. The intended publication checkpoint remains; retry this candidate or a newer one.`,
        );
      }
      throw new Error(
        `${message}. Initial feed upload failed; operator recovery is required. Restore the validated publication checkpoint on ${pointerTag}; do not reinitialize it.`,
      );
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
  console.log(
    `Published ${plan.feed.version} to ${pointerTag}; Stable Latest is unchanged.`,
  );
}
if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
