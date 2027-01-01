/**
 * A stable release stays a draft until the moment it becomes Latest.
 *
 * WHY. On 15 December 2026 v1.2.23 was published as a normal release at 21:56Z, before signing. Its
 * signed installers and latest.json went up at 22:35Z, and a staged-rollout hold kept it from Latest,
 * so installed apps were never offered it. But from 21:56Z it was public on the Releases page, and
 * from 22:35Z anyone could download its signed installers by version, before the signed build's proof
 * passed (about 23:20Z) and before it was made Latest (23:22Z). Now publish-release.yml creates it as
 * a draft, which nobody without push access can see or download from, and only
 * scripts/release-make-latest.sh publishes it: as it becomes Latest, in the same edit, or not Latest
 * once it is signed, when its staged rollout starts or a newer release already passed it. Downloads
 * sync, which copies a release to downloads.copilotkit.ai, is started only after that, so its token
 * stays read-only.
 *
 * Two halves:
 * - the real attach scripts, in the order the signing runs call them, against the pretend GitHub of
 *   scripts/release-fakes.ts, which treats a draft as GitHub does;
 * - a guard over every workflow, script and doc: nothing else publishes a stable release, nothing
 *   marks one Latest without publishing it in the same edit, latest.json goes up after the files it
 *   names, the attach jobs can see a draft, and no job that distributes a release has
 *   contents: write.
 */
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parse } from "yaml";
import { type FakeRepo, fakeRepo, runScript } from "./release-fakes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (about 1.5 s on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const mac = join(root, "desktop/scripts/publish-signed-mac.sh");
const windows = join(root, "desktop/scripts/publish-signed-windows.sh");
const updateFeed = join(root, "scripts/release-update-feed.sh");
const MAKE_LATEST = "scripts/release-make-latest.sh";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A draft release `tag` in a repository whose Latest release is `latest`. */
function draftRelease(latest: string): FakeRepo {
  const fake = fakeRepo(latest);
  cleanups.push(fake.cleanup);
  fake.draft();
  return fake;
}

/** One job folder with both signing runs' artifacts of `version`, as their attach jobs get them. */
function signed(version: string) {
  const dir = mkdtempSync(join(tmpdir(), "release-draft-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const build = JSON.stringify({ version, channel: "release" });
  mkdirSync(join(dir, "mac"));
  writeFileSync(join(dir, "mac/build-version.json"), build);
  writeFileSync(join(dir, `mac/OpenBot_${version}_aarch64.dmg`), "signed");
  writeFileSync(join(dir, `mac/OpenBot_${version}_x64.dmg`), "signed");
  for (const target of ["darwin-aarch64", "darwin-x86_64"]) {
    writeFileSync(join(dir, `mac/OpenBot-${target}.app.tar.gz`), "archive");
    writeFileSync(
      join(dir, `mac/OpenBot-${target}.app.tar.gz.sig`),
      `sig-${target}`,
    );
  }
  const nsis = join(dir, "windows/src-tauri/target/release/bundle/nsis");
  mkdirSync(nsis, { recursive: true });
  writeFileSync(join(dir, "windows/build-version.json"), build);
  writeFileSync(join(nsis, `OpenBot_${version}_x64-setup.exe`), "signed");
  writeFileSync(join(nsis, `OpenBot_${version}_x64-setup.exe.sig`), "sig-win");
  return dir;
}

/** One signing run's attach job, as the workflow runs it. */
function attach(
  fake: FakeRepo,
  dir: string,
  platform: "mac" | "windows",
  tag: string,
  makeLatest: string,
  env: Record<string, string> = {},
) {
  return runScript(
    platform === "mac" ? mac : windows,
    [],
    fake,
    {
      RELEASE_TAG: tag,
      MAKE_LATEST: makeLatest,
      ARTIFACTS: platform,
      RUNNER_TEMP: dir,
      FEED_RETRY_DELAY: "0",
      ...env,
    },
    dir,
  );
}

const publishing = (call: string) =>
  call.startsWith("gh release edit") && call.includes("--draft=false");

/**
 * Whether every Downloads sync the run started came after the release was published. The sync reads
 * releases with a read-only token, which GitHub shows no draft, so a sync started on a draft would
 * mirror nothing.
 */
function syncsReadPublished(fake: FakeRepo): boolean {
  const calls = fake.calls();
  const published = calls.findIndex(publishing);
  return calls.every(
    (call, index) =>
      !call.startsWith("gh workflow run downloads-sync.yml") ||
      (published >= 0 && published < index),
  );
}

describe("the attach scripts keep a stable release a draft until it is Latest", () => {
  for (const order of [
    ["windows", "mac"],
    ["mac", "windows"],
  ] as const) {
    test(`signed ${order[0]} first: still a draft after the first run, published and made Latest in one edit by the second`, () => {
      const fake = draftRelease("v0.2.0");
      const dir = signed("0.3.0");

      const first = attach(fake, dir, order[0], "v0.3.0", "true");
      expect(first.code).toBe(0);
      expect(fake.isDraft()).toBe(true);
      expect(fake.latest()).toBe("v0.2.0");
      expect(fake.calls().some(publishing)).toBe(false);

      const second = attach(fake, dir, order[1], "v0.3.0", "true");
      expect(second.code).toBe(0);
      expect(fake.isDraft()).toBe(false);
      expect(fake.latest()).toBe("v0.3.0");
      // One edit publishes it and makes it Latest: it is never public and not Latest.
      expect(
        fake.calls().filter((call) => call.startsWith("gh release edit")),
      ).toEqual([
        "gh release edit v0.3.0 -R CopilotKit/OpenBot --draft=false --latest",
      ]);
      // Downloads sync, started for the new Latest, reads it published.
      expect(
        fake
          .calls()
          .some((call) =>
            call.startsWith("gh workflow run downloads-sync.yml"),
          ),
      ).toBe(true);
      expect(syncsReadPublished(fake)).toBe(true);
      // Published only once every signed installer and the feed were on it.
      const [published] = fake.publishes();
      const held = (published ?? "").split(" ")[1]?.split(",") ?? [];
      expect(held).toEqual(
        expect.arrayContaining([
          "OpenBot-mac-arm64.dmg",
          "OpenBot-mac-x64.dmg",
          "OpenBot-windows-x64-setup.exe",
          "OpenBot-darwin-aarch64.app.tar.gz",
          "OpenBot-darwin-x86_64.app.tar.gz",
          "OpenBot_0.3.0_x64-setup.exe.sig",
          "latest.json",
        ]),
      );
      // The feed went up after every file it named, each time it was written.
      const uploads = fake.feedUploads();
      expect(uploads).toHaveLength(2);
      const named = (platform: string) =>
        platform === "mac"
          ? [
              "OpenBot-darwin-aarch64.app.tar.gz",
              "OpenBot-darwin-aarch64.app.tar.gz.sig",
              "OpenBot-darwin-x86_64.app.tar.gz",
              "OpenBot-darwin-x86_64.app.tar.gz.sig",
            ]
          : ["OpenBot_0.3.0_x64-setup.exe", "OpenBot_0.3.0_x64-setup.exe.sig"];
      expect(uploads[0]).toEqual(expect.arrayContaining(named(order[0])));
      expect(uploads[1]).toEqual(
        expect.arrayContaining([...named(order[0]), ...named(order[1])]),
      );
      // Then the feed the apps read is checked, through the Latest address.
      expect(fake.calls().at(-1)).toContain(
        "https://github.com/CopilotKit/OpenBot/releases/latest/download/latest.json",
      );
    });
  }

  // 15 December 2026: the branch release-hold-latest/v1.2.23 was pushed at the cut to keep v1.2.23
  // from Latest until the signed Mac build's proof passed. A hold for a check must keep the release
  // out of reach until the check passes: no publish, and no copy to downloads.copilotkit.ai.
  test("a release held by its branch for a check by hand stays a draft, published and synced nowhere, until the branch is deleted", () => {
    const fake = draftRelease("v0.2.0");
    fake.branch("release-hold-latest/v0.3.0");
    const dir = signed("0.3.0");
    expect(attach(fake, dir, "windows", "v0.3.0", "true").code).toBe(0);
    // The variable asking for a rollout does not start one past the branch either.
    const both = { HOLD_LATEST: "v0.3.0" };
    expect(attach(fake, dir, "mac", "v0.3.0", "true", both).code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(fake.latest()).toBe("v0.2.0");
    expect(fake.calls().some(publishing)).toBe(false);
    expect(
      fake.calls().some((call) => call.startsWith("gh workflow run")),
    ).toBe(false);

    // The check passed: the branch goes, and the same step publishes it as Latest.
    fake.deleteBranch("release-hold-latest/v0.3.0");
    const promoted = runScript(
      join(root, "scripts/release-make-latest.sh"),
      [],
      fake,
      { RELEASE_TAG: "v0.3.0", MAKE_LATEST: "true", FEED_RETRY_DELAY: "0" },
      dir,
    );
    expect(promoted.code).toBe(0);
    expect(fake.isDraft()).toBe(false);
    expect(fake.latest()).toBe("v0.3.0");
    expect(
      fake.calls().filter((call) => call.startsWith("gh release edit")),
    ).toEqual([
      "gh release edit v0.3.0 -R CopilotKit/OpenBot --draft=false --latest",
    ]);
    expect(syncsReadPublished(fake)).toBe(true);
  });

  test("a staged rollout, asked for by RELEASE_HOLD_LATEST, publishes the release not Latest before the sync copies it", () => {
    const fake = draftRelease("v0.2.0");
    const dir = signed("0.3.0");
    const hold = { HOLD_LATEST: "v0.2.9, v0.3.0" };
    expect(attach(fake, dir, "windows", "v0.3.0", "true", hold).code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(attach(fake, dir, "mac", "v0.3.0", "true", hold).code).toBe(0);
    expect(fake.isDraft()).toBe(false);
    expect(fake.latest()).toBe("v0.2.0");
    expect(
      fake.calls().filter((call) => call.startsWith("gh release edit")),
    ).toEqual([
      "gh release edit v0.3.0 -R CopilotKit/OpenBot --draft=false --latest=false",
    ]);
    const calls = fake.calls();
    const sync = calls.findIndex(
      (call) =>
        call.startsWith("gh workflow run downloads-sync.yml") &&
        call.includes("-f tag=v0.3.0 -f rollout=true"),
    );
    expect(sync).toBeGreaterThan(calls.findIndex(publishing));
    expect(syncsReadPublished(fake)).toBe(true);
  });

  test("a patch to an older line, passed by a newer Latest release, is published not Latest once it is signed", () => {
    const fake = draftRelease("v0.4.0");
    const dir = signed("0.3.1");
    // `verify` decided it does not become Latest.
    expect(attach(fake, dir, "windows", "v0.3.1", "false").code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(attach(fake, dir, "mac", "v0.3.1", "false").code).toBe(0);
    expect(fake.isDraft()).toBe(false);
    expect(fake.latest()).toBe("v0.4.0");
    expect(
      fake.calls().filter((call) => call.startsWith("gh release edit")),
    ).toEqual([
      "gh release edit v0.3.1 -R CopilotKit/OpenBot --draft=false --latest=false",
    ]);
  });

  test("signing a draft again by hand, without make-latest, leaves it a draft", () => {
    const fake = draftRelease("v0.2.0");
    const dir = signed("0.3.0");
    expect(attach(fake, dir, "windows", "v0.3.0", "false").code).toBe(0);
    expect(attach(fake, dir, "mac", "v0.3.0", "false").code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(fake.latest()).toBe("v0.2.0");
    expect(fake.calls().some(publishing)).toBe(false);
  });

  test("a token without push access cannot find a draft by its tag, so nothing is attached with one", () => {
    const fake = draftRelease("v0.2.0");
    const dir = signed("0.3.0");
    const result = attach(fake, dir, "windows", "v0.3.0", "true", {
      GH_TOKEN: "read-only",
    });
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("release not found");
    expect(
      fake.calls().some((call) => call.startsWith("gh release upload")),
    ).toBe(false);
  });

  test("latest.json is never written naming a file that is not on the release yet", () => {
    const fake = draftRelease("v0.2.0");
    const dir = signed("0.3.0");
    const nsis = "windows/src-tauri/target/release/bundle/nsis";
    const result = runScript(
      updateFeed,
      [`windows-x86_64=${nsis}/OpenBot_0.3.0_x64-setup.exe`],
      fake,
      { RELEASE_TAG: "v0.3.0", VERSION: "0.3.0", RUNNER_TEMP: dir },
      dir,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "OpenBot_0.3.0_x64-setup.exe is not on v0.3.0 yet",
    );
    expect(fake.assets()).not.toContain("latest.json");
    expect(fake.feedUploads()).toEqual([]);
  });
});

/**
 * A release that carries the native app for Apple silicon and Windows, and the regular one for
 * Intel, in one latest.json (scripts/release-app.sh). The same attach scripts, handed the builds as
 * Desktop macOS signing and Release signing's `attach-native` hand them.
 */
describe("a release that carries the native app", () => {
  const COMMIT = "a".repeat(40);
  const LIST = `${JSON.stringify({ version: "v0.3.0", commit: COMMIT, images: {} }, null, 2)}\n`;
  const sha256 = (text: string) =>
    new Bun.CryptoHasher("sha256").update(text).digest("hex");

  /** A signature as sign-update-archive.sh writes it: the version in the trusted comment. */
  const regularSig = (file: string, version = "0.3.0") =>
    Buffer.from(
      `untrusted comment: signature from tauri secret key\nAA==\ntrusted comment: timestamp:1\tfile:${file}\tversion:${version}\nAA==\n`,
    ).toString("base64");
  const ARM = "OpenBot-darwin-aarch64.app.tar.gz";
  const INTEL = "OpenBot-darwin-x86_64.app.tar.gz";
  const SETUP = "OpenBot_0.3.0_x64-setup.exe";
  const NSIS = "windows/src-tauri/target/release/bundle/nsis";
  const REGULAR = [
    "OpenBot-regular-darwin-aarch64.app.tar.gz",
    "OpenBot-regular-darwin-aarch64.app.tar.gz.sig",
    "OpenBot-regular_0.3.0_x64-setup.exe",
    "OpenBot-regular_0.3.0_x64-setup.exe.sig",
    "regular.json",
  ];

  function nativeRelease() {
    const fake = draftRelease("v0.2.0");
    fake.app("native");
    fake.attachFile("container-images.json", LIST);
    return fake;
  }

  /** `signed()`'s regular builds, and beside them the native ones, each artifact's files at its top. */
  function builds(record: Record<string, unknown> = {}) {
    const dir = signed("0.3.0");
    for (const [path, file] of [
      [`mac/${ARM}`, ARM],
      [`mac/${INTEL}`, INTEL],
      [`${NSIS}/${SETUP}`, SETUP],
    ] as const)
      writeFileSync(join(dir, `${path}.sig`), regularSig(file));
    const native = JSON.stringify({
      version: "0.3.0",
      channel: "release",
      sourceSha: COMMIT,
      pinnedImages: "v0.3.0",
      pinnedImagesSha256: sha256(LIST),
      ...record,
    });
    for (const [folder, files] of Object.entries({
      "native-mac": {
        "OpenBot_0.3.0_aarch64.dmg": "native",
        "OpenBot-darwin-aarch64.app.tar.gz": "native archive",
        "OpenBot-darwin-aarch64.app.tar.gz.sig": "native-sig-mac",
      },
      "native-windows": {
        "OpenBot_0.3.0_x64-setup.exe": "native",
        "OpenBot_0.3.0_x64-setup.exe.sig": "native-sig-windows",
      },
    })) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, "build-version.json"), native);
      for (const [name, content] of Object.entries(files))
        writeFileSync(join(dir, folder, name), content);
    }
    return dir;
  }
  const attachRegular = (
    fake: FakeRepo,
    dir: string,
    platform: "mac" | "windows",
  ) => attach(fake, dir, platform, "v0.3.0", "true");
  const attachNative = (
    fake: FakeRepo,
    dir: string,
    platform: "mac" | "windows",
  ) =>
    attach(fake, dir, platform, "v0.3.0", "", {
      ARTIFACTS: `native-${platform}`,
    });
  const attachAll = (fake: FakeRepo, dir: string) => {
    for (const platform of ["windows", "mac"] as const)
      expect(attachRegular(fake, dir, platform).code).toBe(0);
    for (const platform of ["windows", "mac"] as const)
      expect(attachNative(fake, dir, platform).code).toBe(0);
  };
  /** What the tester saves before downloading, by scripts/release-sums.sh. */
  const saveSums = (fake: FakeRepo, dir: string) => {
    const sums = runScript(
      join(root, "scripts/release-sums.sh"),
      ["v0.3.0"],
      fake,
      {},
      dir,
    );
    expect(sums.code).toBe(0);
    writeFileSync(join(dir, "sums.txt"), sums.out);
    return sums.out;
  };
  const publishByHand = (
    fake: FakeRepo,
    dir: string,
    env: Record<string, string> = { RELEASE_SUMS: "sums.txt" },
  ) =>
    runScript(
      join(root, MAKE_LATEST),
      [],
      fake,
      {
        RELEASE_TAG: "v0.3.0",
        MAKE_LATEST: "true",
        FEED_RETRY_DELAY: "0",
        ...env,
      },
      dir,
    );
  const uploads = (fake: FakeRepo) =>
    fake.calls().filter((call) => call.startsWith("gh release upload"));

  test("the normal names and latest.json carry native for Apple silicon and Windows, and the regular app for Intel", () => {
    const fake = nativeRelease();
    const dir = builds();
    attachAll(fake, dir);
    expect(fake.file("OpenBot-mac-arm64.dmg")).toBe("native");
    expect(fake.file("OpenBot_0.3.0_aarch64.dmg")).toBe("native");
    expect(fake.file("OpenBot-windows-x64-setup.exe")).toBe("native");
    expect(fake.file("OpenBot-mac-x64.dmg")).toBe("signed");
    const base =
      "https://github.com/CopilotKit/OpenBot/releases/download/v0.3.0";
    const feed = JSON.parse(fake.file("latest.json"));
    expect(feed.version).toBe("0.3.0");
    expect(feed.platforms).toEqual({
      "darwin-aarch64": {
        url: `${base}/OpenBot-darwin-aarch64.app.tar.gz`,
        signature: "native-sig-mac",
      },
      "darwin-x86_64": {
        url: `${base}/OpenBot-darwin-x86_64.app.tar.gz`,
        signature: regularSig(INTEL),
      },
      "windows-x86_64": {
        url: `${base}/OpenBot_0.3.0_x64-setup.exe`,
        signature: "native-sig-windows",
      },
    });
    // What an installed native app puts the regular app back from: the same feed, naming the
    // regular builds under names no download link has, and the one Intel archive.
    const regular = JSON.parse(fake.file("regular.json"));
    expect(regular.version).toBe("0.3.0");
    expect(regular.platforms).toEqual({
      "darwin-aarch64": {
        url: `${base}/OpenBot-regular-darwin-aarch64.app.tar.gz`,
        signature: regularSig(ARM),
      },
      "darwin-x86_64": {
        url: `${base}/${INTEL}`,
        signature: regularSig(INTEL),
      },
      "windows-x86_64": {
        url: `${base}/OpenBot-regular_0.3.0_x64-setup.exe`,
        signature: regularSig(SETUP),
      },
    });
    expect(fake.file("OpenBot-regular-darwin-aarch64.app.tar.gz")).toBe(
      "archive",
    );
    expect(fake.file("OpenBot-regular_0.3.0_x64-setup.exe")).toBe("signed");
  });

  test("the regular builds give the release its Intel files, and the rest only under regular.json's names", () => {
    const fake = nativeRelease();
    const dir = builds();
    for (const platform of ["mac", "windows"] as const)
      expect(attachRegular(fake, dir, platform).code).toBe(0);
    expect(fake.assets()).toEqual([
      "OpenBot-darwin-x86_64.app.tar.gz",
      "OpenBot-darwin-x86_64.app.tar.gz.sig",
      "OpenBot-mac-x64.dmg",
      ...REGULAR.slice(0, 4),
      "OpenBot_0.3.0_x64.dmg",
      "container-images.json",
      "latest.json",
      "regular.json",
    ]);
    expect(
      Object.keys(JSON.parse(fake.file("latest.json")).platforms),
    ).toEqual(["darwin-x86_64"]);
  });

  test("whichever attach is last, the full release stays a draft until a person publishes the tested files", () => {
    for (const regularLast of [false, true]) {
      const fake = nativeRelease();
      const dir = builds();
      if (!regularLast) attachAll(fake, dir);
      else
        for (const attachOne of [attachNative, attachRegular])
          for (const platform of ["windows", "mac"] as const)
            expect(attachOne(fake, dir, platform).code).toBe(0);
      // Nor by a run that says it becomes Latest, without the sums.
      expect(publishByHand(fake, dir, {}).code).toBe(0);
      expect(fake.isDraft()).toBe(true);
      expect(fake.latest()).toBe("v0.2.0");
      expect(fake.calls().some(publishing)).toBe(false);

      const listed = saveSums(fake, dir);
      expect(listed).toContain(
        `${sha256("native")}  OpenBot-mac-arm64.dmg\n`,
      );
      for (const name of REGULAR) expect(listed).toContain(`  ${name}\n`);
      const before = uploads(fake).length;
      expect(publishByHand(fake, dir).code).toBe(0);
      expect(fake.isDraft()).toBe(false);
      expect(fake.latest()).toBe("v0.3.0");
      // The very files that were tested: nothing went up in between.
      expect(uploads(fake)).toHaveLength(before);
    }
  });

  test("a file changed after the test is not published", () => {
    const fake = nativeRelease();
    const dir = builds();
    attachAll(fake, dir);
    saveSums(fake, dir);
    fake.attachFile("OpenBot-windows-x64-setup.exe", "signed again");
    const result = publishByHand(fake, dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain("are not the ones in sums.txt");
    expect(fake.isDraft()).toBe(true);
  });

  test("the hold branch still holds the tested files back", () => {
    const fake = nativeRelease();
    const dir = builds();
    attachAll(fake, dir);
    saveSums(fake, dir);
    fake.branch("release-hold-latest/v0.3.0");
    expect(publishByHand(fake, dir).code).toBe(0);
    expect(fake.isDraft()).toBe(true);
  });

  test("the tested files can go to a staged rollout first", () => {
    const fake = nativeRelease();
    const dir = builds();
    attachAll(fake, dir);
    saveSums(fake, dir);
    expect(
      publishByHand(fake, dir, {
        RELEASE_SUMS: "sums.txt",
        HOLD_LATEST: "v0.3.0",
      }).code,
    ).toBe(0);
    expect(fake.isDraft()).toBe(false);
    expect(fake.latest()).toBe("v0.2.0");
    expect(
      fake
        .calls()
        .some((call) => call.includes("-f tag=v0.3.0 -f rollout=true")),
    ).toBe(true);
  });

  test("the release is not complete, so never published, without the regular builds and their feed", () => {
    const fake = nativeRelease();
    const dir = builds();
    expect(attachRegular(fake, dir, "mac").code).toBe(0);
    for (const platform of ["windows", "mac"] as const)
      expect(attachNative(fake, dir, platform).code).toBe(0);
    saveSums(fake, dir);
    const result = publishByHand(fake, dir);
    expect(result.out).toContain("OpenBot-regular_0.3.0_x64-setup.exe");
    expect(fake.isDraft()).toBe(true);
    // Its file there, and not in the feed: still not complete.
    fake.attachFile("OpenBot-regular_0.3.0_x64-setup.exe", "signed");
    fake.attachFile("OpenBot-regular_0.3.0_x64-setup.exe.sig", "sig");
    saveSums(fake, dir);
    expect(publishByHand(fake, dir).out).toContain(
      "windows-x86_64 in regular.json",
    );
    expect(fake.isDraft()).toBe(true);
    expect(fake.latest()).toBe("v0.2.0");
  });

  test("neither feed names the other app's build, and regular.json none the native app would refuse", () => {
    const fake = nativeRelease();
    const dir = builds();
    const regular = "OpenBot-regular_0.3.0_x64-setup.exe";
    writeFileSync(join(dir, regular), "signed");
    writeFileSync(join(dir, `${regular}.sig`), regularSig(SETUP));
    const write = (feed: string, file: string) =>
      runScript(
        updateFeed,
        [`windows-x86_64=${file}`],
        fake,
        {
          FEED: feed,
          RELEASE_TAG: "v0.3.0",
          VERSION: "0.3.0",
          RUNNER_TEMP: dir,
        },
        dir,
      );
    expect(write("latest.json", regular).out).toContain(
      "latest.json does not name it for windows-x86_64",
    );
    expect(write("regular.json", `${NSIS}/${SETUP}`).out).toContain(
      "regular.json does not name it for windows-x86_64",
    );
    for (const sig of ["no-version", regularSig(SETUP, "0.2.0")]) {
      writeFileSync(join(dir, `${regular}.sig`), sig);
      const result = write("regular.json", regular);
      expect(result.code).toBe(1);
      expect(result.out).toContain("does not carry version 0.3.0");
    }
    expect(uploads(fake)).toEqual([]);
  });

  test("a release that carries the regular app has no regular.json and no second copy of anything", () => {
    const fake = nativeRelease();
    fake.app("regular");
    const dir = builds();
    for (const platform of ["windows", "mac"] as const)
      expect(attachRegular(fake, dir, platform).code).toBe(0);
    expect(fake.latest()).toBe("v0.3.0");
    for (const name of REGULAR) expect(fake.assets()).not.toContain(name);
  });

  test("a native build that is not this release's own is not attached", () => {
    for (const [record, words] of [
      [{ pinnedImages: "v0.2.9" }, "carries the images of v0.2.9"],
      [
        { pinnedImagesSha256: sha256(`${LIST} `) },
        "is not the container-images.json of v0.3.0",
      ],
      [{ pinnedImagesSha256: undefined }, "not recorded"],
      [{ sourceSha: "b".repeat(40) }, `was built from ${"b".repeat(40)}`],
    ] as const)
      for (const platform of ["mac", "windows"] as const) {
        const fake = nativeRelease();
        const result = attachNative(fake, builds(record), platform);
        expect(result.code, words).toBe(1);
        expect(result.out).toContain(words);
        expect(uploads(fake), words).toEqual([]);
      }
  });

  test("the native files of a published release are not replaced", () => {
    const fake = fakeRepo("v0.3.0");
    cleanups.push(fake.cleanup);
    fake.app("native");
    fake.attachFile("container-images.json", LIST);
    const result = attachNative(fake, builds(), "mac");
    expect(result.code).toBe(1);
    expect(result.out).toContain("v0.3.0 is already published");
    expect(uploads(fake)).toEqual([]);
  });

  // The way back: desktop/release-app.json says `regular`, and every platform gets the regular app.
  test("a release that carries the regular app refuses a native build", () => {
    const fake = nativeRelease();
    fake.app("regular");
    for (const platform of ["mac", "windows"] as const) {
      const result = attachNative(fake, builds(), platform);
      expect(result.code).toBe(1);
      expect(result.out).toContain("v0.3.0 carries the regular app");
    }
    expect(uploads(fake)).toEqual([]);
  });

  test("which app a release carries is the committed file's, and a candidate's is always the regular one", () => {
    const fake = nativeRelease();
    const app = (tag: string, env: Record<string, string> = {}) =>
      runScript(
        join(root, "scripts/release-app.sh"),
        [tag],
        fake,
        env,
        root,
      );
    expect(app("v0.3.0").out).toBe("native\n");
    expect(app("v0.3.0-rc.1").out).toBe("regular\n");
    expect(
      app("v0.3.0", {
        RELEASE_APP_FILE: join(root, "desktop/release-app.json"),
      }).code,
    ).toBe(0);
    fake.app("nativ");
    expect(app("v0.3.0").code).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// The guard: every workflow, composite action, script and doc that could publish a release.

/** Every file under `dir` (relative to the repository root) with one of `extensions`. */
// ci-reads: .github/** scripts/** desktop/scripts/** docs/**
function files(dir: string, extensions: string[]): string[] {
  const found: string[] = [];
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      if (name === "node_modules" || name === "fixtures") continue;
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (extensions.some((extension) => name.endsWith(extension)))
        found.push(relative(root, full));
    }
  };
  walk(join(root, dir));
  return found;
}

/** The fakes and tests describe GitHub; they publish nothing. */
const notReleaseCode = (path: string) =>
  path.endsWith(".test.ts") || /(^|\/)[a-z-]*fakes\.ts$/.test(path);

const code = [
  ...files(".github", [".yml", ".yaml"]),
  ...files("scripts", [".sh", ".ts"]),
  ...files("desktop/scripts", [".sh", ".ts"]),
].filter((path) => !notReleaseCode(path));

/** A file's shell commands, each joined across its `\` continuation lines, with where it starts. */
function commands(path: string): { line: number; text: string }[] {
  const lines = readFileSync(join(root, path), "utf8").split("\n");
  const out: { line: number; text: string }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const start = index;
    let text = lines[index] ?? "";
    while (text.trimEnd().endsWith("\\") && index + 1 < lines.length) {
      index++;
      text = `${text.trimEnd().slice(0, -1)} ${(lines[index] ?? "").trim()}`;
    }
    if (!text.trimStart().startsWith("#")) out.push({ line: start + 1, text });
  }
  return out;
}

describe("only the make-Latest step publishes a stable release", () => {
  test("the guard reads the files it guards", () => {
    expect(code).toContain(".github/workflows/publish-release.yml");
    expect(code).toContain(MAKE_LATEST);
    expect(code).toContain("desktop/scripts/publish-signed-mac.sh");
    expect(code.some((path) => path.startsWith(".github/actions/"))).toBe(true);
  });

  test("nothing but scripts/release-make-latest.sh turns a draft into a published release", () => {
    const publishes =
      /--draft=false|--draft\s+false|\bdraft["']?\s*[:=]\s*["']?false\b/;
    const offenders = code.flatMap((path) =>
      commands(path)
        .filter(({ text }) => publishes.test(text))
        .map(({ line, text }) => `${path}:${line}: ${text.trim()}`),
    );
    expect(
      offenders.filter((found) => !found.startsWith(`${MAKE_LATEST}:`)),
    ).toEqual([]);
    // And it does, in exactly its two ways: not Latest for a rollout, Latest, not Latest for a
    // release a newer one passed.
    expect(
      offenders.map((found) => found.replace(/^.*\/gh\.sh" /, "")),
    ).toEqual([
      'release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest=false',
      'release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest',
      'release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest=false',
    ]);
  });

  test("every release a workflow or script creates is a draft or a prerelease", () => {
    const offenders: string[] = [];
    for (const path of code) {
      const text = readFileSync(join(root, path), "utf8");
      // The flag lists a create is given: every one must make a draft or a prerelease.
      for (const match of text.matchAll(/create_flags=\(([^)]*)\)/g)) {
        const flags = match[1] ?? "";
        if (
          !/--draft\b(?!=false)/.test(flags) &&
          !flags.includes("--prerelease")
        )
          offenders.push(`${path}: create_flags=(${flags})`);
      }
      for (const { line, text: command } of commands(path)) {
        const cli = /\brelease create\b/.test(command);
        const api =
          /(-X|--method)\s+POST\b/.test(command) &&
          /repos\/[^ "']+\/releases(["'\s]|$)/.test(command);
        if (!cli && !api) continue;
        const flagged =
          /--draft\b(?!=false)/.test(command) ||
          /--prerelease\b/.test(command) ||
          /\bdraft=true\b/.test(command) ||
          command.includes("create_flags[@]");
        if (!flagged) offenders.push(`${path}:${line}: ${command.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("Latest is never asked for without publishing in the same edit, docs included", () => {
    const docs = files("docs", [".md"]);
    const offenders = [...code, ...docs].flatMap((path) =>
      commands(path)
        .filter(
          ({ text }) =>
            /\brelease edit\b/.test(text) &&
            /--latest(?!=false)\b/.test(text) &&
            !text.includes("--draft=false"),
        )
        .map(({ line, text }) => `${path}:${line}: ${text.trim()}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe("latest.json goes up after the files it names", () => {
  test("each attach script uploads every installer and signature before it writes the feed", () => {
    for (const path of [
      "desktop/scripts/publish-signed-mac.sh",
      "desktop/scripts/publish-signed-windows.sh",
    ]) {
      const lines = commands(path);
      const feed = lines.findIndex(({ text }) =>
        text.includes("scripts/release-update-feed.sh"),
      );
      const lastUpload = lines.findLastIndex(({ text }) =>
        /\brelease upload\b/.test(text),
      );
      expect({ path, feed: feed > 0 }).toEqual({ path, feed: true });
      expect({ path, uploadsBeforeFeed: lastUpload < feed }).toEqual({
        path,
        uploadsBeforeFeed: true,
      });
    }
  });

  test("no workflow or script but scripts/release-update-feed.sh uploads latest.json", () => {
    const offenders = code.flatMap((path) =>
      commands(path)
        .filter(
          ({ text }) =>
            /\brelease upload\b/.test(text) && /\blatest\.json\b/.test(text),
        )
        .map(({ line, text }) => `${path}:${line}: ${text.trim()}`),
    );
    expect(
      offenders.filter(
        (found) => !found.startsWith("scripts/release-update-feed.sh:"),
      ),
    ).toEqual([]);
  });
});

type Workflow = {
  permissions?: Record<string, string> | string;
  jobs?: Record<
    string,
    {
      permissions?: Record<string, string> | string;
      steps?: { run?: string; with?: Record<string, unknown> }[];
    }
  >;
};

/** Every job of every workflow, with its effective token permissions and the commands it runs. */
function jobs() {
  return files(".github/workflows", [".yml", ".yaml"]).flatMap((path) => {
    const workflow = parse(readFileSync(join(root, path), "utf8")) as Workflow;
    return Object.entries(workflow.jobs ?? {}).map(([name, job]) => ({
      path,
      name,
      permissions: job.permissions ?? workflow.permissions,
      runs: (job.steps ?? [])
        .flatMap((step) => (step.run ?? "").split("\n"))
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n"),
      roles: (job.steps ?? []).map((step) =>
        String(step.with?.["role-to-assume"] ?? ""),
      ),
    }));
  });
}

/** `contents` as the token gets it: a job given `write-all` has write, one given nothing has none. */
function contents(permissions: Record<string, string> | string | undefined) {
  if (typeof permissions === "string") return permissions.replace(/-all$/, "");
  return permissions?.contents ?? "none";
}

describe("the attach jobs can see a draft, and nothing that copies a release elsewhere needs to", () => {
  // GitHub shows a draft only to a token with push access
  // (docs.github.com/en/rest/releases/releases: "Only users with push access will receive listings
  // for draft releases"); for the workflow's token that is `contents: write`, which the attach jobs
  // have anyway to upload.
  test("each signing attach job has contents: write", () => {
    const attachers = jobs().filter(({ runs }) =>
      /desktop\/scripts\/publish-signed-(mac|windows)\.sh/.test(runs),
    );
    expect(attachers.length).toBeGreaterThan(0);
    expect(
      attachers
        .filter((job) => contents(job.permissions) !== "write")
        .map(({ path, name }) => `${path} ${name}`),
    ).toEqual([]);
  });

  // Downloads sync copies a release to downloads.copilotkit.ai and reads it with a read-only token.
  // It is started only once the release is published (the attach tests above), so it never needs
  // to see a draft, and its token must never grow to write: with contents: write it could change or
  // publish the releases it reads.
  test("no job that distributes a release has contents: write", () => {
    const distributors = jobs().filter(
      ({ runs, roles }) =>
        /scripts\/downloads-[\w-]+\.(sh|ts)\b/.test(runs) ||
        roles.some((role) => role.includes("openbot-release-downloads")),
    );
    // Not blind: the sync job is one of them.
    expect(distributors.map(({ path, name }) => `${path} ${name}`)).toContain(
      ".github/workflows/downloads-sync.yml sync",
    );
    expect(
      distributors
        .filter((job) => contents(job.permissions) === "write")
        .map(({ path, name }) => `${path} ${name}: contents write`),
    ).toEqual([]);
  });

  test("Downloads sync never changes a release", () => {
    for (const path of [
      "scripts/downloads-sync.sh",
      "scripts/downloads-images.ts",
    ]) {
      const text = readFileSync(join(root, path), "utf8");
      expect({
        path,
        writes:
          /\brelease (upload|edit|create|delete|delete-asset)\b|"(upload|edit|create|delete|delete-asset)",/.test(
            text,
          ),
      }).toEqual({ path, writes: false });
    }
    const sync = readFileSync(
      join(root, ".github/workflows/downloads-sync.yml"),
      "utf8",
    );
    const older = [
      ...sync.matchAll(/release-older-installers\.sh\s+(\S+)/g),
    ].map((match) => match[1]);
    // Its GitHub side removes assets; the sync runs only the bucket side.
    expect(older).toEqual(["bucket"]);
  });
});
