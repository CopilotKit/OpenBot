/**
 * The image list of a draft release, handed to the native guest test and signing jobs as an input
 * (scripts/release-images-input.ts): run as a step runs it, against a stand-in for ghcr.io's
 * registry API that answers the way ghcr.io does (scripts/fixtures/oci-registry.ts).
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  digestOf,
  imageIndex,
  type Registry,
  startRegistry,
} from "./release-images.fixture";

setDefaultTimeout(60_000);

const script = join(import.meta.dir, "release-images-input.ts");
const TAG = "v1.5.0";
const COMMIT = "a".repeat(40);
const both = ["amd64", "arm64"];

let registry: Registry;
beforeAll(async () => {
  registry = await startRegistry();
  registry.publish(TAG);
});
afterAll(() => registry.stop());

const image = (repository: string, digest: string) => ({
  repository,
  digest,
  reference: `${repository}@${digest}`,
});
const openbot = image(
  "ghcr.io/copilotkit/openbot",
  digestOf(imageIndex(`openbot-${TAG}`, both)),
);
const supervisor = image(
  "ghcr.io/copilotkit/openbot-supervisor",
  digestOf(imageIndex(`supervisor-${TAG}`, both)),
);
const list = (overrides: Record<string, unknown> = {}) => ({
  version: TAG,
  commit: COMMIT,
  images: { openbot, server: openbot, supervisor },
  ...overrides,
});

async function check(text: string) {
  const dir = mkdtempSync(join(tmpdir(), "release-images-input-"));
  const output = join(dir, "output");
  writeFileSync(output, "");
  const child = Bun.spawn(["bun", script, TAG, COMMIT, join(dir, "list")], {
    env: {
      ...process.env,
      RELEASE_IMAGES: Buffer.from(text).toString("base64"),
      RELEASE_IMAGES_REGISTRY: registry.url,
      RELEASE_IMAGES_RETRY_DELAY: "0.05",
      GITHUB_OUTPUT: output,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  const file = join(dir, "list/container-images.json");
  const written = existsSync(file) ? readFileSync(file, "utf8") : null;
  const named = readFileSync(output, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { code, out, written, named };
}

test("this release's own list is written out byte for byte, and named for the build", async () => {
  const text = `${JSON.stringify(list(), null, 3)}\n\n`;
  const result = await check(text);
  expect(result.out).not.toContain("::error::");
  expect(result.code).toBe(0);
  expect(result.written).toBe(text);
  expect(result.named).toMatch(/^file=.*container-images\.json\n$/);
});

test("a list of another release, another commit or other images is refused, and nothing is written", async () => {
  const other = `sha256:${"b".repeat(64)}`;
  for (const [text, words] of [
    ["", "No image list was given"],
    [
      JSON.stringify(list({ version: "v1.4.9" })),
      "is for v1.4.9, not v1.5.0",
    ],
    [
      JSON.stringify(list({ commit: "c".repeat(40) })),
      `was built from ${"c".repeat(40)}`,
    ],
    [JSON.stringify(list({ images: {} })), "names no image"],
    // A digest the registry does not have at the release's tag.
    [
      JSON.stringify(
        list({ images: { openbot: image(openbot.repository, other) } }),
      ),
      `openbot is ${other}, but ghcr.io/copilotkit/openbot:${TAG} is ${openbot.digest}`,
    ],
    // Another name for an image that is right, pulled from somewhere else.
    [
      JSON.stringify(
        list({
          images: {
            openbot: { ...openbot, reference: `example.com/x@${other}` },
          },
        }),
      ),
      "is not one of our images by its digest",
    ],
    [
      JSON.stringify(
        list({ images: { openbot: image("ghcr.io/someone/openbot", other) } }),
      ),
      "is not one of our images by its digest",
    ],
    // One of ours that was never published at this tag.
    [
      JSON.stringify(
        list({
          images: { agent: image("ghcr.io/copilotkit/openbot-agent", other) },
        }),
      ),
      "is not published",
    ],
  ] as const) {
    const result = await check(text);
    expect(result.code, words).toBe(1);
    expect(result.out, words).toContain(words);
    expect(result.written, words).toBeNull();
    expect(result.named, words).toBe("");
  }
});
