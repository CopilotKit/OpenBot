#!/usr/bin/env bun
/**
 * The container-images.json of a release that is still a draft, handed to a job as an input.
 *
 * The native Desktop is tested and signed while its release is a draft, and GitHub shows a draft only
 * to a token with `contents: write`, which the guest test and the signing jobs do not have. So
 * Publish release hands them the file as Release signing's `images` input, in base64, every byte
 * kept. An input is only what somebody typed, so nothing is built from it until it is checked here:
 * - it names this release and this run's own commit, the tag's;
 * - every image in it is one of ours, and its digest is what the registry has for it at the
 *   release's version tag (read anonymously, scripts/release-images.ts).
 * The attach job, which can read the draft, then refuses a build that compiled in any other bytes
 * than the draft's own (scripts/release-native-build.sh).
 *
 * Usage: bun scripts/release-images-input.ts <vX.Y.Z> <commit> <folder>
 *   RELEASE_IMAGES           the file, in base64
 *   GITHUB_OUTPUT            receives `file`, the path written
 *   RELEASE_IMAGES_REGISTRY  the registry's base URL (https://ghcr.io; a test's stand-in)
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { manifest, NAMESPACE } from "./release-images";

type Image = { repository?: unknown; digest?: unknown; reference?: unknown };
type Images = { version?: unknown; commit?: unknown; images?: unknown };

/** The file's bytes, once everything it names is this release's. */
export async function checkedImages(
  encoded: string,
  version: string,
  commit: string,
): Promise<Buffer> {
  if (!/^v\d+\.\d+\.\d+$/.test(version))
    throw new Error(`'${version}' is not a stable release.`);
  if (!encoded.trim())
    throw new Error(
      `No image list was given: hand over the container-images.json of ${version} as the images input.`,
    );
  const bytes = Buffer.from(encoded, "base64");
  const list = JSON.parse(bytes.toString("utf8")) as Images;
  if (list.version !== version)
    throw new Error(`The image list is for ${list.version}, not ${version}.`);
  if (list.commit !== commit)
    throw new Error(
      `The image list was built from ${list.commit}, not from ${version}'s ${commit}.`,
    );
  const images = Object.entries((list.images ?? {}) as Record<string, Image>);
  if (images.length === 0) throw new Error("The image list names no image.");
  // One image goes by several names (server, agent-computer): each repository is asked once.
  const published = new Map<string, string | undefined>();
  for (const [name, { repository, digest, reference }] of images) {
    const image = String(repository);
    if (
      !image.startsWith(`${NAMESPACE}/`) ||
      !/^sha256:[0-9a-f]{64}$/.test(String(digest)) ||
      reference !== `${image}@${digest}`
    )
      throw new Error(
        `The image list's ${name} is not one of our images by its digest: ${reference}`,
      );
    if (!published.has(image))
      published.set(
        image,
        (await manifest(image.slice(image.indexOf("/") + 1), version))?.digest,
      );
    if (published.get(image) !== digest)
      throw new Error(
        `The image list's ${name} is ${digest}, but ${image}:${version} is ${published.get(image) ?? "not published"}.`,
      );
  }
  return bytes;
}

if (import.meta.main) {
  const [version, commit, folder] = process.argv.slice(2);
  if (!version || !commit || !folder) {
    console.error(
      "Usage: bun scripts/release-images-input.ts <vX.Y.Z> <commit> <folder>",
    );
    process.exit(2);
  }
  try {
    const bytes = await checkedImages(
      process.env.RELEASE_IMAGES ?? "",
      version,
      commit,
    );
    mkdirSync(folder, { recursive: true });
    const file = resolve(join(folder, "container-images.json"));
    writeFileSync(file, bytes);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `file=${file}\n`);
    console.log(
      `${file}: every image is what the registry has for ${version}.`,
    );
  } catch (error) {
    console.log(
      `::error::${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
