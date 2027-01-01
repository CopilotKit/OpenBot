/**
 * CI'S IMAGE PUSH IS STOPPED WHEN THE REGISTRY STOPS ANSWERING, AND MADE AGAIN.
 *
 * 26 Dec 2026: "pushing layers" to ghcr.io said nothing for 14 minutes, until the step's limit. The
 * real .github/actions/push-image/push.sh runs here around a `docker` that prints what BuildKit does.
 * The last tests read every workflow, action and CI script, so a new push or build cache cannot skip
 * it.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Starts processes, and a try that hangs is stopped after 4 s, three of them in the longest test:
// twice that and more, for a busy runner.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const PUSH = join(ROOT, ".github/actions/push-image/push.sh");
const DIGEST = `sha256:${"2e77434d".repeat(8)}`;
const FAILED_PUSH = "ERROR: failed to push ghcr.io/copilotkit/openbot-x";

const SAYS: Record<string, string> = {
  hang: 'echo "#126 pushing layers"; exec sleep 60',
  pushed: `echo "#126 pushing layers 5.0s done"
while [ $# -gt 0 ]; do
  if [ "$1" = --metadata-file ]; then echo '{"containerimage.digest":"${DIGEST}"}' > "$2"; fi
  shift
done`,
  "server-error": `echo "${FAILED_PUSH}: unexpected status from PUT request to https://ghcr.io/v2/copilotkit/openbot-x/blobs/upload/1: 502 Bad Gateway" >&2; exit 1`,
  denied: `echo "${FAILED_PUSH}: denied: permission_denied: write_package" >&2; exit 1`,
  unauthorized: `echo "${FAILED_PUSH}: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 401 Unauthorized" >&2; exit 1`,
  broken: `echo '#21 ERROR: process "/bin/sh -c bun run build" did not complete successfully: exit code: 1' >&2; exit 1`,
};
const CACHE = {
  PUSH_CACHE_FROM: "type=gha,scope=a",
  PUSH_CACHE_TO: "type=gha,mode=max,ignore-error=true,scope=a",
};
/** A build that only fills the cache, as scripts/component-dockerfiles.sh makes. */
const CACHE_ONLY = { PUSH_OUTPUTS: "type=cacheonly" };

/** Runs the script; build number n does `builds[n]`, and the last one's again after that. */
function push(builds: string[], settings: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "push-image-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "docker"),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
case "$2" in
  # As the real one: more to say after the name, and 255 when nobody reads it to the end.
  inspect)
    printf 'Name:          builder-ci\\nDriver:        docker-container\\n\\nNodes:\\nName:   builder-ci0\\n' 2>/dev/null || exit 255
    for i in $(seq 3000); do echo "GC Policy rule#$i: all: true, keep duration: 1440h0m0s" 2>/dev/null || exit 255; done
    exit 0 ;;
  stop) exit 0 ;;
esac
n=$(grep -c '^buildx build ' "${dir}/calls")
echo "#1 [internal] load build definition from Dockerfile"
case "$n" in
${builds.map((name, at) => `  ${at === builds.length - 1 ? "*" : at + 1}) ${SAYS[name]} ;;`).join("\n")}
esac
`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  const result = Bun.spawnSync(["bash", PUSH], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: join(dir, "output"),
      BUILD_WAIT_SECONDS: "0",
      // Timed on purpose: how often the script looks, not a limit on anything.
      BUILD_STALL_POLL_SECONDS: "1",
      // Timed on purpose: the limit is what these tests are about. Only a run with a try that never
      // ends has the short one, and its other tries end at once; the rest have a limit past the test's.
      PUSH_STALL_SECONDS: builds.includes("hang") ? "4" : "120",
      PUSH_FILE: "x/Dockerfile",
      PUSH_OUTPUTS:
        "type=image,name=ghcr.io/copilotkit/openbot-x,push-by-digest=true,push=true",
      ...settings,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  return {
    code: result.exitCode,
    said: result.stdout.toString() + result.stderr.toString(),
    builds: calls.filter((call) => call.startsWith("buildx build ")),
    stops: calls.filter((call) => call.startsWith("buildx stop")),
    output: existsSync(join(dir, "output"))
      ? readFileSync(join(dir, "output"), "utf8").trim()
      : "",
  };
}

describe("an image push", () => {
  // The fake's `inspect` fails when its reader leaves early, as the real one does: read with
  // `awk '... { print $2; exit }'`, the script ended here with 255 and not a word.
  test("that works is made once, says its digest and shows its log", () => {
    const result = push(["pushed"], {
      PUSH_BUILD_ARGS: "A=1,2\n  B=x y\n\n",
      PUSH_PROVENANCE: "builder-id=https://example.com/1",
      PUSH_SBOM: "true",
    });
    expect(result.code).toBe(0);
    expect(result.output).toBe(`digest=${DIGEST}`);
    expect(result.said).toContain("#126 pushing layers 5.0s done");
    expect(result.said).not.toContain("::warning");
    expect(result.builds).toHaveLength(1);
    expect(result.builds[0]).toEndWith(
      "--file x/Dockerfile --build-arg A=1,2 --build-arg B=x y --output type=image,name=ghcr.io/copilotkit/openbot-x,push-by-digest=true,push=true --provenance=builder-id=https://example.com/1 --sbom=true .",
    );
    expect(result.stops).toEqual([]);
  });

  test("the registry never answers is stopped, its builder with it, and made again", () => {
    const result = push(["hang", "pushed"]);
    expect(result.code).toBe(0);
    expect(result.output).toBe(`digest=${DIGEST}`);
    expect(result.builds).toHaveLength(2);
    expect(result.stops).toEqual(["buildx stop builder-ci"]);
    // What says it is happening again, on a run that passed.
    expect(result.said).toContain("::warning title=Image push tried again::");
  });

  test("a server error cuts off is made again", () => {
    const result = push(["server-error", "pushed"]);
    expect(result.code).toBe(0);
    expect(result.builds).toHaveLength(2);
  });

  test("that hangs on every try fails after three", () => {
    const result = push(["hang"]);
    expect(result.code).toBe(124);
    expect(result.builds).toHaveLength(3);
    expect(result.said).toContain("::error title=Image push::");
  });

  test.each(["denied", "unauthorized", "broken"])(
    "fails at once when trying again would change nothing: %s",
    (answer) => {
      const result = push([answer]);
      expect(result.code).toBe(1);
      expect(result.builds).toHaveLength(1);
      expect(result.stops).toEqual([]);
    },
  );
});

describe("a build cache", () => {
  test.each([
    ["an image's push", {}],
    ["a build of its own", CACHE_ONLY],
  ])(
    "that stalls twice is left out of the last try, which passes: %s",
    (_, output) => {
      const result = push(["hang", "hang", "pushed"], { ...CACHE, ...output });
      expect(result.code).toBe(0);
      expect(
        result.builds.map((build) => build.includes("--cache-to")),
      ).toEqual([true, true, false]);
      expect(result.said).toContain("::warning title=Image push tried again::");
      // Other builds may be running on the builder of a build that pushes nothing.
      expect(result.stops).toHaveLength("PUSH_OUTPUTS" in output ? 0 : 2);
    },
  );

  test("never hides a Dockerfile that does not build", () => {
    const result = push(["broken"], { ...CACHE, ...CACHE_ONLY });
    expect(result.code).toBe(1);
    expect(result.builds).toHaveLength(1);
  });
});

describe("every image push and build cache in CI goes through push-image", () => {
  // ci-reads: .github/** scripts/**/*.sh
  const under = (dir: string, wanted: RegExp) =>
    (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
      .map((path) => `${dir}/${path}`)
      .filter((path) => wanted.test(path) && !path.includes("node_modules"));
  const files = [
    ...under(".github", /\.(ya?ml|sh)$/),
    ...under("scripts", /\.sh$/),
  ].filter((path) => !path.startsWith(".github/actions/push-image/"));
  const BUILD =
    /\bbuildx (build|bake|b)\b|\bdocker (image )?push\b|\bdocker (image )?build\b.*--(push|cache-to|output)|\buses: \S*(build-push|bake)-action@/;

  test("nothing else builds for a registry or a cache", () => {
    const outside = files.flatMap((path) =>
      readFileSync(join(ROOT, path), "utf8")
        // A command over several lines is one command.
        .replaceAll("\\\n", " ")
        .split("\n")
        .filter((line) => !/^\s*#/.test(line) && BUILD.test(line))
        .map((line) => `${path}: ${line.trim()}`),
    );
    expect(outside).toEqual([]);
  });

  test("the images' push and the Dockerfiles' cache are there", () => {
    const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
    expect(read(".github/workflows/images.yml")).toContain(
      "uses: $/.github/actions/push-image",
    );
    expect(read("scripts/component-dockerfiles.sh")).toContain(
      "bash .github/actions/push-image/push.sh",
    );
  });
});
