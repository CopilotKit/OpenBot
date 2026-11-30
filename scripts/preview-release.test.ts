import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  buildPreviewFeed,
  previewCandidate,
  selectPreviewCandidate,
} from "./preview-release";

const commit = "a".repeat(40);
const version = `1.2.4-internal.200.1.g${commit.slice(0, 12)}`;
const repository = "CopilotKit/OpenBot";
function fixture(channel = "dev") {
  const version = `1.2.4-internal.200.${channel === "nightly" ? 0 : 1}.g${commit.slice(0, 12)}`;
  const releaseTag = `v${version}`;
  const base = `https://github.com/${repository}/releases/download/${releaseTag}`;
  const release = JSON.parse(
    readFileSync(
      "desktop/src-tauri/test-fixtures/release-manifest-v1.1.0.json",
      "utf8",
    ),
  );
  release.version = releaseTag;
  release.source.commit = commit;
  release.source.upstreamCommit = commit;
  release.distribution.channel = channel;
  const candidate = {
    schemaVersion: 1,
    channel,
    version,
    sourceSha: commit,
    sequence: 200,
    repository,
  };
  const pins = {
    version: releaseTag,
    commit,
    images: release.artifacts.images,
  };
  const feed = {
    version,
    notes: "Fixes for testing.",
    pub_date: "2026-11-30T08:00:00Z",
    platforms: Object.fromEntries(
      ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"].map((target) => [
        target,
        { url: `${base}/${target}.bin`, signature: "signed-archive" },
      ]),
    ),
  };
  return { candidate, release, pins, feed, repository, releaseTag };
}

describe("preview candidates", () => {
  test("continuous and nightly candidates have distinct identities ordered after the shared sequence", () => {
    const metadata = { version, sourceSha: commit, channel: "internal" };
    const dev = previewCandidate(metadata, "dev", repository);
    const nightly = previewCandidate(
      { ...metadata, version: fixture("nightly").candidate.version },
      "nightly",
      repository,
    );
    expect(dev.version).not.toBe(nightly.version);
    expect(dev.sequence).toBe(200);
    expect(nightly.channel).toBe("nightly");
  });
  test.each(["stable", "beta", "main", ""])(
    "does not turn %s into a preview channel",
    (channel) => {
      expect(() =>
        previewCandidate(
          { version, sourceSha: commit, channel: "internal" },
          channel,
          repository,
        ),
      ).toThrow();
    },
  );
  test("refuses versions whose commit identifier disagrees with the source", () => {
    expect(() =>
      previewCandidate(
        { version, sourceSha: "b".repeat(40), channel: "internal" },
        "dev",
        repository,
      ),
    ).toThrow();
  });
  test("a nightly picks a successful push to main, never a pull request workflow run", () => {
    const runs = [
      {
        head_sha: "b".repeat(40),
        head_branch: "main",
        event: "pull_request",
        conclusion: "success",
        run_number: 99,
      },
      {
        head_sha: commit,
        head_branch: "main",
        event: "push",
        conclusion: "success",
        run_number: 98,
      },
      {
        head_sha: "c".repeat(40),
        head_branch: "main",
        event: "push",
        conclusion: "failure",
        run_number: 100,
      },
    ];
    expect(selectPreviewCandidate(runs)).toBe(commit);
    expect(() => selectPreviewCandidate([])).toThrow();
  });
});

describe("complete preview feeds", () => {
  test.each(["nightly", "dev"])(
    "publishes %s only to its own channel pointer",
    (channel) => {
      const result = buildPreviewFeed(fixture(channel));
      expect(result.pointerTag).toBe(`updates-${channel}`);
      expect(result.feed.version).toBe(fixture(channel).candidate.version);
      expect(result.feed.preview.channel).toBe(channel);
      expect(result.archives).toHaveLength(3);
    },
  );
  test("requires every supported platform before any channel changes", () => {
    const f = fixture();
    delete f.feed.platforms["darwin-x86_64"];
    expect(() => buildPreviewFeed(f)).toThrow(/platform/);
  });
  test("refuses artifact URLs outside the immutable source release", () => {
    const f = fixture();
    f.feed.platforms["windows-x86_64"].url = "https://evil.example/update.exe";
    expect(() => buildPreviewFeed(f)).toThrow(/immutable/);
  });
  test("refuses a source mismatch or unpinned runtime image", () => {
    const f = fixture();
    f.pins.commit = "b".repeat(40);
    expect(() => buildPreviewFeed(f)).toThrow(/commit/);
    const g = fixture();
    g.pins.images.server.reference = "ghcr.io/copilotkit/openbot:main";
    expect(() => buildPreviewFeed(g)).toThrow();
  });
  test("refuses release policy, channel, and version mismatches", () => {
    const f = fixture();
    f.release.distribution.channel = "stable";
    expect(() => buildPreviewFeed(f)).toThrow(/channel/);
    const g = fixture();
    g.feed.version = "1.2.4";
    expect(() => buildPreviewFeed(g)).toThrow(/version/);
  });
  test("refuses older, equal-but-different, and malformed pointer identities", () => {
    const f = fixture();
    expect(() =>
      buildPreviewFeed({
        ...f,
        current: {
          version: "1.2.4-internal.201.1.gbbbbbbbbbbbb",
          preview: {
            ...f.candidate,
            version: "1.2.4-internal.201.1.gbbbbbbbbbbbb",
            sequence: 201,
            sourceSha: "b".repeat(40),
          },
        },
      }),
    ).toThrow(/older/);
    expect(() =>
      buildPreviewFeed({
        ...f,
        current: {
          version,
          preview: { ...f.candidate, sourceSha: "b".repeat(40) },
        },
      }),
    ).toThrow();
    expect(() =>
      buildPreviewFeed({ ...f, current: { version: "garbage" } }),
    ).toThrow();
  });
  test("equal publication of the exact same release is a no-op", () => {
    const f = fixture();
    const first = buildPreviewFeed(f);
    expect(buildPreviewFeed({ ...f, current: first.feed }).unchanged).toBe(
      true,
    );
  });
});

test("publication invokes cryptographic archive verification and propagates refusal", async () => {
  const { verifyPreviewSignature } = await import("./publish-preview");
  let called: string[] = [];
  expect(() =>
    verifyPreviewSignature(
      "/signed/archive",
      Buffer.from("bad signature").toString("base64"),
      Buffer.from("trusted key").toString("base64"),
      (args) => {
        called = args;
        throw new Error("signature rejected");
      },
    ),
  ).toThrow("signature rejected");
  expect(called[0]).toBe("minisign");
  expect(called).toContain("-V");
  expect(called).toContain("/signed/archive");
});

test("one main SHA publishes both channels without replacing either immutable release", () => {
  const dev = fixture("dev");
  const nightly = fixture("nightly");
  const immutable = new Map<string, string>();
  for (const candidate of [dev, nightly]) {
    expect(immutable.has(candidate.releaseTag)).toBe(false);
    immutable.set(candidate.releaseTag, JSON.stringify(candidate));
  }
  const originalDev = immutable.get(dev.releaseTag);
  const originalNightly = immutable.get(nightly.releaseTag);
  const devPublished = buildPreviewFeed(dev);
  const nightlyPublished = buildPreviewFeed(nightly);
  expect(devPublished.feed.preview.sourceSha).toBe(
    nightlyPublished.feed.preview.sourceSha,
  );
  expect(devPublished.feed.version).not.toBe(nightlyPublished.feed.version);
  expect(devPublished.archives[0]?.url).not.toBe(
    nightlyPublished.archives[0]?.url,
  );
  expect(
    buildPreviewFeed({ ...dev, current: devPublished.feed }).unchanged,
  ).toBe(true);
  expect(
    buildPreviewFeed({ ...nightly, current: nightlyPublished.feed }).unchanged,
  ).toBe(true);
  expect(immutable.get(dev.releaseTag)).toBe(originalDev);
  expect(immutable.get(nightly.releaseTag)).toBe(originalNightly);
  expect(() =>
    buildPreviewFeed({ ...nightly, releaseTag: dev.releaseTag }),
  ).toThrow();
});

test("channel rank cannot be relabeled under the other channel", () => {
  expect(() =>
    previewCandidate(
      { version, sourceSha: commit, channel: "internal" },
      "nightly",
      repository,
    ),
  ).toThrow();
});
