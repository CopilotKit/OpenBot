/**
 * A stable release stays a draft until the moment it becomes Latest.
 *
 * WHY. On 15 December 2026 v1.2.23 was published as a normal release at 21:56Z, before signing. Its
 * signed installers and latest.json went up at 22:35Z, and a staged-rollout hold kept it from Latest,
 * so installed apps were never offered it. But from 21:56Z it was public on the Releases page, and
 * from 22:35Z anyone could download its signed installers by version, before the signed build's proof
 * passed (about 23:20Z) and before it was made Latest (23:22Z). Now publish-release.yml creates it as
 * a draft, which nobody without push access can see or download from, and only
 * scripts/release-make-latest.sh publishes it: as it becomes Latest, in the same edit, or, for a
 * release a newer one already passed, once it is signed. A held release stays a draft.
 *
 * Two halves:
 * - the real attach scripts, in the order the signing runs call them, against the pretend GitHub of
 *   scripts/release-fakes.ts, which treats a draft as GitHub does;
 * - a guard over every workflow, script and doc: nothing else publishes a stable release, nothing
 *   marks one Latest without publishing it in the same edit, latest.json goes up after the files it
 *   names, and every job that reads a release by its tag can see a draft.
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

  test("a release held for a staged rollout stays a draft: its files go to the rollout, and GitHub serves them to nobody", () => {
    const fake = draftRelease("v0.2.0");
    fake.branch("release-hold-latest/v0.3.0");
    const dir = signed("0.3.0");
    expect(attach(fake, dir, "windows", "v0.3.0", "true").code).toBe(0);
    const result = attach(fake, dir, "mac", "v0.3.0", "true");
    expect(result.code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(fake.latest()).toBe("v0.2.0");
    expect(
      fake.calls().some((call) => call.startsWith("gh release edit")),
    ).toBe(false);
    expect(
      fake
        .calls()
        .some(
          (call) =>
            call.startsWith("gh workflow run downloads-sync.yml") &&
            call.includes("-f tag=v0.3.0 -f rollout=true"),
        ),
    ).toBe(true);
  });

  test("the variable RELEASE_HOLD_LATEST holds a release the same way", () => {
    const fake = draftRelease("v0.2.0");
    const dir = signed("0.3.0");
    const hold = { HOLD_LATEST: "v0.2.9, v0.3.0" };
    expect(attach(fake, dir, "windows", "v0.3.0", "true", hold).code).toBe(0);
    expect(attach(fake, dir, "mac", "v0.3.0", "true", hold).code).toBe(0);
    expect(fake.isDraft()).toBe(true);
    expect(fake.calls().some(publishing)).toBe(false);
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

// ---------------------------------------------------------------------------------------------
// The guard: every workflow, composite action, script and doc that could publish a release.

/** Every file under `dir` (relative to the repository root) with one of `extensions`. */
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

const MAKE_LATEST = "scripts/release-make-latest.sh";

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
    // And it does, in exactly its two ways.
    expect(
      offenders.map((found) => found.replace(/^.*\/gh\.sh" /, "")),
    ).toEqual([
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

describe("every job that reads a release by its tag can see a draft", () => {
  // GitHub shows a draft only to a token with push access
  // (docs.github.com/en/rest/releases/releases: "Only users with push access will receive listings
  // for draft releases"); for the workflow's token that is `contents: write`.
  const readers = [
    "desktop/scripts/publish-signed-mac.sh",
    "desktop/scripts/publish-signed-windows.sh",
    "scripts/release-make-latest.sh",
    "scripts/release-update-feed.sh",
    "scripts/downloads-sync.sh",
    "scripts/downloads-images.ts",
  ];

  test("each job that runs one has contents: write", () => {
    const seen = new Set<string>();
    const offenders: string[] = [];
    for (const path of files(".github/workflows", [".yml"])) {
      const workflow = parse(readFileSync(join(root, path), "utf8")) as {
        permissions?: Record<string, string>;
        jobs?: Record<
          string,
          { permissions?: Record<string, string>; steps?: { run?: string }[] }
        >;
      };
      for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
        const runs = (job.steps ?? [])
          .flatMap((step) => (step.run ?? "").split("\n"))
          .filter((line) => !line.trimStart().startsWith("#"))
          .join("\n");
        const reads = readers.filter((script) => runs.includes(script));
        if (reads.length === 0) continue;
        for (const script of reads) seen.add(script);
        const contents = (job.permissions ?? workflow.permissions)?.contents;
        if (contents !== "write")
          offenders.push(`${path} ${name}: contents ${contents}`);
      }
    }
    expect(offenders).toEqual([]);
    // The list above is the scripts the attach and sync jobs really run.
    expect([...seen].sort()).toEqual(
      [
        "desktop/scripts/publish-signed-mac.sh",
        "desktop/scripts/publish-signed-windows.sh",
        "scripts/downloads-images.ts",
        "scripts/downloads-sync.sh",
      ].sort(),
    );
  });

  test("Downloads sync, which has contents: write to see a draft, never changes a release", () => {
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
