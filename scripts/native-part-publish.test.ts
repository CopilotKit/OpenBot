/**
 * THE NATIVE PART PUBLISH NEVER SIGNS OFF MAIN, NEVER MOVES A CHANNEL BACK, AND NEVER REPLACES A
 * NUMBERED DESCRIPTOR.
 *
 * WHY. Native part publish signs with the parts key Desktop trusts.
 * - Its `sign` job ran the dispatched branch's code with that key: only `publish` checked main, and
 *   a signed descriptor is enough to attack Desktop once someone can serve it.
 * - Nothing compared a new descriptor with the one the channel serves. Desktop keeps a floor per
 *   installation only, so a new install takes a lower sequence, an older part and a lower security
 *   floor without complaint. One mistyped input rolled the channel back.
 * - A failed `head-object` (a throttle, an expired credential, a 403) counted as "not published",
 *   and the copy that followed replaced descriptors/<n>.json with different bytes.
 *
 * So, read from the workflow and run through desktop/scripts/publish-native-part.rb itself:
 * - every job that holds a key (`check` gates them all, `sign`, `publish`, `desktop-feed`,
 *   `publish-desktop`) runs on refs/heads/main only;
 * - the script refuses a sequence that is not higher, or a floor that is lower, than the channel's
 *   published descriptor, and must be told explicitly when nothing is published yet;
 * - descriptors/<n>.json is written with S3's conditional write (If-None-Match: *), and only its
 *   412 counts as "already published".
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  sign as signBytes,
} from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { movedClockEnv } from "./date-bomb-time-of-day";

setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const script = join(root, "desktop/scripts/publish-native-part.rb");

type Step = {
  name?: string;
  run?: string;
  env?: Record<string, string>;
  if?: string;
  with?: Record<string, unknown>;
  "continue-on-error"?: unknown;
};
type Job = {
  if?: string;
  needs?: string | string[];
  environment?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  defaults?: { run?: { shell?: string } };
  jobs?: Record<string, Job>;
};

const workflow = Bun.YAML.parse(
  readFileSync(join(root, ".github/workflows/native-part-publish.yml"), "utf8"),
) as Workflow;
const jobs = workflow.jobs ?? {};

// The guest the tests sign: an image that is not there, so a run that gets past the channel and
// input checks stops at the source, before anything is signed.
const guestArguments = (dir: string) => [
  "--part",
  "guest",
  "--image",
  join(dir, "absent.qcow2"),
  "--host-target",
  "aarch64-apple-darwin",
  "--qemu-img",
  join(dir, "absent-qemu-img"),
  "--firmware",
  "uefi-v1",
  "--boot-policy",
  "vnext-boot-v1",
  "--data-layout",
  "split-data-v1",
];
// Past the channel and input checks, the script goes on to the image, which the tests do not give it.
const PAST_THE_CHECK = /guest source must be a regular file/;

describe("the parts signing key never runs a branch's code", () => {
  test("every job that holds a key runs on refs/heads/main only", () => {
    for (const name of [
      "check",
      "first-listing",
      "sign",
      "publish",
      "desktop-feed",
      "publish-desktop",
    ])
      expect(String(jobs[name]?.if ?? "")).toContain(
        "github.ref == 'refs/heads/main'",
      );
    // The runtime build holds the Developer ID; it runs only after `check`, which is main-only.
    expect(jobs["runtime-mac"]?.needs).toBe("check");
    // The Windows runtime: each stage after `check`; the one that holds the Authenticode
    // certificate is main-only itself, in windows-signing, and the stages around it hold no secret.
    expect(jobs["runtime-windows-stage"]?.needs).toBe("check");
    expect(jobs["runtime-windows-sign"]?.needs).toEqual([
      "check",
      "runtime-windows-stage",
    ]);
    expect(jobs["runtime-windows"]?.needs).toEqual([
      "check",
      "runtime-windows-stage",
      "runtime-windows-sign",
    ]);
    const signing = jobs["runtime-windows-sign"];
    expect(signing?.environment).toBe("windows-signing");
    expect(String(signing?.if ?? "")).toContain(
      "github.ref == 'refs/heads/main'",
    );
    for (const name of ["runtime-windows-stage", "runtime-windows"]) {
      expect(jobs[name]?.environment, name).toBeUndefined();
      expect(JSON.stringify(jobs[name]), name).not.toContain("secrets.");
    }
  });
});

// The Desktop feed is always `latest`, so every feed run shares one concurrency group, whatever
// channel text it carries. Evaluated as GitHub does.
test("two Desktop feed runs share one concurrency group, whatever channel text they carry", () => {
  const group = String(
    (
      Bun.YAML.parse(
        readFileSync(
          join(root, ".github/workflows/native-part-publish.yml"),
          "utf8",
        ),
      ) as { concurrency?: { group?: string } }
    ).concurrency?.group ?? "",
  );
  const evaluate = (inputs: Record<string, string>) =>
    group.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) =>
      new Evaluator(
        new Parser(new Lexer(body.trim()).lex().tokens, ["inputs"], []).parse(),
        JSON.parse(JSON.stringify({ inputs }), data.reviver) as data.Dictionary,
        new Map(),
      )
        .evaluate()
        .coerceString(),
    );
  const feed = (channel: string) =>
    evaluate({ part: "desktop", host_target: "aarch64-apple-darwin", channel });
  expect(feed("a")).toBe(feed("b"));
  expect(feed("a")).toBe(
    "native-part-publish-desktop-aarch64-apple-darwin-latest",
  );
  const part = (channel: string) =>
    evaluate({ part: "runtime", host_target: "aarch64-apple-darwin", channel });
  expect(part("stable")).not.toBe(part("beta"));
});

// Republish signs, with the parts key, an object somebody else's key signed before. It takes only
// our own descriptor and object, under a retired key committed in the repository: an address and a
// key typed into the dispatch alone would have the pipeline sign a runtime it never built. Run
// through the sign job's own step, with curl standing in for the network.
describe("republish signs again only our own objects, under a committed retired key", () => {
  const step = jobs.sign?.steps?.find(
    (entry) => entry.name === "Download the object to republish",
  );
  const origin = "https://downloads.copilotkit.ai";
  const target = "aarch64-apple-darwin";
  const descriptorUrl = `${origin}/native/runtime/${target}/stable/descriptors/3.json`;
  const objectUrl = `${origin}/native/runtime/${target}/objects/${"a".repeat(64)}.tar.zst`;
  const retired = Buffer.alloc(32, 7).toString("base64");
  const temps: string[] = [];
  afterAll(() => {
    for (const at of temps) rmSync(at, { recursive: true, force: true });
  });

  const republish = (
    from: string,
    key: string,
    asset = objectUrl,
    channel = "stable",
  ) => {
    const at = mkdtempSync(join(tmpdir(), "republish-"));
    temps.push(at);
    mkdirSync(join(at, "desktop/scripts"), { recursive: true });
    mkdirSync(join(at, "desktop/src-tauri"), { recursive: true });
    for (const file of ["check-republish-source.rb", "native_parts_format.rb"])
      copyFileSync(
        join(root, "desktop/scripts", file),
        join(at, "desktop/scripts", file),
      );
    writeFileSync(
      join(at, "desktop/src-tauri/native-parts-republish-keys.json"),
      JSON.stringify({ keys: [retired], objects: ["a".repeat(64)] }),
    );
    const payload = Buffer.from(
      JSON.stringify({ asset: { uri: asset }, channel: "stable" }),
    ).toString("base64");
    writeFileSync(join(at, "descriptor.json"), JSON.stringify({ payload }));
    const bin = join(at, "bin");
    mkdirSync(bin);
    // curl: the last argument is the URL; it is logged, and --output gets the descriptor's bytes.
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/bash\nout=""\nwhile [ $# -gt 1 ]; do [ "$1" = --output ] && out="$2"; shift; done\necho "$1" >> "${join(at, "fetched")}"\ncp "${join(at, "descriptor.json")}" "$out"\n`,
      { mode: 0o755 },
    );
    const proc = Bun.spawnSync(
      ["bash", "-eo", "pipefail", "-c", step?.run ?? "exit 9"],
      {
        cwd: at,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          CI: "true",
          DOWNLOADS_ORIGIN: origin,
          PART: "runtime",
          HOST_TARGET: target,
          REPUBLISH_FROM: from,
          REPUBLISH_PUBLIC_KEY: key,
          CHANNEL: channel,
          RUNNER_TEMP: at,
        },
      },
    );
    const fetched = existsSync(join(at, "fetched"))
      ? readFileSync(join(at, "fetched"), "utf8").trim().split("\n")
      : [];
    return { ok: proc.exitCode === 0, err: proc.stderr.toString(), fetched };
  };

  test("our own descriptor under a committed key: the descriptor, then its object", () => {
    const result = republish(descriptorUrl, retired);
    expect(result.err).toBe("");
    expect(result.ok).toBe(true);
    expect(result.fetched).toEqual([descriptorUrl, objectUrl]);
  });

  // To another channel, the source channel's live descriptor is read too, for its floor
  // (publish-native-part.rb --source-channel-descriptor, which the sign step passes).
  test("to another channel, the source channel's live descriptor is read for its floor", () => {
    const result = republish(descriptorUrl, retired, objectUrl, "beta");
    expect(result.err).toBe("");
    expect(result.ok).toBe(true);
    expect(result.fetched).toEqual([
      descriptorUrl,
      objectUrl,
      `${origin}/native/runtime/${target}/stable/descriptor.json`,
    ]);
    expect(
      jobs.sign?.steps?.find((entry) => entry.name === "Sign")?.run,
    ).toContain(
      '--source-channel-descriptor "$RUNNER_TEMP/republish-source-channel.json"',
    );
  });

  test("another host, or another part's path, is refused before anything is fetched", () => {
    for (const from of [
      "https://x.s3.amazonaws.com/native/runtime/aarch64-apple-darwin/stable/descriptor.json",
      "https://downloads.copilotkit.ai.example.com/native/runtime/aarch64-apple-darwin/stable/descriptor.json",
      `${origin}/native/guest/${target}/stable/descriptor.json`,
      `${origin}/native/runtime/${target}/stable/../../../other.json`,
    ]) {
      const result = republish(from, retired);
      expect(result.ok, from).toBe(false);
      expect(result.fetched, from).toEqual([]);
      expect(result.err, from).toContain(
        "is not a runtime aarch64-apple-darwin descriptor",
      );
    }
  });

  test("a key nobody committed is refused before anything is fetched", () => {
    const result = republish(
      descriptorUrl,
      Buffer.alloc(32, 9).toString("base64"),
    );
    expect(result.ok).toBe(false);
    expect(result.fetched).toEqual([]);
    expect(result.err).toContain("not a retired key committed");
  });

  test("a descriptor whose object is on another host is refused before the object is fetched", () => {
    const result = republish(
      descriptorUrl,
      retired,
      `https://x.s3.amazonaws.com/native/runtime/${target}/objects/${"a".repeat(64)}.tar.zst`,
    );
    expect(result.ok).toBe(false);
    expect(result.fetched).toEqual([descriptorUrl]);
    expect(result.err).toContain(
      "is not a runtime aarch64-apple-darwin object",
    );
  });

  // Only an object committed by its SHA-256 is signed again, never any other the origin served.
  test("an object nobody committed is refused before it is fetched, under a committed key", () => {
    const result = republish(
      descriptorUrl,
      retired,
      `${origin}/native/runtime/${target}/objects/${"b".repeat(64)}.tar.zst`,
    );
    expect(result.ok).toBe(false);
    expect(result.fetched).toEqual([descriptorUrl]);
    expect(result.err).toContain(
      `object ${"b".repeat(64)} is not an object committed`,
    );
  });

  test("the repository commits no retired key or object yet, so republish refuses every key today", () => {
    const committed = JSON.parse(
      readFileSync(
        join(root, "desktop/src-tauri/native-parts-republish-keys.json"),
        "utf8",
      ),
    ) as { keys: unknown; objects: unknown };
    expect(committed.keys).toEqual([]);
    expect(committed.objects).toEqual([]);
  });
});

// first_on_channel is the only way to publish with nothing to keep to, so it must never reset a
// part's floor or the feed's version. A public 200 is always "published"; a 403 or 404 from the
// public address never says "absent". Only the committed first-publish record and the bucket,
// listed through the S3 API, decide it: in the sign path before signing, and again before any
// upload.
describe("first_on_channel never resets what Desktop keeps to", () => {
  const target = "aarch64-apple-darwin";
  const channelPrefix = `native/runtime/${target}/stable/`;
  const temps: string[] = [];
  afterAll(() => {
    for (const at of temps) rmSync(at, { recursive: true, force: true });
  });
  // A tree with the check script and a first-publish record, and stubs on PATH: curl prints
  // `status` (and logs that it ran); aws prints `listed` (JSON, as --output json prints the keys)
  // for list-objects-v2, and fails anything else with STUB-REACHED, which marks that the
  // first-publish checks let an upload start.
  const tree = (
    recorded: object[],
    status: string,
    listed: string[] | null,
  ) => {
    const at = mkdtempSync(join(tmpdir(), "first-publish-"));
    temps.push(at);
    mkdirSync(join(at, "desktop/scripts"), { recursive: true });
    mkdirSync(join(at, "desktop/src-tauri"), { recursive: true });
    mkdirSync(join(at, "layout"));
    for (const file of ["check-first-publish.rb", "native_parts_format.rb"])
      copyFileSync(
        join(root, "desktop/scripts", file),
        join(at, "desktop/scripts", file),
      );
    writeFileSync(
      join(at, "desktop/src-tauri/native-parts-first-published.json"),
      JSON.stringify({ published: recorded }),
    );
    writeFileSync(
      join(at, "layout/receipt.json"),
      JSON.stringify({
        asset: {
          path: `native/runtime/${target}/objects/${"a".repeat(64)}.tar.zst`,
          sha256: "a".repeat(64),
          format: "tar.zst",
        },
        descriptor: {
          immutable_path: `${channelPrefix}descriptors/3.json`,
          path: `${channelPrefix}descriptor.json`,
        },
        archive: {
          path: `native/desktop/${target}/1.2.3/OpenBot.app.tar.gz`,
          sha256: "b".repeat(64),
        },
        feed: { path: `native/desktop/${target}/latest/latest.json` },
      }),
    );
    writeFileSync(join(at, "listing.json"), JSON.stringify(listed));
    const bin = join(at, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/bash\necho ran >> "${join(at, "curl-ran")}"\nprintf '%s' '${status}'\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, "aws"),
      `#!/bin/bash\nif [ "$2" = list-objects-v2 ]; then echo "$*" >> "${join(at, "listed")}"; cat "${join(at, "listing.json")}"; exit 0; fi\necho STUB-REACHED >&2\nexit 7\n`,
      { mode: 0o755 },
    );
    return at;
  };
  const run = (
    job: string,
    name: string,
    at: string,
    cwd: string,
    first = "true",
  ) => {
    const step = jobs[job]?.steps?.find((entry) => entry.name === name);
    const proc = Bun.spawnSync(
      ["bash", "-eo", "pipefail", "-c", step?.run ?? "exit 9"],
      {
        cwd,
        env: {
          ...process.env,
          PATH: `${join(at, "bin")}:${process.env.PATH}`,
          DOWNLOADS_ORIGIN: "https://downloads.copilotkit.ai",
          DOWNLOADS_BUCKET: "bucket",
          PART: "runtime",
          HOST_TARGET: target,
          CHANNEL: "stable",
          SEQUENCE: "3",
          DESKTOP_VERSION: "1.2.3",
          FIRST_ON_CHANNEL: first,
          RUNNER_TEMP: at,
          GITHUB_WORKSPACE: at,
        },
      },
    );
    return {
      ok: proc.exitCode === 0,
      out: proc.stdout.toString() + proc.stderr.toString(),
      curled: existsSync(join(at, "curl-ran")),
      listed: existsSync(join(at, "listed"))
        ? readFileSync(join(at, "listed"), "utf8")
        : "",
    };
  };
  const sign = (at: string) =>
    run("sign", "Read the channel's published descriptor", at, at);
  const listing = (at: string) =>
    run("first-listing", "List the channel in the bucket", at, at);
  const publish = (at: string) =>
    run(
      "publish",
      "Publish the object, then the descriptors",
      at,
      join(at, "layout"),
    );
  const feed = (at: string) =>
    run("desktop-feed", "Read the published feed", at, at);
  const publishFeed = (at: string) =>
    run(
      "publish-desktop",
      "Publish the archive, then the feed",
      at,
      join(at, "layout"),
    );
  const runtimeEntry = {
    part: "runtime",
    host_target: target,
    channel: "stable",
  };
  const feedEntry = { part: "desktop", host_target: target, channel: "latest" };

  test("1. a channel in the committed first-publish record is refused, before anything is read or signed", () => {
    for (const result of [
      sign(tree([runtimeEntry], "404", null)),
      publish(tree([runtimeEntry], "404", null)),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.out).toContain("is in the committed first-publish record");
      expect(result.out).not.toContain("STUB-REACHED");
    }
    expect(sign(tree([runtimeEntry], "404", null)).curled).toBe(false);
    // Another channel in the record does not stop this one.
    expect(
      sign(tree([{ ...runtimeEntry, channel: "beta" }], "404", null)).ok,
    ).toBe(true);
  });

  test("2. a public 200 is published; a 403 or 404 alone is never first: the bucket decides, in its own job", () => {
    const published = sign(tree([], "200", null));
    expect(published.ok).toBe(false);
    expect(published.out).toContain("already published");
    for (const status of ["403", "404"]) {
      // The public address says nothing is there, but the bucket holds the channel's descriptors.
      for (const held of [
        [`${channelPrefix}descriptors/1.json`],
        [`${channelPrefix}descriptor.json`],
      ]) {
        const result = listing(tree([], status, held));
        expect(result.ok).toBe(false);
        expect(result.out).toContain(
          `already has objects in the bucket (${held[0]})`,
        );
      }
      // The bucket holds nothing, or only this sequence's own numbered descriptor: the first.
      const empty = listing(tree([], status, null));
      expect(empty.ok).toBe(true);
      expect(empty.listed).toContain(`--prefix ${channelPrefix}`);
      expect(
        listing(tree([], status, [`${channelPrefix}descriptors/3.json`])).ok,
      ).toBe(true);
      // The sign job, run only once that listing succeeded, never lists the bucket itself.
      const signed = sign(
        tree([], status, [`${channelPrefix}descriptors/1.json`]),
      );
      expect(signed.out).toContain("First runtime on stable");
      expect(signed.listed).toBe("");
    }
    // Any other answer refuses.
    expect(sign(tree([], "500", null)).ok).toBe(false);
    // A channel in the committed record is refused by the listing too.
    expect(listing(tree([runtimeEntry], "404", null)).out).toContain(
      "is in the committed first-publish record",
    );
  });

  // `sign` holds the parts key and no id-token; the list-only bucket session runs in a job that
  // holds no key.
  test("2. the bucket session can only list, in a job that holds no key; sign has no route to AWS", () => {
    const lister = jobs["first-listing"];
    const steps = lister?.steps ?? [];
    expect(String(lister?.if ?? "")).toContain("inputs.first_on_channel");
    expect(lister?.needs).toBe("check");
    expect(JSON.stringify(lister)).not.toContain("secrets.");
    const session = steps.find(
      (step) => step.name === "List-only bucket session, for a first publish",
    );
    expect(session?.with?.["output-env-credentials"]).toBe(false);
    expect(
      JSON.parse(String(session?.with?.["inline-session-policy"])),
    ).toEqual({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: "s3:ListBucket",
          Resource: "arn:aws:s3:::copilotkit-openbot-downloads",
          Condition: { StringLike: { "s3:prefix": ["native/*"] } },
        },
      ],
    });
    const signer = jobs.sign;
    expect(signer?.permissions?.["id-token"]).toBeUndefined();
    expect(JSON.stringify(signer)).not.toContain("configure-aws-credentials");
    expect(JSON.stringify(signer)).not.toContain("list-objects-v2");
    expect(signer?.needs).toContain("first-listing");
    expect(String(signer?.if ?? "")).toContain(
      "(needs.first-listing.result == 'success' || (needs.first-listing.result == 'skipped' && !inputs.first_on_channel))",
    );
  });

  test("3. the publish job proves it again from the bucket, before any upload", () => {
    const other = publish(
      tree([], "404", [`${channelPrefix}descriptors/1.json`]),
    );
    expect(other.ok).toBe(false);
    expect(other.out).toContain(
      `already has objects in the bucket (${channelPrefix}descriptors/1.json)`,
    );
    expect(other.out).not.toContain("STUB-REACHED");
    // An empty channel, or one holding only this run's own numbered descriptor (a re-run): the
    // checks pass and the upload starts.
    expect(publish(tree([], "404", null)).out).toContain("STUB-REACHED");
    expect(
      publish(tree([], "403", [`${channelPrefix}descriptors/3.json`])).out,
    ).toContain("STUB-REACHED");
  });

  test("4. the Desktop feed: a public 200 is published, and its publish proves first from the bucket", () => {
    const recorded = feed(tree([feedEntry], "404", null));
    expect(recorded.ok).toBe(false);
    expect(recorded.out).toContain("is in the committed first-publish record");
    expect(recorded.curled).toBe(false);
    expect(feed(tree([], "200", null)).ok).toBe(false);
    // The feed's publish: another version's archive, or a feed, in the bucket: refused before any upload.
    for (const held of [
      `native/desktop/${target}/1.2.2/OpenBot.app.tar.gz`,
      `native/desktop/${target}/latest/latest.json`,
    ]) {
      const result = publishFeed(tree([], "403", [held]));
      expect(result.ok).toBe(false);
      expect(result.out).toContain(
        `already has objects in the bucket (${held})`,
      );
      expect(result.out).not.toContain("STUB-REACHED");
    }
    const listedFeed = publishFeed(tree([feedEntry], "404", null));
    expect(listedFeed.out).toContain(
      "is in the committed first-publish record",
    );
    expect(listedFeed.out).not.toContain("STUB-REACHED");
    // Nothing for this target but this version's own archive (a re-run): the upload starts.
    expect(publishFeed(tree([], "404", null)).out).toContain("STUB-REACHED");
    expect(
      publishFeed(
        tree([], "404", [`native/desktop/${target}/1.2.3/OpenBot.app.tar.gz`]),
      ).out,
    ).toContain("STUB-REACHED");
  });

  test("the committed record lists nothing yet: nothing is published", () => {
    const committed = JSON.parse(
      readFileSync(
        join(root, "desktop/src-tauri/native-parts-first-published.json"),
        "utf8",
      ),
    ) as { published: unknown };
    expect(committed.published).toEqual([]);
  });
});

// A Windows runtime's manifest, and so the descriptor's pin, names its Authenticode-signed bytes:
// signed between two builds of the same input (build-native-runtime.rb; its own refusals are in
// build-native-runtime.test.rb), never after the manifest is written.
/**
 * The runtime's input (run, artifact and stage spec hash) is the one committed in desktop/native-runtime-inputs.json, its run must be that file's workflow, green, on
 * main, and its commit must be on main. Run through the step itself, on both runtime jobs.
 */
describe("a runtime's input is the one committed, built green by its workflow on main", () => {
  const step = jobs["runtime-mac"]?.steps?.find(
    (entry) => entry.name === "Prepare approved native runtime input",
  );
  const repo = "CopilotKit/OpenBot";
  const sha = "c".repeat(40);
  const temps: string[] = [];
  afterAll(() => {
    for (const at of temps) rmSync(at, { recursive: true, force: true });
  });
  // The step's own unpacking needs BSD tar, as on the macOS runners it runs on.
  const bsdtar = Bun.spawnSync(["/usr/bin/tar", "--version"])
    .stdout.toString()
    .includes("bsdtar");

  const prepare = (shape: {
    committed?: Record<string, unknown> | null;
    path?: string;
    branch?: string;
    conclusion?: string;
    event?: string;
    onMain?: { status: string; behind_by: number };
    vars?: Record<string, string>;
  }) => {
    const at = mkdtempSync(join(tmpdir(), "native-input-"));
    temps.push(at);
    const checkout = join(at, "checkout");
    const temp = join(at, "runner-temp");
    for (const folder of [
      join(checkout, "scripts"),
      join(checkout, "desktop"),
      temp,
      join(at, "input/res"),
    ])
      mkdirSync(folder, { recursive: true });
    const manifest = "d".repeat(64);
    writeFileSync(
      join(at, "input/stage-spec.json"),
      JSON.stringify({
        source_sha: sha,
        target: "aarch64-apple-darwin",
        bundled_resources: "res",
        bundled_manifest_sha256: manifest,
      }),
    );
    writeFileSync(join(at, "input/res/file"), "resource");
    const specPin = new Bun.CryptoHasher("sha256")
      .update(readFileSync(join(at, "input/stage-spec.json")))
      .digest("hex");
    expect(
      Bun.spawnSync([
        "tar",
        "-cf",
        join(at, "native-guest-inputs.tar"),
        "-C",
        join(at, "input"),
        ".",
      ]).exitCode,
    ).toBe(0);
    const zip = join(at, "artifact.zip");
    expect(
      Bun.spawnSync([
        "zip",
        "-q",
        "-j",
        "-X",
        zip,
        join(at, "native-guest-inputs.tar"),
      ]).exitCode,
    ).toBe(0);
    const digest = new Bun.CryptoHasher("sha256")
      .update(readFileSync(zip))
      .digest("hex");
    const {
      committed = {
        run_id: 55,
        artifact_id: 77,
        stage_spec_sha256: specPin,
        workflow: ".github/workflows/native-input.yml",
        branch: "main",
      },
      path = ".github/workflows/native-input.yml",
      branch = "main",
      conclusion = "success",
      event = "workflow_dispatch",
      onMain = { status: "ahead", behind_by: 0 },
      vars = {},
    } = shape;
    writeFileSync(
      join(checkout, "desktop/native-runtime-inputs.json"),
      JSON.stringify({
        inputs: {
          "aarch64-apple-darwin": committed,
          "x86_64-pc-windows-msvc": null,
        },
      }),
    );
    writeFileSync(
      join(at, "artifact.json"),
      JSON.stringify({
        id: 77,
        expired: false,
        digest: `sha256:${digest}`,
        workflow_run: {
          id: 55,
          repository_id: 9,
          head_repository_id: 9,
          head_sha: sha,
        },
      }),
    );
    writeFileSync(
      join(at, "run.json"),
      JSON.stringify({
        id: 55,
        path,
        head_branch: branch,
        head_sha: sha,
        event,
        status: "completed",
        conclusion,
        head_repository: { full_name: repo },
      }),
    );
    writeFileSync(join(at, "compare.json"), JSON.stringify(onMain));
    // GitHub's API, and nothing else, answers from the files above; each call is logged.
    writeFileSync(
      join(checkout, "scripts/gh.sh"),
      [
        "set -euo pipefail",
        `echo "$2" >> "${join(at, "asked")}"`,
        `case "$1 $2" in`,
        `  "api repos/${repo}/actions/artifacts/77/zip") cat "${zip}" ;;`,
        `  "api repos/${repo}/actions/artifacts/77") cat "${join(at, "artifact.json")}" ;;`,
        `  "api repos/${repo}/actions/runs/55") cat "${join(at, "run.json")}" ;;`,
        `  "api repos/${repo}/compare/${sha}...refs/heads/main") cat "${join(at, "compare.json")}" ;;`,
        `  *) echo "no answer for $*" >&2; exit 1 ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    writeFileSync(join(at, "step.rb"), step?.run ?? "");
    const output = join(at, "github-output");
    writeFileSync(output, "");
    const proc = Bun.spawnSync(["ruby", join(at, "step.rb")], {
      cwd: checkout,
      env: {
        ...process.env,
        ...vars,
        GITHUB_REPOSITORY: repo,
        GITHUB_REPOSITORY_ID: "9",
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: temp,
        TARGET: "aarch64-apple-darwin",
      },
    });
    const asked = existsSync(join(at, "asked"))
      ? readFileSync(join(at, "asked"), "utf8").trim().split("\n")
      : [];
    return {
      ok: proc.exitCode === 0,
      stderr: proc.stderr.toString(),
      output: readFileSync(output, "utf8"),
      downloaded: asked.some((call) => call.endsWith("/zip")),
      manifest,
    };
  };

  test("both runtime jobs read the input this way, and from no repository variable", () => {
    for (const job of [
      "runtime-mac",
      "runtime-windows-stage",
      "runtime-windows",
    ]) {
      const named = jobs[job]?.steps?.find(
        (entry) => entry.name === "Prepare approved native runtime input",
      );
      expect(named?.run, job).toBe(step?.run);
      expect(JSON.stringify(named?.env ?? {}), job).not.toContain("vars.");
    }
    // The live native test takes the same input, by the same checks, and no workflow reads the
    // repository variables that once named it.
    const live = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows/native-live.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          steps?: {
            name?: string;
            run?: string;
            env?: Record<string, string>;
          }[];
        }
      >;
    };
    const liveSteps = Object.values(live.jobs).flatMap(
      (job) => job.steps ?? [],
    );
    const liveInput = liveSteps.find(
      (entry) => entry.name === "Prepare approved native runtime input",
    );
    expect(liveInput?.run).toBe(step?.run);
    expect(liveInput?.env?.TARGET).toBe("aarch64-apple-darwin");
    expect(JSON.stringify(liveInput?.env ?? {})).not.toContain("vars.");
    // ci-reads: .github/workflows/**
    for (const file of readdirSync(join(root, ".github/workflows")))
      expect(
        readFileSync(join(root, ".github/workflows", file), "utf8"),
        file,
      ).not.toMatch(
        /vars\.OPENBOT_NATIVE_(MAC|WINDOWS)_(INPUT_RUN_ID|INPUT_ARTIFACT_ID|STAGE_SPEC_SHA256)/,
      );
  });

  test("with nothing committed for the target, a variable naming an input is not enough", () => {
    const result = prepare({
      committed: null,
      vars: {
        INPUT_RUN_ID: "55",
        INPUT_ARTIFACT_ID: "77",
        SPEC_PIN: "e".repeat(64),
      },
    });
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain(
      "No approved native input is committed for aarch64-apple-darwin",
    );
    expect(result.downloaded).toBe(false);
  });

  test("a run of another workflow, off main, red, or at a commit not on main is refused before its artifact is fetched", () => {
    for (const [shape, words] of [
      [
        { path: ".github/workflows/ci.yml" },
        "not .github/workflows/native-input.yml",
      ],
      [{ branch: "v0.3.0" }, 'ran on "v0.3.0", not main'],
      [{ conclusion: "failure" }, "ended completed/failure"],
      [
        { event: "pull_request" },
        'was started by "pull_request", not workflow_dispatch',
      ],
      [{ onMain: { status: "diverged", behind_by: 3 } }, "is not on main"],
    ] as const) {
      const result = prepare(shape);
      expect(result.ok, words).toBe(false);
      expect(result.stderr, words).toContain(words);
      expect(result.downloaded, words).toBe(false);
    }
  });

  test("the committed input's green run on main goes on", () => {
    if (!bsdtar) {
      console.log(
        "SKIP the step unpacks with BSD tar, as on its macOS runners",
      );
      return;
    }
    const result = prepare({});
    expect(result.stderr).toBe("");
    expect(result.ok).toBe(true);
    expect(result.output).toContain(`pin=${result.manifest}`);
  });
});

/** Native input build's artifacts and log are public: read from the workflow. */
describe("the native input build shows and uploads only what it checked", () => {
  const build = (
    Bun.YAML.parse(
      readFileSync(
        join(root, ".github/workflows/native-input-build.yml"),
        "utf8",
      ),
    ) as { jobs: Record<string, { steps: (Step & { uses?: string })[] }> }
  ).jobs;
  const stepsOf = (job: string) => build[job]?.steps ?? [];

  test("both inputs' files are checked right before the upload, which a failed check stops", () => {
    for (const job of ["mac", "windows"]) {
      const steps = stepsOf(job);
      const uploads = steps.filter((step) =>
        step.uses?.startsWith("actions/upload-artifact@"),
      );
      expect(uploads.length, job).toBe(1);
      const upload = steps.at(-1);
      const check = steps.at(-2);
      expect(uploads[0], job).toBe(upload as Step);
      expect(check?.run, job).toContain(
        "ruby desktop/scripts/check-native-input-files.rb",
      );
      // The very file that is uploaded.
      expect(check?.run, job).toContain(
        "$RUNNER_TEMP/input/native-guest-inputs.tar",
      );
      expect(upload?.with?.path, job).toBe(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
        "${{ runner.temp }}/input/native-guest-inputs.tar",
      );
      for (const step of [check, upload]) {
        expect(step?.if, job).toBeUndefined();
        expect(step?.["continue-on-error"], job).toBeUndefined();
      }
    }
  });

  test("every artifact is kept for 14 days", () => {
    const kept = Object.values(build)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
      .map((step) => step.with?.["retention-days"]);
    expect(kept).toEqual([14, 14, 14]);
  });

  test("the parts come through take-native-part.rb, and the builds' output through run-with-public-log.rb", () => {
    const mac = stepsOf("mac");
    expect(
      mac.filter((step) => step.uses?.startsWith("actions/download-artifact@")),
    ).toEqual([]);
    for (const part of ["intelligence", "backend"])
      expect(
        mac.some((step) =>
          step.run?.includes(
            `ruby desktop/scripts/take-native-part.rb ${part} `,
          ),
        ),
        part,
      ).toBe(true);
    for (const job of ["mac", "windows"])
      expect(
        stepsOf(job).find((step) => step.name === "Build the input")?.run,
        job,
      ).toStartWith("ruby desktop/scripts/run-with-public-log.rb ruby ");
  });

  // The step's shell is Git's bash, which puts Git's GNU tar first on PATH. That tar takes D: in a
  // path for a remote host, and can't read EDB's zip.
  test("the pgvector build unpacks with the tar Windows ships, by its full path", () => {
    const script = readFileSync(
      join(root, "desktop/scripts/build-native-windows-pgvector.rb"),
      "utf8",
    );
    const programs = [...script.matchAll(/run\(([^,]+), "-x"/g)].map(
      (call) => call[1],
    );
    expect(programs).toEqual(["TAR", "TAR"]);
    expect(script).toMatch(/^TAR = .*"System32\/tar\.exe"\)$/m);
  });
});

describe("a Windows runtime is signed before its manifest is written", () => {
  const runOf = (job: string, name: string) =>
    jobs[job]?.steps?.find((step) => step.name === name)?.run ?? "";

  test("stage 1 builds unsigned and exports the PE files; stage 3 builds again with them signed", () => {
    const stage = runOf(
      "runtime-windows-stage",
      "Build the runtime unsigned, and export its unsigned PE files",
    );
    expect(stage).toContain("--sign none --export-pe");
    const final = runOf("runtime-windows", "Build the runtime");
    expect(final).toContain("--sign authenticode --presigned");
    expect(final).toContain("--target x86_64-pc-windows-msvc");
    // Stage 3 checks every PE file it builds, the vendor-signed ones too, against stage 1's record.
    expect(final).toContain('--expect-pe "$RUNNER_TEMP/pe-sha256.json"');
    expect(
      jobs["runtime-windows"]?.steps?.find(
        (step) => step.name === "Build the runtime",
      )?.env?.PE_SHA256,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    ).toBe("${{ needs.runtime-windows-stage.outputs.pe_sha256 }}");
    expect(jobs["runtime-windows"]?.needs).toContain("runtime-windows-stage");
  });

  test("the signing job signs each file with the Windows Desktop's certificate and checks it is Valid", () => {
    const sign = runOf("runtime-windows-sign", "Sign and verify each PE file");
    expect(sign).toContain("desktop/scripts/sign-windows.ps1");
    // Valid, timestamped, and the Windows Desktop's own publisher.
    expect(sign).toContain(
      "& desktop/scripts/verify-runtime-pe.ps1 -Root $root -Publisher 'Tawkit, Inc.'",
    );
  });

  // Run with PowerShell, the signing job's shell, wherever it is installed (the signing job's own
  // Windows calls are stood in for: Get-AuthenticodeSignature answers from a table, and SignTool
  // from a script that fails for the files named in it).
  const pwsh = Bun.which("pwsh");
  // A cold PowerShell start can take half a minute.
  const POWERSHELL_TIMEOUT = 180_000;
  const temps: string[] = [];
  afterAll(() => {
    for (const at of temps) rmSync(at, { recursive: true, force: true });
  });
  const powershell = (script: string, env: Record<string, string>) => {
    const proc = Bun.spawnSync(
      [pwsh ?? "pwsh", "-NoProfile", "-NonInteractive", "-Command", script],
      {
        cwd: root,
        env: { ...process.env, ...env },
      },
    );
    return {
      ok: proc.exitCode === 0,
      out: proc.stdout.toString() + proc.stderr.toString(),
    };
  };

  test(
    "a file the input already carries signed is refused unless Valid, timestamped and committed by its SHA-256 and signer",
    () => {
      if (!pwsh) {
        console.log("SKIP PowerShell is not installed");
        return;
      }
      const check = jobs["runtime-windows-sign"]?.steps ?? [];
      const names = check.map((step) => step.name);
      // Before anything is signed.
      expect(
        names.indexOf("Check the PE files the input already carries signed"),
      ).toBeGreaterThan(-1);
      expect(
        names.indexOf("Check the PE files the input already carries signed"),
      ).toBeLessThan(names.indexOf("Sign and verify each PE file"));
      expect(
        runOf(
          "runtime-windows-sign",
          "Check the PE files the input already carries signed",
        ),
      ).toContain("desktop/native-runtime-pe-publishers.json");
      // The committed list is format 2: each file by its path, its SHA-256 and its signer certificate.
      const committed = JSON.parse(
        readFileSync(
          join(root, "desktop/native-runtime-pe-publishers.json"),
          "utf8",
        ),
      );
      expect(committed.format).toBe(2);
      expect(committed).not.toHaveProperty("publishers");
      for (const [path, entry] of Object.entries(
        committed.files as Record<string, Record<string, unknown>>,
      )) {
        expect(path).toMatch(/^[^\\]+$/);
        expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(entry.signer).toMatchObject({
          subject: expect.stringContaining("CN="),
          issuer: expect.stringContaining("CN="),
          serial: expect.stringMatching(/^[0-9A-F]+$/),
          certificate_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
      }
      const at = mkdtempSync(join(tmpdir(), "runtime-pe-"));
      temps.push(at);
      mkdirSync(join(at, "lib"));
      const peFiles = [
        "lib/good.dll",
        "foreign.exe",
        "unlisted.exe",
        "changed.exe",
        "untimed.exe",
        "invalid.exe",
        "policy.exe",
      ];
      for (const name of peFiles) writeFileSync(join(at, name), name);
      const tools = mkdtempSync(join(tmpdir(), "runtime-pe-tools-"));
      temps.push(tools);
      const signtool = join(tools, "signtool.ps1");
      writeFileSync(
        signtool,
        "if ($args[-1] -like '*policy.exe') { exit 1 }\nexit 0\n",
      );
      const vendor = {
        subject:
          "CN=Python Software Foundation, O=Python Software Foundation, C=US",
        issuer: "CN=Some CA, O=Some CA, C=US",
        serial: "0A1B",
        certificate_sha256: "ab".repeat(32),
      };
      const sha = (text: string) =>
        createHash("sha256").update(text).digest("hex");
      // Every file but unlisted.exe is listed; changed.exe with other bytes' SHA-256.
      const list = {
        format: 2,
        files: Object.fromEntries(
          peFiles
            .filter((name) => name !== "unlisted.exe")
            .map((name) => [
              name,
              {
                sha256: sha(name === "changed.exe" ? "other bytes" : name),
                signer: vendor,
              },
            ]),
        ),
      };
      const listFile = join(tools, "publishers.json");
      writeFileSync(listFile, JSON.stringify(list));
      // Get-AuthenticodeSignature, by file name: status, signer subject and whether it is timestamped.
      // unlisted.exe and changed.exe are Valid and signed by the listed vendor's own certificate: a
      // listed publisher alone must not let them through.
      const stand = `
      function Get-AuthenticodeSignature([string]$LiteralPath) {
        $vendor = '${vendor.subject}'
        $table = @{
          'good.dll' = @('Valid', $vendor, $true)
          'foreign.exe' = @('Valid', 'CN=Someone Else', $true)
          'unlisted.exe' = @('Valid', $vendor, $true)
          'changed.exe' = @('Valid', $vendor, $true)
          'untimed.exe' = @('Valid', $vendor, $false)
          'invalid.exe' = @('HashMismatch', $vendor, $true)
          'policy.exe' = @('Valid', $vendor, $true)
        }
        $row = $table[[System.IO.Path]::GetFileName($LiteralPath)]
        $signer = [pscustomobject]@{ Subject = $row[1]; Issuer = '${vendor.issuer}'; SerialNumber = '0a1b'
          Name = ($row[1] -replace '^CN=([^,]*).*$', '$1') }
        $signer | Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value { param($type, $issuer) $this.Name }
        $signer | Add-Member -MemberType ScriptMethod -Name GetCertHashString -Value { param($algorithm) '${vendor.certificate_sha256.toUpperCase()}' }
        [pscustomobject]@{ Status = $row[0]; StatusMessage = 'stood in'; SignerCertificate = $signer
          TimeStamperCertificate = $(if ($row[2]) { 'timestamp' } else { $null }) }
      }`;
      const run = (by: string) =>
        powershell(
          `${stand}\n& ./desktop/scripts/verify-runtime-pe.ps1 -Root '${at}' ${by} -SignToolPath '${signtool}'`,
          {},
        );
      const refused = run(`-Allowed '${listFile}'`);
      expect(refused.ok).toBe(false);
      expect(refused.out).toContain(
        "foreign.exe: signer subject 'CN=Someone Else' is not the listed",
      );
      expect(refused.out).toContain(`unlisted.exe: not in ${listFile}`);
      expect(refused.out).toContain(
        `changed.exe: SHA-256 ${sha("changed.exe")} is not the listed ${sha("other bytes")}`,
      );
      expect(refused.out).toContain(
        "untimed.exe: the signature has no timestamp",
      );
      expect(refused.out).toContain(
        "invalid.exe: the signature is HashMismatch",
      );
      expect(refused.out).toContain("policy.exe: SignTool verification failed");
      expect(refused.out).not.toContain("good.dll");
      expect(refused.out).toContain("6 problems in 7 PE files");
      // By name (the files the job signed itself): nobody given refuses even a good signature.
      const none = run("-Publisher @()");
      expect(none.ok).toBe(false);
      expect(none.out).toContain(
        "lib/good.dll: signed by 'Python Software Foundation', not one of",
      );
      // Only the good one left: a listed file that is not among the signed ones (missing, or it
      // arrived unsigned and would get our certificate) is refused.
      for (const name of peFiles.slice(1)) rmSync(join(at, name));
      const missing = run(`-Allowed '${listFile}'`);
      expect(missing.ok).toBe(false);
      expect(missing.out).toContain(
        `foreign.exe: listed in ${listFile} but not among the signed files`,
      );
      expect(missing.out).not.toContain("lib/good.dll");
      // Listing only the good one: passes, by its listing and by its signer's name.
      const onlyGood = join(tools, "only-good.json");
      writeFileSync(
        onlyGood,
        JSON.stringify({
          format: 2,
          files: { "lib/good.dll": list.files["lib/good.dll"] },
        }),
      );
      const passed = run(`-Allowed '${onlyGood}'`);
      expect(passed.out).toContain("Checked 1 PE files");
      expect(passed.ok).toBe(true);
      expect(run("-Publisher 'Python Software Foundation'").ok).toBe(true);
      // An empty signed folder is refused with -Allowed, whatever the list.
      rmSync(join(at, "lib/good.dll"));
      const empty = run(`-Allowed '${onlyGood}'`);
      expect(empty.ok).toBe(false);
      expect(empty.out).toContain("No PE files under");
      expect(run("-Publisher 'Python Software Foundation'").ok).toBe(true);
    },
    POWERSHELL_TIMEOUT,
  );

  test(
    "the signing job signs nothing unless every file is the one stage 1 recorded",
    () => {
      if (!pwsh) {
        console.log("SKIP PowerShell is not installed");
        return;
      }
      const step = runOf(
        "runtime-windows-sign",
        "Check the PE files are the ones stage 1 handed out",
      );
      const record = runOf(
        "runtime-windows-stage",
        "Record the handed-out PE files' SHA-256",
      );
      expect(jobs["runtime-windows-stage"]).toHaveProperty(
        "outputs.pe_sha256",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
        "${{ steps.pe.outputs.sha256 }}",
      );
      const at = mkdtempSync(join(tmpdir(), "runtime-pe-hashes-"));
      temps.push(at);
      for (const [name, bytes] of [
        ["pe/unsigned/openbot/bin/openbot.exe", "ours"],
        ["pe/signed/python/python.exe", "theirs"],
      ]) {
        mkdirSync(join(at, dirname(name)), { recursive: true });
        writeFileSync(join(at, name), bytes);
      }
      // Stage 1's record, by its own step.
      const output = join(at, "github-output");
      writeFileSync(output, "");
      writeFileSync(join(at, "record.rb"), record);
      const made = Bun.spawnSync(["ruby", join(at, "record.rb")], {
        env: { ...process.env, RUNNER_TEMP: at, GITHUB_OUTPUT: output },
      });
      expect(made.exitCode).toBe(0);
      const recorded =
        /^sha256=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1] ?? "";
      // The signing job's copy of the artifact.
      const copy = (bytes: Record<string, string>) => {
        const temp = mkdtempSync(join(at, "runner-"));
        for (const [name, value] of Object.entries(bytes)) {
          mkdirSync(join(temp, "runtime-pe", dirname(name)), {
            recursive: true,
          });
          writeFileSync(join(temp, "runtime-pe", name), value);
        }
        return powershell(step, { RUNNER_TEMP: temp, PE_SHA256: recorded });
      };
      const same = {
        "unsigned/openbot/bin/openbot.exe": "ours",
        "signed/python/python.exe": "theirs",
      };
      expect(copy(same).ok).toBe(true);
      const changed = copy({
        ...same,
        "unsigned/openbot/bin/openbot.exe": "other code",
      });
      expect(changed.ok).toBe(false);
      expect(changed.out).toContain("unsigned/openbot/bin/openbot.exe");
      const extra = copy({ ...same, "unsigned/extra.exe": "more" });
      expect(extra.ok).toBe(false);
      expect(extra.out).toContain("unsigned/extra.exe");
      const missing = copy({ "unsigned/openbot/bin/openbot.exe": "ours" });
      expect(missing.ok).toBe(false);
      expect(missing.out).toContain("signed/python/python.exe");
    },
    POWERSHELL_TIMEOUT,
  );

  test("the descriptor is signed only for a runtime signed for its platform", () => {
    const signStep = runOf("sign", "Sign");
    expect(signStep).toContain('"x86_64-pc-windows-msvc" => "authenticode"');
    expect(signStep).toContain('"aarch64-apple-darwin" => "developer-id"');
  });

  test("a Windows runtime is no longer refused at the check", () => {
    expect(
      runOf("check", "The inputs this part and mode need are given"),
    ).not.toContain("cannot be published yet");
  });

  // The workflow itself refuses any ref but main, on every job that names an environment: the
  // job-level `if`, and a first step that checks the ref again, beside the environment's own
  // branch rule.
  const environmentJobs = Object.entries(jobs).filter(
    ([, job]) => (job as { environment?: unknown }).environment !== undefined,
  );

  test("every job that names an environment names one and refuses another ref at job level", () => {
    expect(environmentJobs.map(([name]) => name).sort()).toEqual([
      "first-listing",
      "publish",
      "publish-desktop",
      "runtime-mac",
      "runtime-windows-sign",
      "sign",
    ]);
    for (const [name, job] of environmentJobs)
      expect(`${name}: ${String(job.if ?? "")}`).toContain(
        "github.ref == 'refs/heads/main'",
      );
    expect((jobs.sign as { environment?: unknown }).environment).toBe(
      "native-part-publish",
    );
  });

  const refStep = (ref: string, script: string) =>
    Bun.spawnSync(
      ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GITHUB_REF: ref },
      },
    );

  test("every job that names an environment first runs a step that refuses another ref", () => {
    for (const [name, job] of environmentJobs) {
      const first = job.steps?.[0];
      expect(`${name}: ${first?.name}`).toBe(
        `${name}: Refuse any ref but main`,
      );
      // Checked here under bash, so it runs under bash there too, even in a pwsh job.
      const shell = (first as { shell?: string } | undefined)?.shell;
      const jobShell = (job as { defaults?: { run?: { shell?: string } } })
        .defaults?.run?.shell;
      expect(`${name}: ${shell ?? jobShell ?? "bash"}`).toMatch(
        new RegExp(`^${name}: bash`),
      );
      const script = String(first?.run ?? "");
      for (const ref of [
        "refs/heads/other-branch",
        "refs/heads/main-copy",
        "refs/tags/v1",
        "refs/pull/1/merge",
        "",
      ])
        expect(`${name} ${ref}: ${refStep(ref, script).exitCode}`).toBe(
          `${name} ${ref}: 1`,
        );
      expect(`${name}: ${refStep("refs/heads/main", script).exitCode}`).toBe(
        `${name}: 0`,
      );
    }
  });

  test("a dispatch from another ref runs no job that names an environment", () => {
    for (const part of ["runtime", "guest", "desktop"]) {
      const results = plan(
        dispatch(part, "publish"),
        {},
        false,
        "refs/heads/other-branch",
      );
      for (const [name] of environmentJobs)
        expect(`${part} ${name}: ${results[name]}`).toBe(
          `${part} ${name}: skipped`,
        );
    }
  });
});

describe("a publish never replaces a numbered descriptor", () => {
  const run =
    jobs.publish?.steps?.find((step) =>
      step.run?.includes("descriptor.immutable_path"),
    )?.run ?? "";

  test("descriptors/<n>.json is a conditional write, and only its 412 means already published", () => {
    expect(run).toMatch(
      /aws s3api put-object[^\n]*(\\\n[^\n]*)*--key "\$numbered"[^\n]*(\\\n[^\n]*)*--if-none-match '\*'/,
    );
    expect(run).toContain("PreconditionFailed");
    // No probe that reads every error as "absent" guards the numbered descriptor.
    expect(run).not.toMatch(/head-object[^\n]*"\$numbered"/);
    expect(run).not.toMatch(/put_immutable "\$numbered"/);
  });
});

describe("a publish never moves the channel back", () => {
  const sign = jobs.sign?.steps ?? [];

  test("sign reads the channel's published descriptor and gives it to the script", () => {
    const read = sign.findIndex(
      (step) =>
        step.run?.includes("/descriptor.json") &&
        step.run?.includes("FIRST_ON_CHANNEL"),
    );
    const signs = sign.findIndex((step) =>
      step.run?.includes("publish-native-part.rb --part"),
    );
    expect(read).toBeGreaterThanOrEqual(0);
    expect(read).toBeLessThan(signs);
    expect(sign[signs]?.run).toContain("--published-descriptor");
    expect(sign[signs]?.run).toContain("--first-on-channel");
  });

  const dir = mkdtempSync(join(tmpdir(), "native-part-publish-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  // The raw 32-byte key, base64, as the workflow's OPENBOT_NATIVE_PARTS_PUBLIC_KEY holds it.
  const trusted = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(12)
    .toString("base64");
  // A guest descriptor payload with every field Desktop requires (native_parts_format.rb), as JSON text.
  const sha256 = "a".repeat(64);
  const payloadText = (fields: Record<string, unknown>) =>
    JSON.stringify({
      kind: "openbot-native-part",
      version: 1,
      part: "guest",
      sequence: 5,
      minimum_eligible_sequence: 3,
      channel: "stable",
      host_target: "aarch64-apple-darwin",
      compatibility: {
        minimum_launcher: 1,
        firmware: "uefi-v1",
        boot_policy: "vnext-boot-v1",
        data_layout: "split-data-v1",
      },
      asset: {
        byte_length: 1_048_576,
        sha256,
        uri: `https://downloads.copilotkit.ai/native/guest/aarch64-apple-darwin/objects/${sha256}.qcow2`,
        format: "qcow2",
      },
      guest_target: "aarch64-unknown-linux-gnu",
      ...fields,
    });
  // A file holding exactly these bytes.
  const file = (text: string) => {
    const path = join(dir, `published-${Bun.hash(text)}.json`);
    writeFileSync(path, text);
    return path;
  };
  // An envelope around exactly this payload text, signed with the throwaway key.
  const envelope = (payload: string) =>
    JSON.stringify({
      payload: Buffer.from(payload).toString("base64"),
      signature: signBytes(null, Buffer.from(payload), privateKey).toString(
        "base64",
      ),
    });
  const signed = (payload: string) => file(envelope(payload));
  // A descriptor envelope signed with the throwaway key, or with a forged all-zero signature.
  const published = (
    fields: Record<string, unknown>,
    { forged = false }: { forged?: boolean } = {},
  ) => {
    const payload = payloadText(fields);
    if (!forged) return signed(payload);
    return file(
      JSON.stringify({
        payload: Buffer.from(payload).toString("base64"),
        signature: Buffer.alloc(64).toString("base64"),
      }),
    );
  };
  const publish = (sequence: number, minimum: number, ...extra: string[]) => {
    const proc = Bun.spawnSync([
      "ruby",
      script,
      ...guestArguments(dir),
      "--channel",
      "stable",
      "--sequence",
      String(sequence),
      "--minimum-eligible-sequence",
      String(minimum),
      "--origin",
      "https://downloads.copilotkit.ai",
      "--launcher",
      "1",
      "--signing-key",
      key,
      "--output",
      join(dir, `out-${sequence}-${minimum}-${extra.length}`),
      ...extra,
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };

  test("a lower sequence is refused before the guest is read", () => {
    for (const sequence of [3, 4]) {
      const { ok, stderr } = publish(
        sequence,
        3,
        "--published-descriptor",
        published({}),
      );
      expect(ok).toBe(false);
      expect(stderr).toMatch(/sequence \d+ is not higher than the published 5/);
    }
  });

  test("a lower security floor is refused", () => {
    const { ok, stderr } = publish(
      6,
      2,
      "--published-descriptor",
      published({}),
    );
    expect(ok).toBe(false);
    expect(stderr).toMatch(/floor 2 is lower than the published 3/);
  });

  test("a descriptor for another channel, target or part is no baseline", () => {
    for (const fields of [
      { channel: "beta" },
      { host_target: "x86_64-pc-windows-msvc" },
      { part: "runtime" },
    ]) {
      const { ok, stderr } = publish(
        6,
        3,
        "--published-descriptor",
        published(fields),
      );
      expect(ok).toBe(false);
      expect(stderr).toMatch(/published descriptor is for/);
    }
  });

  test("the script must be told the published descriptor, or that there is none", () => {
    const { ok, stderr } = publish(6, 3);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/--published-descriptor or --first-on-channel/);
    const both = publish(
      6,
      3,
      "--first-on-channel",
      "--published-descriptor",
      published({}),
    );
    expect(both.ok).toBe(false);
    expect(both.stderr).toMatch(/--published-descriptor or --first-on-channel/);
  });

  test("a higher sequence with the same or a higher floor goes on, as does a channel's first guest", () => {
    for (const minimum of [3, 6]) {
      const { stderr } = publish(
        6,
        minimum,
        "--published-descriptor",
        published({}),
      );
      expect(stderr).toMatch(PAST_THE_CHECK);
    }
    expect(publish(1, 1, "--first-on-channel").stderr).toMatch(PAST_THE_CHECK);
  });

  test("a published descriptor whose signature does not verify is no baseline", () => {
    const { ok, stderr } = publish(
      6,
      3,
      "--published-descriptor",
      published({}, { forged: true }),
    );
    expect(ok).toBe(false);
    expect(stderr).toMatch(/not signed by the parts key Desktop trusts/);
  });

  // Right before descriptor.json is uploaded, the publish job checks again: a re-run of an older
  // run's publish job uploads that run's kept artifact, long after its sign job checked.
  const checkUpload = (upload: string, ...channelState: string[]) => {
    const proc = Bun.spawnSync([
      "ruby",
      script,
      "--check-upload",
      upload,
      ...channelState,
      "--part",
      "guest",
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
      "--expect-public-key",
      trusted,
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };

  test("the upload check refuses a descriptor behind the live one", () => {
    const live = published({ sequence: 2, minimum_eligible_sequence: 2 });
    const older = published({ sequence: 1, minimum_eligible_sequence: 1 });
    const { ok, stderr } = checkUpload(older, "--published-descriptor", live);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/sequence 1 is not higher than the published 2/);
    const lowerFloor = published({
      sequence: 3,
      minimum_eligible_sequence: 1,
    });
    const floor = checkUpload(lowerFloor, "--published-descriptor", live);
    expect(floor.ok).toBe(false);
    expect(floor.stderr).toMatch(/floor 1 is lower than the published 2/);
  });

  test("the upload check refuses a live descriptor whose signature does not verify", () => {
    const live = published(
      { sequence: 2, minimum_eligible_sequence: 1 },
      { forged: true },
    );
    const next = published({ sequence: 3, minimum_eligible_sequence: 1 });
    const { ok, stderr } = checkUpload(next, "--published-descriptor", live);
    expect(ok).toBe(false);
    expect(stderr).toMatch(/published descriptor is not signed/);
  });

  test("the upload check refuses a descriptor to upload that the trusted key did not sign", () => {
    const upload = published({ sequence: 3 }, { forged: true });
    const { ok, stderr } = checkUpload(upload, "--first-on-channel");
    expect(ok).toBe(false);
    expect(stderr).toMatch(/descriptor to upload is not signed/);
  });

  test("the upload check lets a forward move, a retry of the same descriptor, and a first guest through", () => {
    const live = published({ sequence: 2, minimum_eligible_sequence: 2 });
    const next = published({ sequence: 3, minimum_eligible_sequence: 2 });
    expect(checkUpload(next, "--published-descriptor", live).ok).toBe(true);
    expect(checkUpload(live, "--published-descriptor", live).ok).toBe(true);
    expect(checkUpload(next, "--first-on-channel").ok).toBe(true);
  });

  test("publish runs the upload check right before it uploads descriptor.json", () => {
    const run =
      jobs.publish?.steps?.find((step) =>
        step.run?.includes("descriptor.immutable_path"),
      )?.run ?? "";
    const check = run.indexOf(
      'publish-native-part.rb" --check-upload "$current"',
    );
    const upload = run.indexOf('aws s3 cp "$current"');
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(upload);
    expect(run.slice(check, upload)).toContain("--expect-public-key");
    expect(run.slice(check, upload)).toContain('--part "$PART"');
  });

  test("the upload check needs the public key Desktop trusts", () => {
    const proc = Bun.spawnSync([
      "ruby",
      script,
      "--check-upload",
      published({}),
      "--first-on-channel",
      "--part",
      "guest",
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
    ]);
    expect(proc.exitCode).not.toBe(0);
    expect(proc.stderr.toString()).toContain(
      "--check-upload needs --expect-public-key",
    );
  });

  test("the upload check refuses a descriptor for another channel, target, part or kind", () => {
    for (const fields of [
      { channel: "beta" },
      { host_target: "x86_64-pc-windows-msvc" },
      { part: "runtime" },
      { kind: "openbot-native-parts-policy" },
    ]) {
      const { ok, stderr } = checkUpload(
        published(fields),
        "--first-on-channel",
      );
      expect(ok).toBe(false);
      expect(stderr).toMatch(/descriptor to upload is for/);
    }
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

/**
 * THE PUBLISHER READS A DESCRIPTOR WITH DESKTOP'S JSON AND FIELD RULES.
 *
 * It reads JSON as strictly as Desktop does, and makes the same field, range, sequence and floor
 * checks. Its signature check is not the same: it uses OpenSSL's Ed25519 verify, not Desktop's
 * verify_strict. A non-canonical or small-order signature made with the real private key can pass
 * here and be refused by Desktop. The normal signer always makes signatures Desktop accepts.
 *
 * WHY. The script read descriptors with Ruby's JSON.parse, which keeps
 * the last of a repeated key, skips comments and accepts any field. Desktop refuses all of those. So
 * a live descriptor whose payload said "sequence":12,"sequence":2 read as 2 here and let sequence 5
 * through the "only move forward" check, in the sign job and in the upload check, while every
 * Desktop refused those bytes. --check-upload approved descriptors Desktop refuses (version 2, a
 * floor above the sequence, sequence 2^53, an extra field), which would leave a channel with no part
 * any Desktop installs. And a live descriptor of null, false, a string or a number crashed the script
 * with a backtrace.
 */
describe("the publisher reads a descriptor with Desktop's JSON and field rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "native-part-publish-strict-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  const trusted = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(12)
    .toString("base64");
  const sha256 = "b".repeat(64);
  // The payload the script itself signs, field for field, as JSON text.
  const payloadText = (sequence: number, minimum: number) =>
    JSON.stringify({
      kind: "openbot-native-part",
      version: 1,
      part: "guest",
      sequence,
      minimum_eligible_sequence: minimum,
      channel: "stable",
      host_target: "aarch64-apple-darwin",
      compatibility: {
        minimum_launcher: 1,
        firmware: "uefi-v1",
        boot_policy: "vnext-boot-v1",
        data_layout: "split-data-v1",
      },
      asset: {
        byte_length: 1_048_576,
        sha256,
        uri: `https://downloads.copilotkit.ai/native/guest/aarch64-apple-darwin/objects/${sha256}.qcow2`,
        format: "qcow2",
      },
      guest_target: "aarch64-unknown-linux-gnu",
    });
  const edited = (text: string, from: string, to: string) => {
    if (!text.includes(from)) throw new Error(`${from} is not in ${text}`);
    return text.replace(from, to);
  };
  const sign = (payload: string) =>
    signBytes(null, Buffer.from(payload), privateKey).toString("base64");
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  const envelope = (payload: string) =>
    JSON.stringify({ payload: b64(payload), signature: sign(payload) });
  let files = 0;
  const file = (text: string) => {
    const path = join(dir, `descriptor-${files++}.json`);
    writeFileSync(path, text);
    return path;
  };
  const run = (...args: string[]) => {
    const proc = Bun.spawnSync(["ruby", script, ...args]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };
  const checkUpload = (upload: string, ...channelState: string[]) =>
    run(
      "--check-upload",
      upload,
      ...channelState,
      "--part",
      "guest",
      "--host-target",
      "aarch64-apple-darwin",
      "--channel",
      "stable",
      "--expect-public-key",
      trusted,
    );
  // The sign job's own channel check: a full publish against the live descriptor.
  const publish = (sequence: number, minimum: number, live: string) =>
    run(
      ...guestArguments(dir),
      "--channel",
      "stable",
      "--sequence",
      String(sequence),
      "--minimum-eligible-sequence",
      String(minimum),
      "--origin",
      "https://downloads.copilotkit.ai",
      "--launcher",
      "1",
      "--signing-key",
      key,
      "--published-descriptor",
      live,
      "--output",
      join(dir, `out-${files++}`),
    );
  // One clear line, never a Ruby backtrace.
  const refused = (
    result: { ok: boolean; stderr: string },
    what: string,
    reason: RegExp,
  ) => {
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain(`The ${what} is not one Desktop accepts`);
    expect(result.stderr).toMatch(reason);
    expect(result.stderr).not.toMatch(/\(\w+Error\)|:in '/);
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
  };

  const live12 = payloadText(12, 5);
  const payload2 = edited(live12, '"sequence":12', '"sequence":2');
  const upload5 = file(envelope(payloadText(5, 5)));
  const upload13 = file(envelope(payloadText(13, 5)));

  test("the real live descriptor is a baseline: sequence 5 is behind it, 13 moves forward", () => {
    const live = file(envelope(live12));
    const behind = checkUpload(upload5, "--published-descriptor", live);
    expect(behind.ok).toBe(false);
    expect(behind.stderr).toMatch(
      /sequence 5 is not higher than the published 12/,
    );
    expect(checkUpload(upload13, "--published-descriptor", live).ok).toBe(true);
  });

  // Live descriptors Desktop refuses, each validly signed by the trusted key, with the upload each
  // one is checked against.
  const lives: [string, string, RegExp, string][] = [
    [
      "L1 payload repeats sequence: 12, then 2",
      envelope(edited(live12, '"sequence":12', '"sequence":12,"sequence":2')),
      /duplicate key "sequence"/,
      upload5,
    ],
    [
      "L2 payload repeats the floor: 9, then 1",
      envelope(
        edited(
          live12,
          '"minimum_eligible_sequence":5',
          '"minimum_eligible_sequence":9,"minimum_eligible_sequence":1',
        ),
      ),
      /duplicate key "minimum_eligible_sequence"/,
      upload13,
    ],
    ["L3 live descriptor is null", "null\n", /must be a JSON object/, upload5],
    [
      "L4 signed payload is null",
      envelope("null"),
      /must be a JSON object/,
      upload5,
    ],
    [
      "L5 envelope repeats payload and signature: 12, then 2",
      `{"payload":"${b64(live12)}","signature":"${sign(live12)}",` +
        `"payload":"${b64(payload2)}","signature":"${sign(payload2)}"}\n`,
      /duplicate key "payload"/,
      upload5,
    ],
    [
      "L6 payload with a comment hiding sequence 12",
      envelope(edited(live12, '"sequence":12', '"sequence":2 /* was 12 */')),
      /not JSON/,
      upload5,
    ],
    [
      "L7 payload with an extra field, sequence 2",
      envelope(edited(payload2, '"version":1', '"version":1,"extra":true')),
      /unknown field "extra"/,
      upload5,
    ],
    [
      "L8 live descriptor is false",
      "false\n",
      /must be a JSON object/,
      upload5,
    ],
    [
      "L9 live descriptor is a string",
      '"x"\n',
      /must be a JSON object/,
      upload5,
    ],
    [
      "L10 signed payload is a number",
      envelope("7"),
      /must be a JSON object/,
      upload5,
    ],
  ];
  for (const [label, bytes, reason, upload] of lives) {
    const live = file(bytes);
    const sequence = upload === upload13 ? 13 : 5;
    test(`live ${label}: the upload check refuses it as a baseline`, () => {
      refused(
        checkUpload(upload, "--published-descriptor", live),
        "published descriptor",
        reason,
      );
    });
    test(`live ${label}: the sign job refuses it as a baseline`, () => {
      refused(publish(sequence, 5, live), "published descriptor", reason);
    });
  }

  // Descriptors to upload that Desktop refuses.
  const payload5 = payloadText(5, 5);
  const uploads: [string, string, RegExp][] = [
    [
      "U1 repeats sequence: 5, then 13",
      edited(payload5, '"sequence":5', '"sequence":5,"sequence":13'),
      /duplicate key "sequence"/,
    ],
    ["U2 version 2", edited(payload5, '"version":1', '"version":2'), /version/],
    [
      "U3 floor 99, above sequence 5",
      edited(
        payload5,
        '"minimum_eligible_sequence":5',
        '"minimum_eligible_sequence":99',
      ),
      /minimum eligible sequence/,
    ],
    [
      "U4 sequence 2^53",
      edited(payload5, '"sequence":5', '"sequence":9007199254740992'),
      /sequence/,
    ],
    [
      "U5 an extra field",
      edited(payload5, '"version":1', '"version":1,"extra":true'),
      /unknown field "extra"/,
    ],
  ];
  const live = file(envelope(live12));
  for (const [label, payload, reason] of uploads) {
    const upload = file(envelope(payload));
    test(`upload ${label}: refused as a channel's first guest`, () => {
      refused(
        checkUpload(upload, "--first-on-channel"),
        "descriptor to upload",
        reason,
      );
    });
    test(`upload ${label}: refused against the live sequence 12`, () => {
      refused(
        checkUpload(upload, "--published-descriptor", live),
        "descriptor to upload",
        reason,
      );
    });
  }

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

/**
 * THE SCRIPT SIGNS ONLY VALUES DESKTOP READS AS GIVEN.
 *
 * WHY. The script read --sequence 0100 as 64 and --launcher 010 as 8
 * (Ruby's Integer() reads octal, hex and underscores) and signed the changed number. It wrote a
 * --launcher above 4294967295, and origins such as https://Downloads.Example.test, https://127.1,
 * https://[0:0:0:0:0:0:0:1], https://exa%41mple.test and port 65536, all of which Desktop refuses
 * outright (a u32 launcher; an origin the url crate serialises back to the same text), leaving
 * Desktop without a working part. Port 0 passed both sides, and nothing can download from it. The
 * workflow passes these inputs straight in.
 */
describe("the script signs only values Desktop reads as given", () => {
  const dir = mkdtempSync(join(tmpdir(), "native-part-publish-inputs-"));
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = join(dir, "throwaway.pem");
  writeFileSync(
    key,
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  let runs = 0;
  const publish = (overrides: Record<string, string>) => {
    const args: Record<string, string> = {
      "--sequence": "11",
      "--minimum-eligible-sequence": "10",
      "--launcher": "1",
      "--origin": "https://downloads.copilotkit.ai",
      ...overrides,
    };
    const proc = Bun.spawnSync([
      "ruby",
      script,
      ...guestArguments(dir),
      "--channel",
      "stable",
      "--signing-key",
      key,
      "--first-on-channel",
      "--output",
      join(dir, `out-${runs++}`),
      ...Object.entries(args).flat(),
    ]);
    return { ok: proc.exitCode === 0, stderr: proc.stderr.toString() };
  };

  test("a number that is not plain decimal, or is out of Desktop's range, is refused", () => {
    for (const [flag, value] of [
      ["--sequence", "0100"],
      ["--minimum-eligible-sequence", "010"],
      ["--launcher", "010"],
      ["--launcher", "0x2"],
      ["--sequence", "1_1"],
      ["--sequence", "+11"],
      ["--sequence", " 11"],
      ["--sequence", "0"],
      ["--sequence", "9007199254740992"],
      ["--launcher", "0"],
      ["--launcher", "4294967296"],
    ] as const) {
      const { ok, stderr } = publish({ [flag]: value });
      expect(ok).toBe(false);
      expect(stderr).toContain(`${flag} must be a plain decimal number`);
    }
  });

  test("an origin Desktop would refuse, or could not download from, is refused", () => {
    for (const origin of [
      "https://Downloads.Example.test",
      "https://127.1",
      "https://0x7f.0.0.1",
      "https://127.000.0.1",
      "https://256.0.0.1",
      "https://[0:0:0:0:0:0:0:1]",
      "https://[::1]",
      "https://exa%41mple.test",
      "https://downloads.example.test:65536",
      "https://downloads.example.test:0",
      "https://downloads.example.test:08443",
      "https://downloads.example.test:443",
      "https://downloads.example.test/",
      "https://downloads.example.test/path",
      "https://downloads.example.test?q",
      "https://user@downloads.example.test",
      "https://downloads..example.test",
      "https://-downloads.example.test",
      "https://xn--bcher-kva.example",
      "http://downloads.example.test",
    ]) {
      const { ok, stderr } = publish({ "--origin": origin });
      expect(ok).toBe(false);
      expect(stderr).toContain("The origin must be an exact HTTPS origin");
    }
  });

  test("plain decimal numbers in range and canonical origins go on", () => {
    const valid: Record<string, string>[] = [
      {},
      { "--launcher": "4294967295" },
      {
        "--sequence": "9007199254740991",
        "--minimum-eligible-sequence": "1",
      },
      { "--origin": "https://127.0.0.1:8443" },
      { "--origin": "https://downloads.example.test:65535" },
    ];
    for (const overrides of valid)
      expect(publish(overrides).stderr).toMatch(PAST_THE_CHECK);
  });

  test("the workflow fails the run when the script refuses its inputs", () => {
    // bash -e: the script's non-zero exit ends the Sign step, so nothing is uploaded or published.
    expect(String(workflow.defaults?.run?.shell ?? "")).toMatch(
      /^bash\b.*\s-e/,
    );
    const sign = (jobs.sign?.steps ?? []).find((step) =>
      step.run?.includes("publish-native-part.rb --part"),
    );
    expect(sign?.["continue-on-error"]).toBeUndefined();
    for (const input of ['"$SEQUENCE"', '"$MINIMUM"', '"$LAUNCHER"'])
      expect(sign?.run).toContain(input);
    expect(jobs.publish?.needs).toBe("sign");
    expect(jobs["publish-desktop"]?.needs).toBe("desktop-feed");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

// ---------------------------------------------------------------------------------------------
// Which jobs a dispatch runs, from the workflow's own `needs` and `if`, evaluated with GitHub's
// expression evaluator (@actions/expressions) and the job rules GitHub documents:
// - "A default status check of success() is applied unless you include one of these functions."
//   (https://docs.github.com/en/actions/reference/workflows-and-actions/expressions)
// - "If a job fails or is skipped, all jobs that need it are skipped unless the jobs use a
//   conditional expression that causes the job to continue." In a chain of jobs, "a failure or
//   skip applies to all jobs in the dependency chain from the point of failure or skip onwards."
//   (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax, needs)
// So a job-level success() is false when any ancestor job, not only a direct need, was skipped.
// ---------------------------------------------------------------------------------------------

const STATUS_FUNCTION = /\b(success|always|failure|cancelled)\(\)/;

const needsOf = (id: string): string[] => {
  const needs = jobs[id]?.needs;
  return needs === undefined ? [] : Array.isArray(needs) ? needs : [needs];
};

function ancestorsOf(id: string): string[] {
  const seen = new Set<string>();
  const queue = [...needsOf(id)];
  while (queue.length > 0) {
    const next = queue.shift() as string;
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...needsOf(next));
  }
  return [...seen];
}

type Dispatch = Record<string, string | boolean>;

function jobRuns(
  id: string,
  results: Record<string, string>,
  inputs: Dispatch,
  cancelled: boolean,
  ref = "refs/heads/main",
): boolean {
  let body = String(jobs[id]?.if ?? "success()").trim();
  const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(body);
  if (whole?.[1]) body = whole[1].trim();
  if (!STATUS_FUNCTION.test(body)) body = `success() && (${body})`;
  const chain = ancestorsOf(id).map((ancestor) => results[ancestor]);
  const values: Record<string, boolean> = {
    always: true,
    cancelled,
    failure: !cancelled && chain.includes("failure"),
    success: !cancelled && chain.every((result) => result === "success"),
  };
  const functions = Object.entries(values).map(([name, value]) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(value),
  }));
  const tree = new Parser(
    new Lexer(body).lex().tokens,
    ["github", "needs", "inputs"],
    functions,
  ).parse();
  const context = JSON.parse(
    JSON.stringify({
      github: {
        event_name: "workflow_dispatch",
        repository: "CopilotKit/OpenBot",
        ref,
      },
      inputs,
      needs: Object.fromEntries(
        needsOf(id).map((need) => [
          need,
          { result: results[need], outputs: {} },
        ]),
      ),
    }),
    data.reviver,
  ) as data.Dictionary;
  const value = new Evaluator(
    tree,
    context,
    new Map(functions.map((f) => [f.name, f])),
  ).evaluate();
  switch (value.kind) {
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Null:
      return false;
    case data.Kind.String:
      return (value as data.StringData).value !== "";
    case data.Kind.Number:
      return (value as data.NumberData).value !== 0;
    default:
      return true;
  }
}

/** Each job's result for a dispatch. A job that runs ends as `outcome` says, else in success. */
function plan(
  inputs: Dispatch,
  outcome: Record<string, string> = {},
  cancelled = false,
  ref = "refs/heads/main",
): Record<string, string> {
  const results: Record<string, string> = {};
  const ids = Object.keys(jobs);
  while (Object.keys(results).length < ids.length) {
    const ready = ids.filter(
      (id) => !(id in results) && needsOf(id).every((need) => need in results),
    );
    expect(ready.length).toBeGreaterThan(0);
    for (const id of ready)
      results[id] = jobRuns(id, results, inputs, cancelled, ref)
        ? (outcome[id] ?? "success")
        : "skipped";
  }
  return results;
}

const dispatch = (part: string, mode: string, publish = true): Dispatch => ({
  part,
  mode,
  host_target: "aarch64-apple-darwin",
  channel: "stable",
  publish,
  first_on_channel: false,
});

// A dry run (publish off) makes every check and keeps no signed layout as an artifact.
describe("a dry run keeps no signed descriptor", () => {
  const stepRuns = (condition: string | undefined, inputs: Dispatch) => {
    let body = String(condition ?? "success()").trim();
    const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(body);
    if (whole?.[1]) body = whole[1].trim();
    if (!STATUS_FUNCTION.test(body)) body = `success() && (${body})`;
    const functions = ["success", "always", "failure", "cancelled"].map(
      (name) => ({
        name,
        minArgs: 0,
        maxArgs: 0,
        call: () =>
          new data.BooleanData(name === "success" || name === "always"),
      }),
    );
    const tree = new Parser(
      new Lexer(body).lex().tokens,
      ["github", "inputs", "steps"],
      functions,
    ).parse();
    const context = JSON.parse(
      JSON.stringify({ github: { ref: "refs/heads/main" }, inputs, steps: {} }),
      data.reviver,
    ) as data.Dictionary;
    const value = new Evaluator(
      tree,
      context,
      new Map(functions.map((f) => [f.name, f])),
    ).evaluate();
    return value.kind === data.Kind.Boolean
      ? (value as data.BooleanData).value
      : Boolean(value.coerceString());
  };

  test("sign uploads its signed layout only when publish is on", () => {
    const uploads = (jobs.sign?.steps ?? []).filter((step) =>
      String((step as { uses?: string }).uses ?? "").startsWith(
        "actions/upload-artifact@",
      ),
    ) as (Step & { if?: string })[];
    expect(uploads.length).toBeGreaterThan(0);
    for (const part of ["runtime", "guest"])
      for (const mode of ["publish", "republish"]) {
        for (const step of uploads) {
          expect(
            `${part} ${mode} dry run: ${stepRuns(step.if, dispatch(part, mode, false))}`,
          ).toBe(`${part} ${mode} dry run: false`);
          expect(
            `${part} ${mode} publish: ${stepRuns(step.if, dispatch(part, mode, true))}`,
          ).toBe(`${part} ${mode} publish: true`);
        }
      }
  });
});

describe("a publish dispatch reaches the publish job for every part and mode", () => {
  test("a guest publish, a guest republish and a runtime republish run publish, though runtime-mac is skipped", () => {
    const runs = [
      ["guest", "publish"],
      ["guest", "republish"],
      ["runtime", "republish"],
    ].map(([part, mode]) => {
      const results = plan(dispatch(part as string, mode as string));
      return `${part} ${mode}: runtime-mac ${results["runtime-mac"]}, sign ${results.sign}, publish ${results.publish}`;
    });
    expect(runs).toEqual([
      "guest publish: runtime-mac skipped, sign success, publish success",
      "guest republish: runtime-mac skipped, sign success, publish success",
      "runtime republish: runtime-mac skipped, sign success, publish success",
    ]);
  });

  test("a runtime publish runs runtime-mac, sign and publish", () => {
    const results = plan(dispatch("runtime", "publish"));
    expect([results["runtime-mac"], results.sign, results.publish]).toEqual([
      "success",
      "success",
      "success",
    ]);
  });

  test("publish does not run when publish is off, or when a job it rests on failed or was cancelled", () => {
    expect(plan(dispatch("guest", "publish", false)).publish).toBe("skipped");
    expect(
      plan(dispatch("guest", "publish"), { sign: "failure" }).publish,
    ).toBe("skipped");
    expect(
      plan(dispatch("guest", "publish"), { check: "failure" }).publish,
    ).toBe("skipped");
    const runtime = plan(dispatch("runtime", "publish"), {
      "runtime-mac": "failure",
    });
    expect([runtime.sign, runtime.publish]).toEqual(["skipped", "skipped"]);
    expect(
      plan(dispatch("guest", "publish"), { sign: "cancelled" }, true).publish,
    ).toBe("skipped");
  });

  const windows = (part: string, mode: string): Dispatch => ({
    ...dispatch(part, mode),
    host_target: "x86_64-pc-windows-msvc",
  });
  const windowsJobs = (results: Record<string, string>) => [
    results["runtime-mac"],
    results["runtime-windows-stage"],
    results["runtime-windows-sign"],
    results["runtime-windows"],
    results.sign,
    results.publish,
  ];

  test("a Windows runtime publish runs its three stages, then sign and publish, and no Mac build", () => {
    expect(windowsJobs(plan(windows("runtime", "publish")))).toEqual([
      "skipped",
      "success",
      "success",
      "success",
      "success",
      "success",
    ]);
    // A Mac runtime runs none of the Windows stages.
    const mac = plan(dispatch("runtime", "publish"));
    expect([
      mac["runtime-windows-stage"],
      mac["runtime-windows-sign"],
      mac["runtime-windows"],
    ]).toEqual(["skipped", "skipped", "skipped"]);
  });

  test("a Windows runtime whose any stage fails is never signed into a descriptor", () => {
    for (const failed of [
      "runtime-windows-stage",
      "runtime-windows-sign",
      "runtime-windows",
    ]) {
      const results = plan(windows("runtime", "publish"), {
        [failed]: "failure",
      });
      expect([failed, results.sign, results.publish]).toEqual([
        failed,
        "skipped",
        "skipped",
      ]);
    }
    // A Windows guest or republish needs no Windows runtime build.
    for (const [part, mode] of [
      ["guest", "publish"],
      ["runtime", "republish"],
    ] as const) {
      expect(windowsJobs(plan(windows(part, mode)))).toEqual([
        "skipped",
        "skipped",
        "skipped",
        "skipped",
        "success",
        "success",
      ]);
    }
  });

  // Installed Desktops of earlier releases take a newer channel guest, so a guest is published only
  // once the image this run publishes passed against the last published release's server.
  test("a guest is published only when its test against the last published server passed", () => {
    const ok = plan(dispatch("guest", "publish"));
    expect([ok["guest-test"], ok.sign, ok.publish]).toEqual([
      "success",
      "success",
      "success",
    ]);
    for (const outcome of ["failure", "cancelled"]) {
      const red = plan(
        dispatch("guest", "publish"),
        { "guest-test": outcome },
        outcome === "cancelled",
      );
      expect([outcome, red.sign, red.publish]).toEqual([
        outcome,
        "skipped",
        "skipped",
      ]);
    }
    // Skipped (its check failed), it publishes nothing either.
    const skipped = plan(dispatch("guest", "publish"), { check: "failure" });
    expect([skipped["guest-test"], skipped.sign]).toEqual([
      "skipped",
      "skipped",
    ]);
    // A runtime or a republish has no guest to test.
    for (const [part, mode] of [
      ["runtime", "publish"],
      ["runtime", "republish"],
      ["guest", "republish"],
    ] as const) {
      expect(plan(dispatch(part, mode))["guest-test"]).toBe("skipped");
    }
    const run = (jobs["guest-test"]?.steps ?? [])
      .map((step) => step.run ?? "")
      .join("\n")
      .replace(/\\\n/g, " ")
      .replace(/[ \t]+/g, " ");
    expect(run).toContain(
      'ruby desktop/native-vnext/guest-image/release-guest-test.rb --arch "$GUEST_ARCH" --server "$SERVER" --images "$RUNNER_TEMP/container-images.json" --image "$RUNNER_TEMP/guest-run/guest-$GUEST_ARCH.qcow2"',
    );
    expect(run).not.toContain("--pins");
    expect(run).toContain("bash scripts/gh.sh release view");
  });

  test("a desktop publish runs desktop-feed and publish-desktop, and no part job", () => {
    const results = plan(dispatch("desktop", "publish"));
    expect([
      results["desktop-feed"],
      results["publish-desktop"],
      results.sign,
      results.publish,
    ]).toEqual(["success", "success", "skipped", "skipped"]);
  });
});

// publish-desktop's own step, run as the runner runs it (bash -eo pipefail, the real curl) against a
// local HTTPS origin. Only the bucket (`aws`) is a stand-in: it writes what it is given where the
// origin serves it, as S3 behind CloudFront does.
describe("the Desktop feed publish never moves the live feed back", () => {
  const job = jobs["publish-desktop"];
  const step = (job?.steps ?? []).find((candidate) =>
    candidate.run?.includes("Last: the feed"),
  );
  const run = step?.run ?? "";
  const host = "aarch64-apple-darwin";
  const feedKey = `native/desktop/${host}/latest/latest.json`;
  const archiveKey = `native/desktop/${host}/2.0.0/OpenBot.app.tar.gz`;

  const dir = mkdtempSync(join(tmpdir(), "native-desktop-publish-"));
  const cert = join(dir, "cert.pem");
  const key = join(dir, "key.pem");
  const made = Bun.spawnSync([
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-addext",
    "subjectAltName=IP:127.0.0.1,DNS:localhost",
    "-keyout",
    key,
    "-out",
    cert,
  ]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());

  // The bucket the origin serves, and the status its feed answers with while it is unreadable.
  let bucket = "";
  let feedStatus: number | null = null;
  const origin = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") },
    fetch(request) {
      const path = new URL(request.url).pathname.slice(1);
      if (path === feedKey && feedStatus !== null)
        return new Response("<Error/>", { status: feedStatus });
      const file = join(bucket, path);
      return existsSync(file)
        ? new Response(readFileSync(file))
        : new Response("<Error/>", { status: 404 });
    },
  });

  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "aws"),
    `#!/usr/bin/env ruby
require "fileutils"
bucket = ENV.fetch("STUB_BUCKET")
File.open(ENV.fetch("STUB_LOG"), "a") { |log| log.puts(ARGV.join(" ")) }
put = lambda do |source, key|
    FileUtils.mkdir_p(File.dirname(File.join(bucket, key)))
    FileUtils.cp(source, File.join(bucket, key))
end
case ARGV[0, 2]
when ["s3api", "list-objects-v2"]
    prefix = ARGV[ARGV.index("--prefix") + 1]
    keys = Dir.glob("**/*", base: bucket).select { |key| File.file?(File.join(bucket, key)) && key.start_with?(prefix) }.sort
    puts(keys.empty? ? "null" : keys.inspect)
    exit 0
when ["s3api", "put-object"]
    key = ARGV[ARGV.index("--key") + 1]
    if File.exist?(File.join(bucket, key))
        warn "An error occurred (PreconditionFailed) when calling the PutObject operation"
        exit 254
    end
    put.call(ARGV[ARGV.index("--body") + 1], key)
when ["s3", "cp"]
    put.call(ARGV[2], ARGV[3].sub(%r{\\As3://[^/]+/}, ""))
    File.write(ENV.fetch("STUB_FEED_WRITTEN"), "")
end
puts "{}"
`,
    { mode: 0o755 },
  );

  let round = 0;
  const publish = async (options: {
    live: string | null;
    status?: number;
    firstOnChannel: boolean;
  }) => {
    round += 1;
    const work = join(dir, `round-${round}`);
    bucket = join(work, "bucket");
    const layout = join(work, "layout");
    const runnerTemp = join(work, "runner-temp");
    for (const path of [bucket, runnerTemp, dirname(join(layout, archiveKey))])
      mkdirSync(path, { recursive: true });
    mkdirSync(dirname(join(layout, feedKey)), { recursive: true });
    if (options.live !== null) {
      mkdirSync(dirname(join(bucket, feedKey)), { recursive: true });
      writeFileSync(join(bucket, feedKey), options.live);
    }
    writeFileSync(join(layout, archiveKey), "the 2.0.0 updater archive");
    const sha = new Bun.CryptoHasher("sha256")
      .update(readFileSync(join(layout, archiveKey)))
      .digest("hex");
    writeFileSync(
      join(layout, feedKey),
      JSON.stringify({ version: "2.0.0", platforms: {} }),
    );
    writeFileSync(
      join(layout, "receipt.json"),
      JSON.stringify({
        archive: { path: archiveKey, sha256: sha },
        feed: { path: feedKey },
      }),
    );
    const script = join(work, "step.sh");
    writeFileSync(script, run);
    const written = join(work, "feed-written");
    // The feed answers this status until the publish writes it.
    feedStatus = options.status ?? null;
    const watch = setInterval(() => {
      if (existsSync(written)) feedStatus = null;
    }, 20);
    const child = Bun.spawn(
      ["bash", "--noprofile", "--norc", "-eo", "pipefail", script],
      {
        cwd: layout,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          // The certificate above is dated by the test's clock, so curl must read the same one.
          ...movedClockEnv(),
          PATH: `${bin}:${process.env.PATH}`,
          HOME: work,
          RUNNER_TEMP: runnerTemp,
          // The committed first-publish record and its check, as the job checks them out.
          GITHUB_WORKSPACE: root,
          DOWNLOADS_ORIGIN: `https://127.0.0.1:${origin.port}`,
          DOWNLOADS_BUCKET: "copilotkit-openbot-downloads",
          DOWNLOADS_DISTRIBUTION_ID: "EXAMPLE",
          HOST_TARGET: host,
          DESKTOP_VERSION: "2.0.0",
          FIRST_ON_CHANNEL: String(options.firstOnChannel),
          CURL_CA_BUNDLE: cert,
          SSL_CERT_FILE: cert,
          STUB_BUCKET: bucket,
          STUB_LOG: join(work, "aws.log"),
          STUB_FEED_WRITTEN: written,
        },
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    clearInterval(watch);
    feedStatus = null;
    const served = existsSync(join(bucket, feedKey))
      ? readFileSync(join(bucket, feedKey), "utf8")
      : null;
    return { code, stdout, stderr, served };
  };

  const live = JSON.stringify({ version: "2.1.0", platforms: {} });

  test("the step is told whether this is the target's first feed", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    expect(step?.env?.FIRST_ON_CHANNEL).toBe("${{ inputs.first_on_channel }}");
  });

  test("a live feed at a higher version is never replaced", async () => {
    const result = await publish({ live, firstOnChannel: false });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(
      "The feed serves 2.1.0; 2.0.0 is not higher",
    );
    expect(result.served).toBe(live);
  });

  for (const status of [403, 404])
    test(`a live feed that answers ${status} is no first feed unless the dispatch says so`, async () => {
      const result = await publish({ live, status, firstOnChannel: false });
      // What a rollback leaves: the live feed served 2.0.0 again, and the run green.
      expect({ served: result.served, stdout: result.stdout }).toEqual({
        served: live,
        stdout:
          "Uploaded native/desktop/aarch64-apple-darwin/2.0.0/OpenBot.app.tar.gz\n",
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(
        `The live feed answered HTTP ${status} (first_on_channel: false); refusing to publish`,
      );
    });

  for (const status of [403, 404])
    test(`a target's first feed goes out when the dispatch says so and the feed answers ${status}`, async () => {
      const result = await publish({
        live: null,
        status,
        firstOnChannel: true,
      });
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(
        `Published the ${host} native feed at 2.0.0`,
      );
      expect(JSON.parse(result.served ?? "{}").version).toBe("2.0.0");
    });

  afterAll(() => {
    origin.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

/**
 * WHY. desktop-feed took any `openbot-native-*` artifact: in practice
 * the Mac qualification build, made with the CI parts policy (`ci_no_keys`, never published), and
 * never compared `desktop_version` with the build's build-version.json. A run with build-version
 * 0.2.0 and desktop_version 0.3.0 wrote a 0.3.0 feed for a qualification build.
 *
 * So the step itself runs here, read from the workflow, with only scripts/gh.sh (the GitHub API)
 * answering from local files: it takes only a release build's artifact (named so by the signing job
 * once its native parts release gate passed), from a signing workflow's green run on this version's
 * tag or release branch, whose build-version.json is desktop_version.
 */
describe("the desktop feed takes only a release build of the version it offers", () => {
  const step = jobs["desktop-feed"]?.steps?.find(
    (candidate) =>
      candidate.name === "Download the native signing run's updater archive",
  );
  const dir = mkdtempSync(join(tmpdir(), "native-part-publish-desktop-"));
  const repo = "CopilotKit/OpenBot";
  const target = "aarch64-apple-darwin";
  let runs = 0;
  const download = (shape: {
    name?: string;
    built?: string;
    branch?: string;
    path?: string;
    conclusion?: string;
    event?: string;
    // The feed's host_target, and a folder whose files are the artifact (a signing job's own).
    hostTarget?: string;
    files?: string;
    // The commit the run built, the commit the v0.3.0 tag names, and how main compares with it.
    built_sha?: string;
    tagged?: string;
    onMain?: { status: string; behind_by: number };
    // How release/0.3 compares with the tag (none: the branch does not answer), and the rules
    // GitHub returns for it (none: the endpoint fails).
    onLine?: { status: string; behind_by: number } | null;
    rules?: unknown;
  }) => {
    const {
      name = `openbot-native-macos-release-${target}-55-1`,
      built = "0.3.0",
      branch = "v0.3.0",
      path = ".github/workflows/desktop-macos-signing.yml",
      conclusion = "success",
      event = "workflow_dispatch",
      hostTarget = target,
      files,
      built_sha = "a".repeat(40),
      tagged = "a".repeat(40),
      onMain = { status: "ahead", behind_by: 0 },
      onLine = null,
      rules = null,
    } = shape;
    const at = join(dir, String(runs++));
    const signed = files ?? join(at, "signed");
    const checkout = join(at, "checkout");
    const temp = join(at, "runner-temp");
    for (const folder of [signed, join(checkout, "scripts"), temp])
      mkdirSync(folder, { recursive: true });
    if (!files) {
      writeFileSync(join(signed, `OpenBot-${target}.app.tar.gz`), "archive");
      writeFileSync(join(signed, `OpenBot-${target}.app.tar.gz.sig`), "sig");
      writeFileSync(
        join(signed, "build-version.json"),
        JSON.stringify({ version: built }),
      );
    }
    const zip = join(at, "artifact.zip");
    const members = readdirSync(signed).map((file) => join(signed, file));
    expect(
      Bun.spawnSync(["zip", "-q", "-j", "-X", zip, ...members]).exitCode,
    ).toBe(0);
    const digest = new Bun.CryptoHasher("sha256")
      .update(readFileSync(zip))
      .digest("hex");
    writeFileSync(
      join(at, "artifact.json"),
      JSON.stringify({
        id: 77,
        name,
        expired: false,
        digest: `sha256:${digest}`,
        workflow_run: {
          id: 55,
          repository_id: 9,
          head_repository_id: 9,
          head_branch: branch,
          head_sha: built_sha,
        },
      }),
    );
    writeFileSync(
      join(at, "run.json"),
      JSON.stringify({
        id: 55,
        path,
        event,
        status: "completed",
        conclusion,
        head_branch: branch,
        head_sha: built_sha,
      }),
    );
    writeFileSync(join(at, "tag.json"), JSON.stringify({ sha: tagged }));
    writeFileSync(join(at, "compare.json"), JSON.stringify(onMain));
    writeFileSync(join(at, "line.json"), JSON.stringify(onLine));
    writeFileSync(join(at, "rules.json"), JSON.stringify(rules));
    // GitHub's API, and nothing else, answers from the files above.
    writeFileSync(
      join(checkout, "scripts/gh.sh"),
      [
        "set -euo pipefail",
        `case "$1 $2" in`,
        `  "api repos/${repo}/actions/artifacts/77/zip") cat "${zip}" ;;`,
        `  "api repos/${repo}/actions/artifacts/77") cat "${join(at, "artifact.json")}" ;;`,
        `  "api repos/${repo}/actions/runs/55") cat "${join(at, "run.json")}" ;;`,
        `  "api repos/${repo}/commits/refs/tags/v0.3.0") cat "${join(at, "tag.json")}" ;;`,
        `  "api repos/${repo}/compare/${tagged}...refs/heads/main") cat "${join(at, "compare.json")}" ;;`,
        ...(onLine
          ? [
              `  "api repos/${repo}/compare/${tagged}...refs/heads/release/0.3") cat "${join(at, "line.json")}" ;;`,
            ]
          : []),
        ...(rules !== null
          ? [
              `  "api repos/${repo}/rules/branches/release%2F0.3") cat "${join(at, "rules.json")}" ;;`,
            ]
          : []),
        `  *) echo "no answer for $*" >&2; exit 1 ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    const run = join(at, "step.rb");
    writeFileSync(run, step?.run ?? "");
    const output = join(at, "github-output");
    writeFileSync(output, "");
    const proc = Bun.spawnSync(["ruby", run], {
      cwd: checkout,
      env: {
        ...process.env,
        GITHUB_REPOSITORY: repo,
        GITHUB_REPOSITORY_ID: "9",
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: temp,
        HOST_TARGET: hostTarget,
        DESKTOP_VERSION: "0.3.0",
        RUN_ID: "55",
        ARTIFACT_ID: "77",
      },
    });
    return {
      ok: proc.exitCode === 0,
      stderr: proc.stderr.toString(),
      archive: readFileSync(output, "utf8"),
    };
  };

  test("a release build of desktop_version, from a green signing run on its tag, goes on", () => {
    for (const shape of [
      {},
      { branch: "release/publish/v0.3.0" },
      { path: ".github/workflows/release-signing.yml" },
    ]) {
      const { ok, stderr, archive } = download(shape);
      expect(stderr).toBe("");
      expect(ok).toBe(true);
      expect(archive).toMatch(
        /^path=.*\/OpenBot-aarch64-apple-darwin\.app\.tar\.gz$/m,
      );
    }
  });

  test("the CI-policy qualification build is refused, whatever its version", () => {
    for (const built of ["0.2.0", "0.3.0"]) {
      const { ok, stderr } = download({
        name: `openbot-native-macos-qualified-${target}-55-1`,
        built,
      });
      expect(ok).toBe(false);
      expect(stderr).toContain("is not a release build's artifact");
    }
  });

  test("a build whose build-version.json is not desktop_version is refused", () => {
    const { ok, stderr } = download({ built: "0.2.0" });
    expect(ok).toBe(false);
    expect(stderr).toContain('The build is "0.2.0", not desktop_version 0.3.0');
  });

  test("a run of another workflow, a red run, or one off the version's tag and release branch is refused", () => {
    for (const shape of [
      { path: ".github/workflows/ci.yml" },
      { conclusion: "failure" },
      { branch: "main" },
      { branch: "v0.2.0" },
      { name: `openbot-native-macos-release-${target}-56-1` },
      { name: "openbot-native-windows-release-x86_64-pc-windows-msvc-55-1" },
    ])
      expect(download(shape).ok).toBe(false);
  });

  // The run must have built the commit the v0.3.0 tag names, on main: a ref's name alone, a
  // branch named v0.3.0 or a tag off main, is refused.
  test("a run that built another commit than the v0.3.0 tag's, or a tag off main, is refused", () => {
    const branchNamedLikeTheTag = download({ built_sha: "b".repeat(40) });
    expect(branchNamedLikeTheTag.ok).toBe(false);
    expect(branchNamedLikeTheTag.stderr).toContain(
      "the commit the v0.3.0 tag names",
    );
    for (const onMain of [
      { status: "diverged", behind_by: 2 },
      { status: "behind", behind_by: 1 },
    ]) {
      const offMain = download({ onMain });
      expect(offMain.ok).toBe(false);
      expect(offMain.stderr).toContain("is not on main");
    }
    expect(download({ onMain: { status: "identical", behind_by: 0 } }).ok).toBe(
      true,
    );
  });

  // 1.3-style releases are tagged on release/<major>.<minor>, not on main. The release line counts only while an
  // active ruleset holds it to pull requests.
  describe("a tag on its own release line", () => {
    const diverged = { status: "diverged", behind_by: 4 };
    const onLine = { status: "identical", behind_by: 0 };
    const held = [
      {
        type: "pull_request",
        parameters: { required_approving_review_count: 1 },
      },
    ];

    test("passes while an active rule there requires a pull request", () => {
      const result = download({ onMain: diverged, onLine, rules: held });
      expect(result.stderr).toBe("");
      expect(result.ok).toBe(true);
      expect(result.archive).toMatch(
        /^path=.*\/OpenBot-aarch64-apple-darwin\.app\.tar\.gz$/m,
      );
    });

    test("is refused when no rule there requires a pull request, or the rules cannot be read", () => {
      for (const rules of [[], [{ type: "deletion" }], "not a list", null]) {
        const result = download({ onMain: diverged, onLine, rules });
        expect(result.ok, JSON.stringify(rules)).toBe(false);
        expect(result.archive, JSON.stringify(rules)).toBe("");
        expect(result.stderr, JSON.stringify(rules)).toMatch(
          rules === null
            ? /its rules cannot be read/
            : /no active rule there requires a pull request/,
        );
      }
    });

    test("is refused when the tag sits on another release line, not this version's", () => {
      // v0.3.0's commit is on release/0.2: release/0.3 does not contain it.
      const result = download({
        onMain: diverged,
        onLine: diverged,
        rules: held,
      });
      expect(result.ok).toBe(false);
      expect(result.stderr).toContain(
        "is not on main, nor on its release line release/0.3",
      );
    });

    test("is refused when the tag is on neither main nor any release line", () => {
      const result = download({ onMain: diverged, rules: held });
      expect(result.ok).toBe(false);
      expect(result.stderr).toContain(
        "is not on main, and release/0.3 cannot be compared with it",
      );
    });
  });

  // A pull request from a branch named v0.3.0, at the tagged commit, runs the merge's workflow but
  // reports the head's branch and commit. Only a run
  // started by hand is a release run.
  test("a pull request's run, even at the tagged commit on a branch named like the tag, is refused", () => {
    for (const event of ["pull_request", "push"]) {
      const result = download({ event });
      expect(result.ok, event).toBe(false);
      expect(result.stderr, event).toContain(
        `was started by "${event}", not workflow_dispatch`,
      );
      expect(result.archive, event).toBe("");
    }
  });

  /**
   * WHY. The tests above hand the step a name; the
   * signing jobs make their own. Desktop macOS signing named its native build after the matrix's
   * `darwin-aarch64` while the feed asks for its host_target `aarch64-apple-darwin`, so no Mac feed
   * could ever be written. Here each signing job's own steps make the artifact: its collect step's
   * shell runs on a stand-in bundle, its upload name is evaluated with GitHub's expression evaluator,
   * and the result goes through the feed's real download step.
   */
  type Signing = {
    jobs: Record<
      string,
      {
        env?: Record<string, string>;
        strategy?: { matrix?: { platform?: Record<string, string>[] } };
        steps: {
          id?: string;
          name?: string;
          uses?: string;
          if?: string;
          run?: string;
          env?: Record<string, string>;
          with?: Record<string, string>;
        }[];
      }
    >;
  };
  const signing = (file: string) =>
    Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows", file), "utf8"),
    ) as Signing;
  // Each `${{ }}` in a workflow value, evaluated as GitHub does.
  const interpolate = (text: string, context: object) =>
    text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) => {
      const tree = new Parser(
        new Lexer(body.trim()).lex().tokens,
        Object.keys(context),
        [],
      ).parse();
      const value = new Evaluator(
        tree,
        JSON.parse(JSON.stringify(context), data.reviver) as data.Dictionary,
        new Map(),
      ).evaluate();
      return value.coerceString();
    });
  const runStep = (
    script: string,
    cwd: string,
    env: Record<string, string>,
  ) => {
    const output = join(cwd, "github-output");
    writeFileSync(output, "");
    const proc = Bun.spawnSync(["bash", "-c", script], {
      cwd,
      env: { ...process.env, ...env, GITHUB_OUTPUT: output },
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
    return readFileSync(output, "utf8");
  };

  const macArtifact = (
    release: boolean,
    policy = "/runner/native-parts-policy.ci.json",
  ) => {
    const sign = signing("desktop-macos-signing.yml").jobs.sign;
    const platform = sign.strategy?.matrix?.platform?.find(
      (entry) => entry.arch === "arm64",
    );
    const context = {
      github: { run_id: "55", run_attempt: "1" },
      matrix: { platform },
      steps: {
        build: { outputs: { updater: "true" } },
        native: {
          outputs: {
            policy,
            release: String(release),
          },
        },
      },
    };
    const collect = sign.steps.find(
      (step) => step.name === "Collect the artifacts",
    );
    expect(collect?.run).toContain("OpenBot-$TARGET.app.tar.gz");
    const at = join(dir, `mac-${runs++}`);
    const bundle = join(at, "bundle");
    mkdirSync(join(bundle, "dmg"), { recursive: true });
    mkdirSync(join(bundle, "macos"), { recursive: true });
    mkdirSync(join(at, "desktop"), { recursive: true });
    writeFileSync(join(bundle, "dmg/OpenBot_0.3.0_aarch64.dmg"), "dmg");
    writeFileSync(join(bundle, "macos/OpenBot.app.tar.gz"), "archive");
    writeFileSync(join(bundle, "macos/OpenBot.app.tar.gz.sig"), "sig");
    writeFileSync(
      join(at, "desktop/build-version.json"),
      JSON.stringify({ version: "0.3.0" }),
    );
    const env = Object.fromEntries(
      Object.entries(collect?.env ?? {}).map(([key, value]) => [
        key,
        interpolate(value, context),
      ]),
    );
    runStep(collect?.run ?? "", at, { ...env, BUNDLE: bundle });
    const upload = sign.steps.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    return {
      name: interpolate(upload?.with?.name ?? "", context),
      files: join(at, upload?.with?.path ?? ""),
    };
  };

  const windowsArtifact = () => {
    const sign = signing("desktop-signing.yml").jobs["sign-update"];
    const collect = sign?.steps.find((step) => step.id === "collect");
    expect(collect?.run).toContain("openbot-native-windows-");
    const context = {
      github: { run_id: "55", run_attempt: "1" },
      inputs: { "release-tag": "v0.3.0", native: true },
    };
    const at = join(dir, `windows-${runs++}`);
    mkdirSync(join(at, "artifacts/nsis"), { recursive: true });
    mkdirSync(join(at, "scripts"), { recursive: true });
    writeFileSync(
      join(at, "artifacts/nsis/OpenBot_0.3.0_x64-setup.exe"),
      "exe",
    );
    writeFileSync(
      join(at, "artifacts/nsis/OpenBot_0.3.0_x64-setup.exe.sig"),
      "sig",
    );
    writeFileSync(
      join(at, "artifacts/build-version.json"),
      JSON.stringify({ version: "0.3.0" }),
    );
    copyFileSync(
      join(root, "scripts/release-build-kind.sh"),
      join(at, "scripts/release-build-kind.sh"),
    );
    const env = Object.fromEntries(
      Object.entries(collect?.env ?? {}).map(([key, value]) => [
        key,
        interpolate(value, context),
      ]),
    );
    const outputs = runStep(collect?.run ?? "", at, {
      ...env,
      GITHUB_REF_TYPE: "tag",
      GITHUB_REF: "refs/tags/v0.3.0",
    });
    const name = /^name=(.*)$/m.exec(outputs)?.[1] ?? "";
    const upload = sign?.steps.find(
      (step) =>
        step.uses?.startsWith("actions/upload-artifact@") &&
        step.if === collect?.if,
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    expect(upload?.with?.name).toBe("${{ steps.collect.outputs.name }}");
    return {
      name: interpolate(upload?.with?.name ?? "", {
        steps: { collect: { outputs: { name } } },
      }),
      files: join(at, upload?.with?.path ?? ""),
    };
  };

  test("each signing job's own release artifact is one the feed takes", () => {
    const mac = macArtifact(true);
    const onMac = download({ ...mac, hostTarget: "aarch64-apple-darwin" });
    expect(onMac.stderr).toBe("");
    expect(onMac.ok).toBe(true);
    expect(onMac.archive).toMatch(/^path=.*\.app\.tar\.gz$/m);

    const windows = windowsArtifact();
    const onWindows = download({
      ...windows,
      hostTarget: "x86_64-pc-windows-msvc",
      path: ".github/workflows/desktop-signing.yml",
    });
    expect(onWindows.stderr).toBe("");
    expect(onWindows.ok).toBe(true);
    expect(onWindows.archive).toMatch(/^path=.*-setup\.exe$/m);
  });

  test("the Mac signing job's own qualification artifact is still refused", () => {
    const { ok, stderr } = download({
      ...macArtifact(false),
      hostTarget: "aarch64-apple-darwin",
    });
    expect(ok).toBe(false);
    expect(stderr).toContain("is not a release build's artifact");
    // The stock signed build keeps the name release-signed-at-cut.ts looks up.
    expect(macArtifact(false, "").name).toBe(
      "openbot-macos-signed-darwin-aarch64-55-1",
    );
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

/**
 * The runtime build's and the publish check's own Ruby tests, run here so CI runs them: the runtime
 * carries the web app and artifacts kit built from the release commit, and publish-native-part.rb
 * refuses one whose app commit or tree digests are missing or wrong (Mac and Windows targets).
 * They need only Ruby, Bun, git, tar, gzip, zip, unzip and zstd. publish-native-part.test.rb and
 * check-native-parts-release.test.rb also need qemu-img (and WEBrick), which this runner lacks.
 */
describe("the native runtime's app commit checks", () => {
  for (const file of [
    "desktop/scripts/native-app-commit.test.rb",
    "desktop/scripts/build-native-runtime.test.rb",
    "desktop/scripts/build-native-mac-input.test.rb",
    "desktop/scripts/take-native-part.test.rb",
    "desktop/scripts/check-native-input-files.test.rb",
    "desktop/scripts/run-with-public-log.test.rb",
    "desktop/scripts/check-mac-input-carrier.test.rb",
    "desktop/native-vnext/guest-image/check-recipe-sum.test.rb",
    "desktop/native-vnext/guest-image/check-release-pin.test.rb",
    "desktop/native-vnext/guest-image/release-guest-test.test.rb",
    "desktop/native-vnext/guest-image/unit_programs.test.rb",
    "desktop/native-vnext/guest-image/share-agent-version.test.rb",
  ]) {
    test(`${file} passes`, () => {
      const proc = Bun.spawnSync(["ruby", join(root, file)], { cwd: root });
      const output = `${proc.stdout.toString()}${proc.stderr.toString()}`;
      expect(output).not.toContain("FAIL");
      expect(proc.exitCode).toBe(0);
    }, 180_000);
  }
});
