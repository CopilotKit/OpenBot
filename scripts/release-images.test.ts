/**
 * Whether a release's OpenBot images are published (scripts/release-images.ts): the code Publish
 * release pins them with, the release PR's check waits on, and Desktop upgrade reads its images
 * from. Run as a step runs it, against a stand-in for ghcr.io's registry API that answers the way
 * ghcr.io does (scripts/fixtures/oci-registry.ts), and once against ghcr.io itself.
 *
 * On 11 December 2026 the 1.2.17 release PR's checks were green at 09:48, its images were published
 * later, and nothing noticed: it merged by hand at 11:10, after 35 minutes in which it could have.
 * Its Desktop upgrade had gone red at 09:46 on `ghcr.io/copilotkit/openbot:v1.2.17: not found`,
 * because it ran before the images were there, and was run again by hand.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  digestOf,
  imageIndex,
  type Registry,
  startRegistry,
} from "./release-images.fixture";

setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const script = join(root, "scripts/release-images.ts");

let registry: Registry;

/** The CLI as a workflow step runs it, against the stand-in. */
async function run(...args: string[]) {
  const child = Bun.spawn(["bun", script, ...args], {
    // Timed on purpose: the pace of the look again and of a retry, not a race: a test that publishes
    // while it waits gives a wait that outlasts it, and one that runs out is what it tests.
    env: {
      ...process.env,
      RELEASE_IMAGES_REGISTRY: registry.url,
      RELEASE_IMAGES_POLL: "1",
      RELEASE_IMAGES_RETRY_DELAY: "0.05",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, out, err };
}

describe("a release's images, read the way ghcr.io serves them", () => {
  // Each test its own registry: what one published, the requests it logged and the failures it
  // queued are never the next one's, in whatever order they run.
  beforeEach(async () => {
    registry = await startRegistry();
  });
  afterEach(() => registry.stop());

  test("not there: fails with ghcr.io's own words, after asking for an anonymous token", async () => {
    const result = await run("pin", "v1.2.30");
    expect(result.status).toBe(1);
    expect(result.out).toContain(
      "ghcr.io/copilotkit/openbot:v1.2.30: not found",
    );
    const requests = registry.requests();
    // 401, then the token, then the manifest again with it: no credentials of our own.
    expect(requests.slice(0, 3)).toEqual([
      { path: "/v2/copilotkit/openbot/manifests/v1.2.30", auth: false },
      {
        path: "/token?service=ghcr.io&scope=repository%3Acopilotkit%2Fopenbot%3Apull",
        auth: false,
      },
      { path: "/v2/copilotkit/openbot/manifests/v1.2.30", auth: true },
    ]);
  });

  test("published: each image by its digest, in the files Publish release uploads", async () => {
    registry.publish("v1.2.31");
    const out = mkdtempSync(join(tmpdir(), "release-images-"));
    const result = await run("pin", "v1.2.31", "--out", out);
    expect(result.status).toBe(0);
    const openbot = digestOf(imageIndex("openbot-v1.2.31", ["amd64", "arm64"]));
    const supervisor = digestOf(
      imageIndex("supervisor-v1.2.31", ["amd64", "arm64"]),
    );
    expect(JSON.parse(result.out)).toEqual({
      openbot: `ghcr.io/copilotkit/openbot@${openbot}`,
      supervisor: `ghcr.io/copilotkit/openbot-supervisor@${supervisor}`,
    });
    expect(JSON.parse(readFileSync(join(out, "openbot.json"), "utf8"))).toEqual(
      {
        name: "openbot",
        repository: "ghcr.io/copilotkit/openbot",
        digest: openbot,
      },
    );
    expect(
      JSON.parse(readFileSync(join(out, "supervisor.json"), "utf8")),
    ).toEqual({
      name: "supervisor",
      repository: "ghcr.io/copilotkit/openbot-supervisor",
      digest: supervisor,
    });
    rmSync(out, { recursive: true, force: true });
  });

  test("an image with one architecture is not published: it would install on half the machines", async () => {
    registry.publish("v1.2.32", { supervisor: ["amd64"] });
    const result = await run("pin", "v1.2.32");
    expect(result.status).toBe(1);
    expect(result.out).toContain(
      "ghcr.io/copilotkit/openbot-supervisor:v1.2.32 carries 'amd64', not amd64,arm64.",
    );
  });

  test("`published` also needs the release files and their signature", async () => {
    registry.publish("v1.2.33", { files: false });
    expect((await run("published", "v1.2.33")).out).toContain(
      "ghcr.io/copilotkit/openbot:charts-v1.2.33: not found",
    );
    registry.publish("v1.2.33", { signed: false });
    expect((await run("published", "v1.2.33")).out).toContain(
      "ghcr.io/copilotkit/openbot:charts-v1.2.33 is not signed yet",
    );
    registry.publish("v1.2.33");
    expect((await run("published", "v1.2.33")).status).toBe(0);
  });

  test("--wait looks again until they are published, and passes the moment they are", async () => {
    const waiting = run("published", "v1.2.34", "--wait", "30");
    await Bun.sleep(2500);
    registry.publish("v1.2.34");
    const result = await waiting;
    expect(result.status).toBe(0);
    expect(result.err).toContain(
      "Not published yet: ghcr.io/copilotkit/openbot:v1.2.34: not found",
    );
    expect(JSON.parse(result.out).openbot).toStartWith(
      "ghcr.io/copilotkit/openbot@sha256:",
    );
  });

  test("--wait that runs out fails, saying what is still missing", async () => {
    const result = await run("published", "v1.2.35", "--wait", "2");
    expect(result.status).toBe(1);
    expect(result.out).toContain(
      "::error::Still not published after 2s: ghcr.io/copilotkit/openbot:v1.2.35: not found",
    );
  });

  test("a registry failing for a moment (503) is tried again, not taken as missing", async () => {
    registry.publish("v1.2.36");
    registry.unavailable(2);
    const result = await run("pin", "v1.2.36");
    expect(result.status).toBe(0);
  });
});

// Dials ghcr.io, so only in a run that asks for it (tests/support/network-guard.ts):
// OPENBOT_LIVE_GHCR=1 bun test scripts/release-images.test.ts
describe("ghcr.io itself (live, read-only)", () => {
  test.if(Boolean(process.env.OPENBOT_LIVE_GHCR))(
    "v1.2.17 is published, at the digests its release pinned; a tag never published is not",
    async () => {
      const env = { ...process.env, RELEASE_IMAGES_REGISTRY: "" };
      const live = Bun.spawnSync(["bun", script, "published", "v1.2.17"], {
        env,
      });
      expect(live.exitCode).toBe(0);
      // What Publish release pinned in v1.2.17's container-images.json.
      expect(JSON.parse(live.stdout.toString())).toEqual({
        openbot:
          "ghcr.io/copilotkit/openbot@sha256:c7e36425c2b0daaecda853bfae03ad03f427dbbb12faab99e72b36d8a1a24a32",
        supervisor:
          "ghcr.io/copilotkit/openbot-supervisor@sha256:7cca534e14e08fca0b68edf4273eabb71370a4ac900e130cf949eac2566810cb",
      });
      const missing = Bun.spawnSync(["bun", script, "pin", "v0.0.0-never"], {
        env,
      });
      expect(missing.exitCode).toBe(1);
      expect(missing.stdout.toString()).toContain(
        "ghcr.io/copilotkit/openbot:v0.0.0-never: not found",
      );
    },
  );
});

describe("every reader of the images reads them here", () => {
  const workflow = (file: string) =>
    parse(readFileSync(join(root, ".github/workflows", file), "utf8")) as {
      jobs: Record<
        string,
        { steps: { name?: string; run?: string; if?: string }[] }
      >;
    };
  const runs = (file: string, job: string) =>
    workflow(file)
      .jobs[job]?.steps.map((step) => step.run ?? "")
      .join("\n") ?? "";

  test("Publish release pins them, the release PR waits for them, Desktop upgrade reads them: one definition", () => {
    expect(runs("images.yml", "backend-images")).toContain(
      'bun scripts/release-images.ts pin "$TAG" --out manifests',
    );
    expect(runs("release-freeze-check.yml", "check")).toContain(
      'bun scripts/release-images.ts published "$tag" --wait',
    );
    expect(runs("desktop-upgrade.yml", "upgrade")).toContain(
      'bun scripts/release-images.ts pin "$tag" --wait "$WAIT"',
    );
    // Nothing reads the OpenBot images' digests another way.
    for (const file of [
      "images.yml",
      "desktop-upgrade.yml",
      "release-freeze-check.yml",
    ])
      expect(
        readFileSync(join(root, ".github/workflows", file), "utf8"),
      ).not.toMatch(/imagetools inspect[^\n]*openbot/);
  });
});
