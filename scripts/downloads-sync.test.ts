/**
 * What downloads.copilotkit.ai serves. scripts/downloads-sync.sh mirrors the Latest stable release's
 * signed installers into the bucket behind it, and runs here as the workflow runs it, against a
 * pretend `gh` and `aws` (scripts/downloads-fakes.ts). The website links to this address, so it
 * must only ever serve signed installers, and change only when a stable release becomes Latest.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUCKET,
  DISTRIBUTION,
  type FakeDownloads,
  fakeDownloads,
} from "./downloads-fakes";
import { type FakeRepo, fakeRepo, feedFor, runScript } from "./release-fakes";

const root = join(import.meta.dir, "..");
const sync = join(root, "scripts/downloads-sync.sh");
const makeLatest = join(root, "scripts/release-make-latest.sh");

// Each sync is a real bash run that starts a few hundred short processes (jq, openssl, awk and the
// fakes). On the macOS runner that is about 2.4 seconds a sync, and most tests here sync twice, so
// the 5-second default timed out the ones that did. Nothing in a sync waits on a timer or a network.
setDefaultTimeout(15_000);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function downloads(): FakeDownloads {
  const fake = fakeDownloads();
  cleanups.push(fake.cleanup);
  return fake;
}

/** A stable release as the signing runs leave it: each installer signed, under both names. */
function signed(version: string) {
  return {
    [`OpenBot_${version}_aarch64.dmg`]: `signed arm64 ${version}`,
    [`OpenBot_${version}_x64.dmg`]: `signed x64 ${version}`,
    [`OpenBot_${version}_x64-setup.exe`]: `signed windows ${version}`,
    "OpenBot-mac-arm64.dmg": `signed arm64 ${version}`,
    "OpenBot-mac-x64.dmg": `signed x64 ${version}`,
    "OpenBot-windows-x64-setup.exe": `signed windows ${version}`,
    "latest.json": JSON.stringify({ version }),
    "OpenBot-darwin-aarch64.app.tar.gz": "updater archive",
    "OpenBot-darwin-aarch64.app.tar.gz.sig": "updater signature",
    "container-images.json": "{}",
  };
}

/** A candidate as its release really carries it: signed installers and the image list, but no
 * update feed or updater archives, because a candidate is never offered as an update. */
function candidate(version: string) {
  const files: Record<string, string> = signed(version);
  delete files["latest.json"];
  delete files["OpenBot-darwin-aarch64.app.tar.gz"];
  delete files["OpenBot-darwin-aarch64.app.tar.gz.sig"];
  return files;
}

function run(fake: FakeDownloads, env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["bash", sync], {
    cwd: root,
    env: { ...process.env, ...fake.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

const puts = (fake: FakeDownloads) =>
  fake
    .calls()
    .filter((call) => call.startsWith("aws s3api put-object"))
    .map((call) => call.split(" --key ")[1]?.split(" ")[0]);

const LATEST = "public, max-age=300";
const IMMUTABLE = "public, max-age=31536000, immutable";

test("the first sync copies every signed installer and latest.json, and invalidates /latest/*", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  const result = run(fake);
  expect(result.code).toBe(0);
  const bucket = fake.bucket();
  expect(Object.keys(bucket).sort()).toEqual([
    "latest/OpenBot-mac-arm64.dmg",
    "latest/OpenBot-mac-x64.dmg",
    "latest/OpenBot-windows-x64-setup.exe",
    "latest/latest.json",
    "latest/regular.json",
    "releases/v0.3.0/OpenBot-darwin-aarch64.app.tar.gz",
    "releases/v0.3.0/OpenBot_0.3.0_aarch64.dmg",
    "releases/v0.3.0/OpenBot_0.3.0_x64-setup.exe",
    "releases/v0.3.0/OpenBot_0.3.0_x64.dmg",
    "releases/v0.3.0/container-images.json",
  ]);
  // What the app fetches from the release besides installers, never changing.
  expect(bucket["releases/v0.3.0/container-images.json"]).toEqual({
    content: "{}",
    cacheControl: IMMUTABLE,
    contentType: "application/json",
    sha256: true,
  });
  expect(bucket["latest/OpenBot-mac-arm64.dmg"]).toEqual({
    content: "signed arm64 0.3.0",
    cacheControl: LATEST,
    contentType: "application/x-apple-diskimage",
    sha256: true,
  });
  expect(bucket["latest/OpenBot-windows-x64-setup.exe"]).toMatchObject({
    content: "signed windows 0.3.0",
    cacheControl: LATEST,
    contentType: "application/vnd.microsoft.portable-executable",
  });
  expect(bucket["latest/latest.json"]).toMatchObject({
    content: '{"version":"0.3.0"}',
    cacheControl: LATEST,
    contentType: "application/json",
  });
  expect(bucket["releases/v0.3.0/OpenBot_0.3.0_x64.dmg"]).toMatchObject({
    content: "signed x64 0.3.0",
    cacheControl: IMMUTABLE,
  });
  // latest.json last, after the installers it describes; then one invalidation.
  expect(puts(fake).at(-1)).toBe("latest/latest.json");
  expect(fake.invalidations()).toEqual([`${DISTRIBUTION} /latest/*`]);
  const calls = fake.calls();
  expect(
    calls.findIndex((call) => call.startsWith("aws cloudfront")),
  ).toBeGreaterThan(
    calls.findLastIndex((call) => call.startsWith("aws s3api put-object")),
  );
});

test("the release's full image list is served beside it, where an older app reads it to get the update ready", () => {
  // The app on the version before reads this file as soon as the update feed names the release,
  // and pulls the images it lists while it keeps running (desktop/src-tauri/src/update_ready.rs).
  // It asks this address first, so a 403 here sends every install to GitHub.
  const fake = downloads();
  const list = JSON.stringify({
    openbot: "v0.3.0",
    intelligence: "0.16.0-rc.10",
    images: ["ghcr.io/copilotkit/openbot-server@sha256:abc"],
  });
  fake.release("v0.3.0", {
    ...signed("0.3.0"),
    "desktop-images.json": list,
  });
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  expect(fake.bucket()["releases/v0.3.0/desktop-images.json"]).toEqual({
    content: list,
    cacheControl: IMMUTABLE,
    contentType: "application/json",
    sha256: true,
  });
  // Uploaded with the release's other files, before the feed that names the release.
  const order = puts(fake);
  expect(order.indexOf("releases/v0.3.0/desktop-images.json")).toBeLessThan(
    order.indexOf("latest/latest.json"),
  );
});

test("a second sync with nothing new uploads nothing and does not invalidate", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  const before = fake.calls().length;
  const result = run(fake);
  expect(result.code).toBe(0);
  expect(result.out).toContain(
    "downloads.copilotkit.ai already serves v0.3.0. Nothing to upload.",
  );
  const again = fake.calls().slice(before);
  expect(again.some((call) => call.startsWith("aws s3api put-object"))).toBe(
    false,
  );
  // Only the feed is read again, to write the mirror's copy of it and compare that.
  expect(
    again.filter((call) => call.startsWith("gh release download")),
  ).toEqual([
    "gh release download v0.3.0 --clobber -R CopilotKit/OpenBot --pattern latest.json --dir " +
      (again
        .find((call) => call.startsWith("gh release download"))
        ?.split(" --dir ")[1] ?? ""),
  ]);
  expect(fake.invalidations()).toHaveLength(1);
});

// The app updates from latest/latest.json. Its downloads must come from this address too, so the
// mirror's copy names each one where this run put it; the signatures are over the files, not their
// URLs, so they stay exactly as the signing run wrote them.
test("the mirrored feed names this address for each download it mirrors, and nothing else changes", () => {
  const fake = downloads();
  const github =
    "https://github.com/CopilotKit/OpenBot/releases/download/v0.3.0";
  // As the signing runs write it: indented, a signature per platform.
  const feed = `${JSON.stringify(
    {
      version: "0.3.0",
      notes: "See the release.",
      pub_date: "2026-11-08T00:00:00Z",
      platforms: {
        "windows-x86_64": {
          signature: "c2lnbmVkIHdpbmRvd3M=",
          url: `${github}/OpenBot_0.3.0_x64-setup.exe`,
        },
        "darwin-aarch64": {
          signature: "c2lnbmVkIGFybTY0",
          url: `${github}/OpenBot-darwin-aarch64.app.tar.gz`,
        },
        // A file this run does not mirror, and one from another release: both left as they are.
        "linux-x86_64": {
          signature: "c2lnbmVkIGxpbnV4",
          url: `${github}/OpenBot_0.3.0_amd64.AppImage`,
        },
        "darwin-x86_64": {
          signature: "c2lnbmVkIGludGVs",
          url: "https://github.com/CopilotKit/OpenBot/releases/download/v0.2.0/OpenBot-darwin-x86_64.app.tar.gz",
        },
      },
    },
    null,
    2,
  )}\n`;
  fake.release("v0.3.0", { ...signed("0.3.0"), "latest.json": feed });
  fake.setLatest("v0.3.0");
  const result = run(fake, { DOWNLOADS_VERIFY_DELAY: "0" });
  expect(result.code).toBe(0);
  const mirror = "https://downloads.copilotkit.ai/releases/v0.3.0";
  // Byte for byte the release's feed, but for the two URLs.
  expect(fake.bucket()["latest/latest.json"]).toEqual({
    content: feed
      .replace(
        `"${github}/OpenBot_0.3.0_x64-setup.exe"`,
        `"${mirror}/OpenBot_0.3.0_x64-setup.exe"`,
      )
      .replace(
        `"${github}/OpenBot-darwin-aarch64.app.tar.gz"`,
        `"${mirror}/OpenBot-darwin-aarch64.app.tar.gz"`,
      ),
    cacheControl: LATEST,
    contentType: "application/json",
    sha256: true,
  });
  const written = JSON.parse(
    fake.bucket()["latest/latest.json"]?.content ?? "{}",
  );
  expect(written.platforms["darwin-aarch64"]).toEqual({
    signature: "c2lnbmVkIGFybTY0",
    url: `${mirror}/OpenBot-darwin-aarch64.app.tar.gz`,
  });
  expect(written.platforms["linux-x86_64"].url).toBe(
    `${github}/OpenBot_0.3.0_amd64.AppImage`,
  );
  // Each named download answered through the address before the feed went up, last.
  const calls = fake.calls();
  const put = (key: string) =>
    calls.findIndex(
      (call) =>
        call.startsWith("aws s3api put-object") &&
        call.includes(`--key ${key} `),
    );
  const feedPut = put("latest/latest.json");
  for (const file of [
    "OpenBot_0.3.0_x64-setup.exe",
    "OpenBot-darwin-aarch64.app.tar.gz",
  ]) {
    // The mirror is asked for each download (a HEAD), with whatever retry flags curl carries.
    const checked = calls.findIndex(
      (call) =>
        call.startsWith("curl ") &&
        call.includes("--head") &&
        call.endsWith(` ${mirror}/${file}`),
    );
    expect(checked).toBeGreaterThan(put(`releases/v0.3.0/${file}`));
    expect(checked).toBeLessThan(feedPut);
  }
  expect(puts(fake).at(-1)).toBe("latest/latest.json");

  // A download the address does not serve keeps the new feed back, and says which.
  const missing = downloads();
  missing.release("v0.3.0", { ...signed("0.3.0"), "latest.json": feed });
  missing.setLatest("v0.3.0");
  missing.refuse("releases/v0.3.0/OpenBot-darwin-aarch64.app.tar.gz");
  const refused = run(missing, { DOWNLOADS_VERIFY_DELAY: "0" });
  expect(refused.code).toBe(1);
  expect(refused.out).toContain(
    `::error::${mirror}/OpenBot-darwin-aarch64.app.tar.gz answers 403, so latest.json, which names it, was not uploaded.`,
  );
  expect(Object.keys(missing.bucket())).not.toContain("latest/latest.json");
});

// A release that carries the native app also carries the regular one, for an installed native app to
// go back to (scripts/release-update-feed.sh). Its feed is served beside latest.json, the same way.
test("regular.json is mirrored as latest.json is, with the regular builds it names", () => {
  const github =
    "https://github.com/CopilotKit/OpenBot/releases/download/v0.3.0";
  const mirror = "https://downloads.copilotkit.ai/releases/v0.3.0";
  const feed = (base: string, arm: string, windows: string) =>
    `${JSON.stringify(
      {
        version: "0.3.0",
        platforms: {
          "darwin-aarch64": { signature: "YXJt", url: `${base}/${arm}` },
          "darwin-x86_64": {
            signature: "aW50ZWw=",
            url: `${base}/OpenBot-darwin-x86_64.app.tar.gz`,
          },
          "windows-x86_64": {
            signature: "d2luZG93cw==",
            url: `${base}/${windows}`,
          },
        },
      },
      null,
      2,
    )}\n`;
  const latest = [
    "OpenBot-darwin-aarch64.app.tar.gz",
    "OpenBot_0.3.0_x64-setup.exe",
  ] as const;
  const regular = [
    "OpenBot-regular-darwin-aarch64.app.tar.gz",
    "OpenBot-regular_0.3.0_x64-setup.exe",
  ] as const;
  const assets = {
    ...signed("0.3.0"),
    "OpenBot-darwin-x86_64.app.tar.gz": "intel archive",
    [regular[0]]: "regular archive",
    [regular[1]]: "regular windows",
    "latest.json": feed(github, ...latest),
    "regular.json": feed(github, ...regular),
  };
  for (const [env, served] of [
    [{}, "latest"],
    [{ DOWNLOADS_TAG: "v0.3.0", DOWNLOADS_ROLLOUT: "true" }, "rollout/v0.3.0"],
  ] as const) {
    const fake = downloads();
    fake.release("v0.3.0", assets);
    fake.setLatest("v0.3.0");
    const result = run(fake, { ...env, DOWNLOADS_VERIFY_DELAY: "0" });
    expect(result.out).not.toContain("::error::");
    expect(result.code).toBe(0);
    const bucket = fake.bucket();
    expect(bucket[`${served}/regular.json`]).toEqual({
      content: feed(mirror, ...regular),
      cacheControl: LATEST,
      contentType: "application/json",
      sha256: true,
    });
    expect(bucket[`${served}/latest.json`]?.content).toBe(
      feed(mirror, ...latest),
    );
    expect(bucket[`releases/v0.3.0/${regular[0]}`]?.content).toBe(
      "regular archive",
    );
    expect(bucket[`releases/v0.3.0/${regular[1]}`]).toMatchObject({
      content: "regular windows",
      cacheControl: IMMUTABLE,
    });
    // The download links stay the release's own.
    expect(bucket[`${served}/OpenBot-windows-x64-setup.exe`]?.content).toBe(
      "signed windows 0.3.0",
    );
    expect(puts(fake).slice(-2)).toEqual([
      `${served}/regular.json`,
      `${served}/latest.json`,
    ]);
  }

  // A regular build the address does not serve keeps both feeds back.
  const missing = downloads();
  missing.release("v0.3.0", assets);
  missing.setLatest("v0.3.0");
  missing.refuse(`releases/v0.3.0/${regular[0]}`);
  const refused = run(missing, { DOWNLOADS_VERIFY_DELAY: "0" });
  expect(refused.code).toBe(1);
  expect(refused.out).toContain(
    `${mirror}/${regular[0]} answers 403, so regular.json, which names it, was not uploaded.`,
  );
  expect(Object.keys(missing.bucket())).not.toContain("latest/regular.json");
  expect(Object.keys(missing.bucket())).not.toContain("latest/latest.json");
});

// A release without a regular.json carries the regular app under the normal names, so its
// latest.json is the regular app's feed too. Left as it was, regular.json would go on naming the
// release before it, whose Windows installer is removed once it is older.
test("after a release with the native app, a regular one's own feed replaces regular.json", () => {
  const feed = (base: string, version: string, name: string) =>
    JSON.stringify({
      version,
      platforms: {
        "windows-x86_64": {
          signature: "d2luZG93cw==",
          url: `${base}/v${version}/${name}_${version}_x64-setup.exe`,
        },
      },
    });
  const github = "https://github.com/CopilotKit/OpenBot/releases/download";
  const mirror = "https://downloads.copilotkit.ai/releases";
  const fake = downloads();
  fake.release("v0.3.0", {
    ...signed("0.3.0"),
    "OpenBot-regular_0.3.0_x64-setup.exe": "regular windows",
    "latest.json": feed(github, "0.3.0", "OpenBot"),
    "regular.json": feed(github, "0.3.0", "OpenBot-regular"),
  });
  fake.setLatest("v0.3.0");
  const env = { DOWNLOADS_VERIFY_DELAY: "0" };
  expect(run(fake, env).code).toBe(0);
  expect(fake.bucket()["latest/regular.json"]?.content).toBe(
    feed(mirror, "0.3.0", "OpenBot-regular"),
  );

  fake.release("v0.4.0", {
    ...signed("0.4.0"),
    "latest.json": feed(github, "0.4.0", "OpenBot"),
  });
  const syncs: [Record<string, string>, string][] = [
    [{ DOWNLOADS_TAG: "v0.4.0", DOWNLOADS_ROLLOUT: "true" }, "rollout/v0.4.0"],
    [{}, "latest"],
  ];
  for (const [more, served] of syncs) {
    if (served === "latest") fake.setLatest("v0.4.0");
    expect(run(fake, { ...env, ...more }).code).toBe(0);
    const bucket = fake.bucket();
    expect(bucket[`${served}/regular.json`]).toEqual({
      content: feed(mirror, "0.4.0", "OpenBot"),
      cacheControl: LATEST,
      contentType: "application/json",
      sha256: true,
    });
    expect(bucket[`${served}/regular.json`]).toEqual(
      bucket[`${served}/latest.json`],
    );
    // What it names is there.
    expect(
      bucket["releases/v0.4.0/OpenBot_0.4.0_x64-setup.exe"]?.content,
    ).toBe("signed windows 0.4.0");
    expect(puts(fake).slice(-2)).toEqual([
      `${served}/regular.json`,
      `${served}/latest.json`,
    ]);
  }
  expect(run(fake, env).out).toContain("Nothing to upload.");
});

test("drift in S3 is repaired, and only what drifted is uploaded", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  // Someone put an ad-hoc build over the Intel link by hand, a release file went missing, the
  // feed lost its caching header, and the Windows link was re-uploaded from the console with the
  // same bytes but no SHA-256 for S3 to compare.
  fake.seed("latest/OpenBot-mac-x64.dmg", {
    content: "ad-hoc x64",
    cacheControl: LATEST,
    contentType: "application/x-apple-diskimage",
    sha256: true,
  });
  fake.remove("releases/v0.3.0/OpenBot_0.3.0_x64-setup.exe");
  fake.seed("latest/latest.json", {
    content: '{"version":"0.3.0"}',
    cacheControl: "",
    contentType: "application/json",
    sha256: true,
  });
  fake.seed("latest/OpenBot-windows-x64-setup.exe", {
    content: "signed windows 0.3.0",
    cacheControl: LATEST,
    contentType: "application/vnd.microsoft.portable-executable",
    sha256: false,
  });
  const before = fake.calls().length;
  const result = run(fake);
  expect(result.code).toBe(0);
  const repaired = fake
    .calls()
    .slice(before)
    .filter((call) => call.startsWith("aws s3api put-object"))
    .map((call) => call.split(" --key ")[1]?.split(" ")[0]);
  expect(repaired).toEqual([
    "releases/v0.3.0/OpenBot_0.3.0_x64-setup.exe",
    "latest/OpenBot-mac-x64.dmg",
    "latest/OpenBot-windows-x64-setup.exe",
    "latest/latest.json",
  ]);
  const bucket = fake.bucket();
  expect(bucket["latest/OpenBot-mac-x64.dmg"]?.content).toBe(
    "signed x64 0.3.0",
  );
  expect(bucket["latest/latest.json"]?.cacheControl).toBe(LATEST);
  expect(bucket["latest/OpenBot-windows-x64-setup.exe"]?.sha256).toBe(true);
  expect(bucket["releases/v0.3.0/OpenBot_0.3.0_x64-setup.exe"]?.content).toBe(
    "signed windows 0.3.0",
  );
  expect(fake.invalidations()).toHaveLength(2);
});

test("a newer stable release replaces latest/ and keeps the older one's releases/ folder", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  fake.release("v0.4.0", signed("0.4.0"));
  fake.setLatest("v0.4.0");
  expect(run(fake).code).toBe(0);
  const bucket = fake.bucket();
  expect(bucket["latest/OpenBot-mac-arm64.dmg"]?.content).toBe(
    "signed arm64 0.4.0",
  );
  expect(bucket["releases/v0.3.0/OpenBot_0.3.0_aarch64.dmg"]?.content).toBe(
    "signed arm64 0.3.0",
  );
  expect(bucket["releases/v0.4.0/OpenBot_0.4.0_aarch64.dmg"]?.content).toBe(
    "signed arm64 0.4.0",
  );
  expect(fake.invalidations()).toHaveLength(2);
});

// Windows signing has not attached its installer yet, so the release has no signed Windows link.
test("a release missing a signed installer changes nothing and fails", () => {
  const fake = downloads();
  const assets: Record<string, string> = signed("0.3.0");
  delete assets["OpenBot-windows-x64-setup.exe"];
  fake.release("v0.3.0", assets);
  fake.setLatest("v0.3.0");
  const result = run(fake);
  expect(result.code).toBe(1);
  expect(result.out).toContain(
    "v0.3.0 does not have the signed OpenBot-windows-x64-setup.exe yet, so nothing was mirrored.",
  );
  expect(fake.bucket()).toEqual({});
  expect(fake.invalidations()).toEqual([]);
  expect(
    fake
      .calls()
      .some(
        (call) =>
          call.startsWith("aws ") || call.startsWith("gh release download"),
      ),
  ).toBe(false);
});

/** A stable release published before signing attached anything, as v0.2.0 was. */
function unsigned(version: string) {
  return {
    [`OpenBot_${version}_aarch64.dmg`]: `ad-hoc arm64 ${version}`,
    [`OpenBot_${version}_x64-setup.exe`]: `unsigned windows ${version}`,
    "container-images.json": "{}",
  };
}

// The schedule must not fail on main every six hours while Latest predates signed releases.
test("a Latest release with no signed installers at all is not drift: nothing to sync, no AWS calls, success", () => {
  const fake = downloads();
  fake.release("v0.2.0", unsigned("0.2.0"));
  fake.setLatest("v0.2.0");
  const result = run(fake);
  expect(result.code).toBe(0);
  expect(result.out).toContain(
    "Latest release v0.2.0 has no signed installers yet; nothing to sync.",
  );
  expect(result.out).not.toContain("::error::");
  expect(fake.calls().some((call) => call.startsWith("aws "))).toBe(false);
  expect(
    fake.calls().some((call) => call.startsWith("gh release download")),
  ).toBe(false);
  expect(fake.bucket()).toEqual({});
  expect(fake.invalidations()).toEqual([]);
});

// Half-signed: one signing run attached its files and the other did not, or someone removed one.
test("a Latest release with some but not all signed files fails and changes nothing", () => {
  for (const present of [
    ["OpenBot-windows-x64-setup.exe"],
    ["latest.json"],
    ["latest.json", "OpenBot-mac-arm64.dmg", "OpenBot-mac-x64.dmg"],
  ]) {
    const fake = downloads();
    const all = signed("0.3.0") as Record<string, string>;
    const assets: Record<string, string> = unsigned("0.3.0");
    for (const name of present) assets[name] = all[name] as string;
    fake.release("v0.3.0", assets);
    fake.setLatest("v0.3.0");
    const result = run(fake);
    expect(result.code).toBe(1);
    expect(result.out).toContain("::error::v0.3.0 does not have the signed");
    expect(fake.calls().some((call) => call.startsWith("aws "))).toBe(false);
    expect(fake.bucket()).toEqual({});
  }
});

test("a release asked for by tag with no signed installers at all fails and changes nothing", () => {
  const fake = downloads();
  fake.release("v0.2.0", unsigned("0.2.0"));
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  const result = run(fake, { DOWNLOADS_TAG: "v0.2.0" });
  expect(result.code).toBe(1);
  expect(result.out).toContain(
    "::error::v0.2.0 does not have the signed latest.json OpenBot-mac-arm64.dmg OpenBot-mac-x64.dmg OpenBot-windows-x64-setup.exe yet",
  );
  expect(fake.calls().some((call) => call.startsWith("aws "))).toBe(false);
  expect(fake.bucket()).toEqual({});
});

test("a release with no latest.json, or whose versioned installer is not the signed one, changes nothing and fails", () => {
  const noFeed = downloads();
  const assets: Record<string, string> = signed("0.3.0");
  delete assets["latest.json"];
  noFeed.release("v0.3.0", assets);
  noFeed.setLatest("v0.3.0");
  const result = run(noFeed);
  expect(result.code).toBe(1);
  expect(result.out).toContain("does not have the signed latest.json yet");
  expect(noFeed.bucket()).toEqual({});

  const unsigned = downloads();
  unsigned.release("v0.3.0", {
    ...signed("0.3.0"),
    "OpenBot_0.3.0_x64-setup.exe": "unsigned windows 0.3.0",
  });
  unsigned.setLatest("v0.3.0");
  const mismatch = run(unsigned);
  expect(mismatch.code).toBe(1);
  expect(mismatch.out).toContain(
    "OpenBot_0.3.0_x64-setup.exe on v0.3.0 is not the signed build attached as OpenBot-windows-x64-setup.exe",
  );
  expect(unsigned.bucket()).toEqual({});
  expect(unsigned.invalidations()).toEqual([]);
});

test("a prerelease never touches latest/, and asked for by tag mirrors its releases/<tag>/; a draft is refused", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.release("v0.4.0-rc.1", candidate("0.4.0-rc.1"), { prerelease: true });
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  expect(
    Object.keys(fake.bucket()).filter((key) => key.includes("0.4.0")),
  ).toEqual([]);
  const latest = Object.fromEntries(
    Object.entries(fake.bucket()).filter(([key]) => key.startsWith("latest/")),
  );
  expect(latest["latest/OpenBot-mac-arm64.dmg"]?.content).toBe(
    "signed arm64 0.3.0",
  );

  // Asked for by name, a candidate's own files are mirrored, where its installs read them, and
  // cached for five minutes: its signing runs may still replace one. latest/ stays the stable's.
  const before = fake.calls().length;
  const result = run(fake, { DOWNLOADS_TAG: "v0.4.0-rc.1" });
  expect(result.code).toBe(0);
  expect(
    Object.keys(fake.bucket())
      .filter((key) => key.includes("0.4.0"))
      .sort(),
  ).toEqual([
    "releases/v0.4.0-rc.1/OpenBot_0.4.0-rc.1_aarch64.dmg",
    "releases/v0.4.0-rc.1/OpenBot_0.4.0-rc.1_x64-setup.exe",
    "releases/v0.4.0-rc.1/OpenBot_0.4.0-rc.1_x64.dmg",
    "releases/v0.4.0-rc.1/container-images.json",
  ]);
  expect(
    fake.bucket()["releases/v0.4.0-rc.1/OpenBot_0.4.0-rc.1_aarch64.dmg"],
  ).toMatchObject({ content: "signed arm64 0.4.0-rc.1", cacheControl: LATEST });
  expect(
    Object.fromEntries(
      Object.entries(fake.bucket()).filter(([key]) =>
        key.startsWith("latest/"),
      ),
    ),
  ).toEqual(latest);
  expect(
    fake
      .calls()
      .slice(before)
      .some(
        (call) =>
          call.includes("--key latest/") || call.startsWith("aws cloudfront"),
      ),
  ).toBe(false);

  // A draft is not published, and nothing installs it.
  fake.release("v0.5.0-rc.1", signed("0.5.0-rc.1"), {
    prerelease: true,
    draft: true,
  });
  const draft = run(fake, { DOWNLOADS_TAG: "v0.5.0-rc.1" });
  expect(draft.code).toBe(1);
  expect(draft.out).toContain(
    "::error::v0.5.0-rc.1 is a draft, not a published release. Nothing was mirrored.",
  );
  expect(Object.keys(fake.bucket()).some((key) => key.includes("0.5.0"))).toBe(
    false,
  );
});

test("a candidate tag is refused even when it is not marked a prerelease", () => {
  const fake = downloads();
  fake.release("v0.4.0-rc.1", signed("0.4.0-rc.1"));
  fake.setLatest("v0.4.0-rc.1");
  const result = run(fake);
  expect(result.code).toBe(1);
  expect(fake.bucket()).toEqual({});
});

test("a tag mirrors that stable release's releases/<tag>/ only, and leaves latest/ alone", () => {
  const fake = downloads();
  fake.release("v0.2.0", signed("0.2.0"));
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  const result = run(fake, { DOWNLOADS_TAG: "v0.2.0" });
  expect(result.code).toBe(0);
  expect(Object.keys(fake.bucket()).sort()).toEqual([
    "releases/v0.2.0/OpenBot-darwin-aarch64.app.tar.gz",
    "releases/v0.2.0/OpenBot_0.2.0_aarch64.dmg",
    "releases/v0.2.0/OpenBot_0.2.0_x64-setup.exe",
    "releases/v0.2.0/OpenBot_0.2.0_x64.dmg",
    "releases/v0.2.0/container-images.json",
  ]);
  expect(fake.invalidations()).toEqual([]);
});

// A staged rollout: the edge function sends a share of the latest/ requests to rollout/<tag>/, so
// that folder must hold the same signed files under the same names, and a feed that names this
// address, while latest/ keeps serving the Latest release.
test("a rollout puts a stable release's signed installers and feed under rollout/<tag>/, and leaves latest/ alone", () => {
  const fake = downloads();
  const github =
    "https://github.com/CopilotKit/OpenBot/releases/download/v0.4.0";
  const feed = `${JSON.stringify(
    {
      version: "0.4.0",
      platforms: {
        "darwin-aarch64": {
          signature: "c2lnbmVkIGFybTY0",
          url: `${github}/OpenBot-darwin-aarch64.app.tar.gz`,
        },
        "windows-x86_64": {
          signature: "c2lnbmVkIHdpbmRvd3M=",
          url: `${github}/OpenBot_0.4.0_x64-setup.exe`,
        },
      },
    },
    null,
    2,
  )}\n`;
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  expect(run(fake).code).toBe(0);
  const latest = Object.fromEntries(
    Object.entries(fake.bucket()).filter(([key]) => key.startsWith("latest/")),
  );
  // 0.4.0 is published and signed, but held back from Latest.
  fake.release("v0.4.0", { ...signed("0.4.0"), "latest.json": feed });
  const before = fake.calls().length;
  const result = run(fake, {
    DOWNLOADS_TAG: "v0.4.0",
    DOWNLOADS_ROLLOUT: "true",
    DOWNLOADS_VERIFY_DELAY: "0",
  });
  expect(result.code).toBe(0);
  const bucket = fake.bucket();
  expect(
    Object.keys(bucket)
      .filter((key) => key.includes("0.4.0"))
      .sort(),
  ).toEqual([
    "releases/v0.4.0/OpenBot-darwin-aarch64.app.tar.gz",
    "releases/v0.4.0/OpenBot_0.4.0_aarch64.dmg",
    "releases/v0.4.0/OpenBot_0.4.0_x64-setup.exe",
    "releases/v0.4.0/OpenBot_0.4.0_x64.dmg",
    "releases/v0.4.0/container-images.json",
    "rollout/v0.4.0/OpenBot-mac-arm64.dmg",
    "rollout/v0.4.0/OpenBot-mac-x64.dmg",
    "rollout/v0.4.0/OpenBot-windows-x64-setup.exe",
    "rollout/v0.4.0/latest.json",
    "rollout/v0.4.0/regular.json",
  ]);
  expect(bucket["rollout/v0.4.0/OpenBot-mac-arm64.dmg"]).toEqual({
    content: "signed arm64 0.4.0",
    cacheControl: LATEST,
    contentType: "application/x-apple-diskimage",
    sha256: true,
  });
  // The feed is the release's own, byte for byte, but for the URLs of what was mirrored.
  const mirror = "https://downloads.copilotkit.ai/releases/v0.4.0";
  expect(bucket["rollout/v0.4.0/latest.json"]).toEqual({
    content: feed
      .replace(
        `"${github}/OpenBot-darwin-aarch64.app.tar.gz"`,
        `"${mirror}/OpenBot-darwin-aarch64.app.tar.gz"`,
      )
      .replace(
        `"${github}/OpenBot_0.4.0_x64-setup.exe"`,
        `"${mirror}/OpenBot_0.4.0_x64-setup.exe"`,
      ),
    cacheControl: LATEST,
    contentType: "application/json",
    sha256: true,
  });
  // latest/ still serves the Latest release, untouched.
  expect(
    Object.fromEntries(
      Object.entries(bucket).filter(([key]) => key.startsWith("latest/")),
    ),
  ).toEqual(latest);
  const calls = fake.calls().slice(before);
  expect(calls.some((call) => call.includes("--key latest/"))).toBe(false);
  // The feed goes up last, after every download it names answered.
  expect(puts(fake).at(-1)).toBe("rollout/v0.4.0/latest.json");
  expect(
    calls.findIndex(
      (call) =>
        call.startsWith("curl ") &&
        call.includes("--head") &&
        call.endsWith(` ${mirror}/OpenBot-darwin-aarch64.app.tar.gz`),
    ),
  ).toBeGreaterThan(-1);
  expect(fake.invalidations()).toEqual([
    `${DISTRIBUTION} /latest/*`,
    `${DISTRIBUTION} /rollout/v0.4.0/*`,
  ]);

  // Again, with nothing new: no upload, no invalidation.
  const again = run(fake, {
    DOWNLOADS_TAG: "v0.4.0",
    DOWNLOADS_ROLLOUT: "true",
  });
  expect(again.code).toBe(0);
  expect(again.out).toContain("Nothing to upload.");
  expect(fake.invalidations()).toHaveLength(2);
});

test("a rollout needs a signed stable release named by tag, and changes nothing otherwise", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  fake.release("v0.4.0-rc.1", candidate("0.4.0-rc.1"), { prerelease: true });
  const half: Record<string, string> = signed("0.4.0");
  delete half["OpenBot-windows-x64-setup.exe"];
  fake.release("v0.4.0", half);

  const untagged = run(fake, { DOWNLOADS_ROLLOUT: "true" });
  expect(untagged.code).toBe(1);
  expect(untagged.out).toContain(
    "::error::A rollout names its release: set DOWNLOADS_TAG",
  );

  const rc = run(fake, {
    DOWNLOADS_TAG: "v0.4.0-rc.1",
    DOWNLOADS_ROLLOUT: "true",
  });
  expect(rc.code).toBe(1);
  expect(rc.out).toContain(
    "::error::v0.4.0-rc.1 is a candidate or a beta. A rollout serves a stable release.",
  );

  const unsigned = run(fake, {
    DOWNLOADS_TAG: "v0.4.0",
    DOWNLOADS_ROLLOUT: "true",
  });
  expect(unsigned.code).toBe(1);
  expect(unsigned.out).toContain(
    "::error::v0.4.0 does not have the signed OpenBot-windows-x64-setup.exe yet",
  );

  expect(fake.calls().some((call) => call.startsWith("aws "))).toBe(false);
  expect(fake.bucket()).toEqual({});
});

test("a scratch prefix keeps every key, and the invalidation, under it", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  expect(run(fake, { DOWNLOADS_PREFIX: "smoketest/" }).code).toBe(0);
  expect(
    Object.keys(fake.bucket()).every((key) => key.startsWith("smoketest/")),
  ).toBe(true);
  expect(fake.invalidations()).toEqual([`${DISTRIBUTION} /smoketest/latest/*`]);
  expect(run(fake, { DOWNLOADS_PREFIX: "latest" }).code).toBe(1);
});

test("an S3 error other than a missing object stops the sync before anything is uploaded", () => {
  const fake = downloads();
  fake.release("v0.3.0", signed("0.3.0"));
  fake.setLatest("v0.3.0");
  fake.deny();
  const result = run(fake);
  expect(result.code).toBe(1);
  expect(result.out).toContain(
    `Could not read s3://${BUCKET}/releases/v0.3.0/OpenBot_0.3.0_aarch64.dmg`,
  );
  expect(result.out).toContain("(403)");
  expect(puts(fake)).toEqual([]);
  expect(fake.invalidations()).toEqual([]);
});

// Making a stable release Latest edits the release with the workflow's token, and an edit made
// with that token starts no workflow. The sync is dispatched instead, which does.
test("making a stable release Latest dispatches the sync, and nothing else does", () => {
  const complete = (fake: FakeRepo) => {
    fake.attachFile("latest.json", JSON.stringify(feedFor("0.3.0")));
    fake.attach(
      "OpenBot-mac-arm64.dmg",
      "OpenBot-mac-x64.dmg",
      "OpenBot-windows-x64-setup.exe",
    );
  };
  const promote = (fake: FakeRepo, makeLatestFlag = "true") =>
    runScript(
      makeLatest,
      [],
      fake,
      {
        RELEASE_TAG: "v0.3.0",
        MAKE_LATEST: makeLatestFlag,
        FEED_RETRY_DELAY: "0",
      },
      // The feed check writes feed.json where it runs.
      fake.dir,
    );
  const dispatch =
    "gh workflow run downloads-sync.yml -R CopilotKit/OpenBot --ref main";

  const fake = fakeRepo("v0.2.0");
  cleanups.push(fake.cleanup);
  complete(fake);
  const result = promote(fake);
  expect(result.code).toBe(0);
  const calls = fake.calls();
  const edit = calls.indexOf(
    "gh release edit v0.3.0 -R CopilotKit/OpenBot --draft=false --latest",
  );
  // Published and made Latest, read back, then the sync.
  expect(calls[edit + 1]).toStartWith(
    "gh api repos/CopilotKit/OpenBot/releases/latest",
  );
  expect(calls.indexOf(dispatch)).toBe(edit + 2);
  // And the release freeze its cut put on main is lifted (scripts/release-freeze.test.ts).
  const unfreeze =
    "gh workflow run release-freeze.yml -R CopilotKit/OpenBot --ref main -f action=sync";
  expect(calls.indexOf(unfreeze)).toBe(calls.indexOf(dispatch) + 1);

  // Still waiting for a signed installer: not Latest, and nothing to mirror.
  const waiting = fakeRepo("v0.2.0");
  cleanups.push(waiting.cleanup);
  waiting.attach("latest.json", "OpenBot-mac-arm64.dmg", "OpenBot-mac-x64.dmg");
  expect(promote(waiting).code).toBe(0);
  expect(waiting.calls()).not.toContain(dispatch);
  expect(waiting.calls()).not.toContain(unfreeze);

  // A newer release is Latest already.
  const newer = fakeRepo("v0.4.0");
  cleanups.push(newer.cleanup);
  complete(newer);
  expect(promote(newer).code).toBe(0);
  expect(newer.calls()).not.toContain(dispatch);
  expect(newer.calls()).not.toContain(unfreeze);

  // Signed again by hand, without asking for Latest.
  const byHand = fakeRepo("v0.2.0");
  cleanups.push(byHand.cleanup);
  complete(byHand);
  expect(promote(byHand, "false").code).toBe(0);
  expect(byHand.calls()).not.toContain(dispatch);
  expect(byHand.calls()).not.toContain(unfreeze);
  // Four runs of the script, each spawning several processes.
}, 20_000);

// A staged rollout holds a signed stable release back from Latest, so releases/latest, the
// website's latest/ links and the app's feeds keep serving the release before it. The release is
// still published and signed, and its rollout/<tag>/ folder is filled for the edge to hand out.
test("a held release is signed but stays not Latest, and fills its rollout folder instead", () => {
  const promote = (fake: FakeRepo, hold: string) =>
    runScript(
      makeLatest,
      [],
      fake,
      {
        RELEASE_TAG: "v0.4.0",
        MAKE_LATEST: "true",
        HOLD_LATEST: hold,
        FEED_RETRY_DELAY: "0",
      },
      fake.dir,
    );
  const complete = (fake: FakeRepo) => {
    fake.attachFile("latest.json", JSON.stringify(feedFor("0.4.0")));
    fake.attach(
      "OpenBot-mac-arm64.dmg",
      "OpenBot-mac-x64.dmg",
      "OpenBot-windows-x64-setup.exe",
    );
  };
  const rollout =
    "gh workflow run downloads-sync.yml -R CopilotKit/OpenBot --ref main -f tag=v0.4.0 -f rollout=true";

  for (const hold of ["v0.4.0", "v0.3.9, v0.4.0", "v0.3.9 v0.4.0"]) {
    const held = fakeRepo("v0.3.0");
    cleanups.push(held.cleanup);
    complete(held);
    const result = promote(held, hold);
    expect(result.code).toBe(0);
    expect(held.latest()).toBe("v0.3.0");
    expect(held.calls().some((call) => call.includes("--latest"))).toBe(false);
    expect(held.calls()).toContain(rollout);
    expect(held.calls()).not.toContain(
      "gh workflow run downloads-sync.yml -R CopilotKit/OpenBot --ref main",
    );
  }

  // Holding another release, or nothing, leaves this one to become Latest as before.
  for (const hold of ["", "v0.4.1", "v0.4.0-rc.1"]) {
    const free = fakeRepo("v0.3.0");
    cleanups.push(free.cleanup);
    complete(free);
    expect(promote(free, hold).code).toBe(0);
    expect(free.latest()).toBe("v0.4.0");
    expect(free.calls()).not.toContain(rollout);
  }

  // 11 December 2026: v1.2.17 was added to RELEASE_HOLD_LATEST while its signing ran, and the
  // attach job, which sees the variable as the run was dispatched with it, made it Latest. The
  // branch release-hold-latest/<tag> is read when the release would become Latest, so a hold put
  // in place after dispatch, with the variable still without the tag, keeps it from Latest. It is
  // a hold for a by-hand check, not a rollout: nothing is synced while it stands
  // (scripts/release-draft.test.ts).
  const late = fakeRepo("v0.3.0");
  cleanups.push(late.cleanup);
  complete(late);
  late.branch("release-hold-latest/v0.4.0");
  expect(promote(late, "v0.3.9").code).toBe(0);
  expect(late.latest()).toBe("v0.3.0");
  expect(late.calls().some((call) => call.includes("--latest"))).toBe(false);
  expect(late.calls().some((call) => call.startsWith("gh workflow run"))).toBe(
    false,
  );

  // A hold branch for another release, even one whose name starts with this one's, holds nothing.
  const other = fakeRepo("v0.3.0");
  cleanups.push(other.cleanup);
  complete(other);
  other.branch("release-hold-latest/v0.4.01");
  other.branch("release-hold-latest/v0.3.9");
  expect(promote(other, "").code).toBe(0);
  expect(other.latest()).toBe("v0.4.0");

  // When the hold can't be read, the release is not made Latest unasked: the run fails, and
  // running it again decides.
  const unread = fakeRepo("v0.3.0");
  cleanups.push(unread.cleanup);
  complete(unread);
  unread.failRefs();
  expect(promote(unread, "").code).toBe(1);
  expect(unread.latest()).toBe("v0.3.0");
  expect(
    unread.calls().some((call) => call.startsWith("gh workflow run")),
  ).toBe(false);

  // Not complete yet: nothing is held, marked or synced.
  const waiting = fakeRepo("v0.3.0");
  cleanups.push(waiting.cleanup);
  waiting.attach("latest.json", "OpenBot-mac-arm64.dmg");
  expect(promote(waiting, "v0.4.0").code).toBe(0);
  expect(
    waiting.calls().some((call) => call.startsWith("gh workflow run")),
  ).toBe(false);
}, 30_000);

type Job = {
  if?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: {
    if?: string;
    uses?: string;
    with?: Record<string, string>;
    run?: string;
  }[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  jobs: Record<string, Job>;
};
const workflow = (path: string) =>
  Bun.YAML.parse(readFileSync(join(root, path), "utf8")) as Workflow;

test("the sync workflow runs on main only, one at a time, with the role and nothing more", () => {
  const sync = workflow(".github/workflows/downloads-sync.yml");
  expect(Object.keys(sync.on).sort()).toEqual([
    "schedule",
    "workflow_dispatch",
  ]);
  expect(sync.on.schedule).toEqual([{ cron: "17 */6 * * *" }]);
  expect(sync.concurrency).toEqual({
    group: "downloads-sync",
    "cancel-in-progress": false,
  });
  expect(sync.permissions).toEqual({});
  const job = sync.jobs.sync as Job;
  expect(job.if).toBe("github.repository == 'CopilotKit/OpenBot'");
  expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(job.env?.DOWNLOADS_BUCKET).toBe("copilotkit-openbot-downloads");
  expect(job.env?.DOWNLOADS_DISTRIBUTION_ID).toBe("EQ4EH8L79LPGX");
  const login = job.steps?.find((step) =>
    step.uses?.startsWith("aws-actions/configure-aws-credentials@"),
  );
  expect(login?.uses).toMatch(/@[0-9a-f]{40}$/);
  expect(login?.with?.["role-to-assume"]).toBe(
    "arn:aws:iam::604598162673:role/openbot-release-downloads",
  );
  const runs = job.steps?.map((step) => step.run).filter(Boolean);
  // The images first: a failed copy stops the job before latest/ names the release.
  expect(runs?.at(-3)).toBe("bun scripts/downloads-images.ts");
  expect(runs?.at(-2)).toBe("scripts/downloads-sync.sh");
  // Then the older releases' installers, on every run for the Latest release (scheduled, or
  // dispatched with no tag), and never on a run for one tag.
  const older = job.steps?.at(-1);
  expect(older?.run).toBe("scripts/release-older-installers.sh bucket");
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
  expect(older?.if).toBe("${{ !inputs.tag }}");

  // Both attach jobs may be the one that makes the release Latest, so both may start the sync.
  for (const path of [
    ".github/workflows/desktop-macos-signing.yml",
    ".github/workflows/desktop-signing.yml",
  ]) {
    expect(workflow(path).jobs.publish?.permissions).toEqual({
      contents: "write",
      actions: "write",
    });
    // Either may be the run that would make it Latest, so both read the hold.
    expect(workflow(path).jobs.publish?.env?.HOLD_LATEST).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
      "${{ vars.RELEASE_HOLD_LATEST }}",
    );
  }

  // A rollout is asked for by tag, by hand or by the signing run that holds the release.
  const inputs = (
    sync.on.workflow_dispatch as {
      inputs: Record<string, { type: string; default: unknown }>;
    }
  ).inputs;
  expect(inputs.rollout).toMatchObject({ type: "boolean", default: false });
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
  expect(job.env?.DOWNLOADS_ROLLOUT).toBe("${{ inputs.rollout }}");
});
