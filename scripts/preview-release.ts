/** Preview publication is separate from Stable's Latest release and feed. */
import { parseReleaseManifest } from "../shared/release-manifest";

export type PreviewChannel = "nightly" | "dev";
export const PREVIEW_PLATFORMS = [
  "darwin-aarch64",
  "darwin-x86_64",
  "windows-x86_64",
] as const;
type ObjectValue = Record<string, unknown>;
export function object(value: unknown, label: string): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label}: expected object`);
  return value as ObjectValue;
}
export function previewChannel(value: unknown): PreviewChannel {
  if (value !== "nightly" && value !== "dev")
    throw new Error(
      "Expected nightly or dev channel; Stable is never a preview publication target",
    );
  return value;
}
export type PreviewCandidate = {
  schemaVersion: 1;
  channel: PreviewChannel;
  version: string;
  sourceSha: string;
  sequence: number;
  repository: string;
};
const sourcePattern = /^[0-9a-f]{40}$/;
const previewVersion =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-internal\.([1-9]\d*)\.([01])\.g([0-9a-f]{12})$/;
function identity(value: unknown): PreviewCandidate {
  const v = object(value, "preview identity");
  const channel = previewChannel(v.channel);
  const match =
    typeof v.version === "string" ? previewVersion.exec(v.version) : null;
  if (
    v.schemaVersion !== 1 ||
    !match ||
    !sourcePattern.test(String(v.sourceSha)) ||
    match[6] !== String(v.sourceSha).slice(0, 12) ||
    match[5] !== (channel === "nightly" ? "0" : "1") ||
    Number(match[4]) !== v.sequence ||
    !Number.isSafeInteger(v.sequence) ||
    !/^[\w.-]+\/[\w.-]+$/.test(String(v.repository))
  )
    throw new Error(
      "Invalid preview version, commit, sequence, or repository identity",
    );
  return v as PreviewCandidate;
}
export function previewCandidate(
  metadata: unknown,
  channel: string,
  repository: string,
): PreviewCandidate {
  const record = object(metadata, "desktop build identity");
  if (
    record.channel !== "internal" ||
    (record.previewChannel !== undefined && record.previewChannel !== channel)
  )
    throw new Error(
      "Preview packaging requires an internal main build, never a stable release or RC",
    );
  const match =
    typeof record.version === "string"
      ? previewVersion.exec(record.version)
      : null;
  return identity({
    schemaVersion: 1,
    channel,
    version: record.version,
    sourceSha: record.sourceSha,
    sequence: match ? Number(match[4]) : null,
    repository,
  });
}
/** CI results are selected by workflow run order, never by a PR's attacker-controlled branch name. */
export function selectPreviewCandidate(input: unknown): string {
  if (!Array.isArray(input)) throw new Error("Expected CI workflow runs");
  const runs = input
    .map((r) => object(r, "workflow run"))
    .filter(
      (r) =>
        r.head_branch === "main" &&
        r.event === "push" &&
        r.conclusion === "success" &&
        sourcePattern.test(String(r.head_sha)) &&
        Number.isSafeInteger(r.run_number),
    );
  runs.sort((a, b) => Number(b.run_number) - Number(a.run_number));
  if (!runs.length)
    throw new Error("No successful CI push to main is available");
  return String(runs[0]?.head_sha);
}
function compareVersion(a: string, b: string): number {
  const left = previewVersion.exec(a),
    right = previewVersion.exec(b);
  if (!left || !right)
    throw new Error("Cannot compare malformed preview versions");
  for (let i = 1; i <= 5; i++) {
    const result = BigInt(left[i] ?? "") - BigInt(right[i] ?? "");
    if (result !== 0n) return result > 0n ? 1 : -1;
  }
  return 0;
}
export function buildPreviewFeed(options: {
  candidate: unknown;
  release: unknown;
  pins: unknown;
  feed: unknown;
  repository: string;
  releaseTag: string;
  current?: unknown;
}) {
  const candidate = identity(options.candidate);
  if (
    candidate.repository !== options.repository ||
    options.releaseTag !== `v${candidate.version}`
  )
    throw new Error(
      "Candidate repository/version does not match its immutable release tag",
    );
  const release = parseReleaseManifest(options.release);
  if (
    release.version !== options.releaseTag ||
    release.source.commit !== candidate.sourceSha
  )
    throw new Error("Release version/commit does not match the candidate");
  if (
    release.distribution.repository !== candidate.repository ||
    release.distribution.channel !== candidate.channel
  )
    throw new Error("Release repository/channel does not match the candidate");
  const pins = object(options.pins, "runtime pins"),
    images = object(pins.images, "runtime images");
  if (
    pins.version !== options.releaseTag ||
    pins.commit !== candidate.sourceSha
  )
    throw new Error("Runtime version/commit does not match the candidate");
  for (const required of ["openbot", "server", "agent-computer", "supervisor"])
    if (!images[required])
      throw new Error(`Missing required runtime image ${required}`);
  if (
    Object.keys(images).length !== Object.keys(release.artifacts.images).length
  )
    throw new Error("Runtime and release image sets differ");
  for (const [name, image] of Object.entries(images))
    if (
      object(image, `image ${name}`).reference !==
      release.artifacts.images[name]?.reference
    )
      throw new Error(`Runtime image digest differs: ${name}`);
  const feed = object(options.feed, "updater feed"),
    platforms = object(feed.platforms, "updater platforms");
  if (feed.version !== candidate.version)
    throw new Error("Updater version does not match the candidate");
  if (
    typeof feed.notes !== "string" ||
    typeof feed.pub_date !== "string" ||
    Number.isNaN(Date.parse(feed.pub_date))
  )
    throw new Error("Updater feed requires notes and a publication date");
  const prefix = `https://github.com/${candidate.repository}/releases/download/${options.releaseTag}/`;
  const archives = PREVIEW_PLATFORMS.map((platform) => {
    const entry = object(platforms[platform], `platform ${platform}`);
    if (
      typeof entry.url !== "string" ||
      !entry.url.startsWith(prefix) ||
      typeof entry.signature !== "string" ||
      !entry.signature.trim()
    )
      throw new Error(
        `Expected an immutable signed artifact for platform ${platform}`,
      );
    const name = entry.url.slice(prefix.length);
    if (!/^[\w.-]+$/.test(name))
      throw new Error(
        "Expected an immutable artifact filename, without paths, query, or credentials",
      );
    return { platform, name, url: entry.url, signature: entry.signature };
  });
  if (
    Object.keys(platforms).length !== PREVIEW_PLATFORMS.length ||
    new Set(archives.map((a) => a.name)).size !== archives.length
  )
    throw new Error(
      "Updater platform list must contain exactly the required unique artifacts",
    );
  let unchanged = false;
  if (options.current !== undefined) {
    const current = object(options.current, "current channel feed"),
      previous = identity(current.preview);
    if (
      previous.channel !== candidate.channel ||
      previous.repository !== candidate.repository ||
      current.version !== previous.version
    )
      throw new Error("Current channel identity does not match its feed");
    const order = compareVersion(candidate.version, previous.version);
    if (order < 0)
      throw new Error("An older preview cannot move the channel backwards");
    if (order === 0) {
      if (
        candidate.version !== previous.version ||
        candidate.sourceSha !== previous.sourceSha ||
        JSON.stringify(current.platforms) !== JSON.stringify(platforms) ||
        current.notes !== feed.notes ||
        current.pub_date !== feed.pub_date
      )
        throw new Error(
          "Published preview identity or bytes cannot be replaced",
        );
      unchanged = true;
    }
  }
  return {
    pointerTag: `updates-${candidate.channel}`,
    feed: {
      version: candidate.version,
      notes: feed.notes,
      pub_date: feed.pub_date,
      platforms,
      preview: candidate,
    },
    archives,
    source: release.artifacts.source,
    unchanged,
  };
}

if (import.meta.main) {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const { parseArgs } = await import("node:util");
  const { values } = parseArgs({
    options: {
      metadata: { type: "string" },
      channel: { type: "string" },
      repository: { type: "string" },
      output: { type: "string" },
    },
  });
  if (!values.metadata || !values.output)
    throw new Error(
      "Provide --metadata <desktop/build-version.json> --channel nightly|dev --repository owner/repo --output <file>",
    );
  const result = previewCandidate(
    JSON.parse(readFileSync(values.metadata, "utf8")),
    values.channel ?? "",
    values.repository ?? "",
  );
  writeFileSync(values.output, `${JSON.stringify(result, null, 2)}\n`, {
    flag: "wx",
  });
}
