/**
 * Every registry command CI runs waits out a registry that has not caught up (scripts/registry-retry.sh).
 *
 * FOUND ON MAIN, 12 Dec 2026 (Commit images, run 48942081875). `images / reuse` wrote the ag2 and agno
 * tags and read them back 0.1 s later: "not found". ghcr.io had not caught up; the rerun passed.
 *
 * The first half runs the script against a fake `docker` that answers the way ghcr.io did. The second
 * reads every workflow and action, so a new join, read-back, copy or signature cannot skip it.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Starts processes.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const RETRY = join(root, "scripts/registry-retry.sh");
const DIGEST = `sha256:${"83ee8379".repeat(8)}`;
// What ghcr.io and Docker said, word for word.
const GHCR_NOT_FOUND = `ERROR: ghcr.io/copilotkit/openbot-agent-ag2:sha-a40a9887: not found`;
const GHCR_RATE_LIMIT =
  "Error response from daemon: toomanyrequests: retry-after: 207.245µs, allowed: 44000/minute";

/** A `docker` that answers `answer` on stderr for its first `misses` calls, then prints the digest. */
function fakeDocker(misses: number, answer = GHCR_NOT_FOUND) {
  const dir = mkdtempSync(join(tmpdir(), "registry-retry-"));
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  writeFileSync(
    join(dir, "docker"),
    `#!/usr/bin/env bash
echo x >> "${calls}"
n=$(wc -l < "${calls}")
if [ "$n" -le ${misses} ]; then echo ${JSON.stringify(answer)} >&2; exit 1; fi
echo "${DIGEST}"
`,
  );
  chmodSync(join(dir, "docker"), 0o755);
  return {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      REGISTRY_RETRY_FIRST_DELAY: "0",
    },
    calls: () => readFileSync(calls, "utf8").split("\n").filter(Boolean).length,
  };
}

function run(env: Record<string, string | undefined>) {
  const result = Bun.spawnSync(
    ["bash", RETRY, "docker", "buildx", "imagetools", "inspect", "r:t"],
    { env, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

describe("a registry that has not caught up", () => {
  test.each([
    GHCR_NOT_FOUND,
    "ERROR: failed to copy: httpReadSeeker: failed open: content at https://ghcr.io/v2/x/manifests/sha-1 not found: not found",
    "MANIFEST_UNKNOWN: manifest unknown",
    "unexpected status from HEAD request to https://ghcr.io/v2/x/manifests/t: 404 Not Found",
    GHCR_RATE_LIMIT,
    "ERROR: unexpected status: 503 Service Unavailable",
  ])("is asked again, and the read-back gets the one answer: %s", (answer) => {
    const docker = fakeDocker(2, answer);
    const { code, out } = run(docker.env);
    expect(code).toBe(0);
    expect(docker.calls()).toBe(3);
    expect(out.trim()).toBe(DIGEST);
  });

  test("any other failure fails at once", () => {
    const docker = fakeDocker(
      9,
      "ERROR: unauthorized: authentication required",
    );
    expect(run(docker.env).code).not.toBe(0);
    expect(docker.calls()).toBe(1);
  });

  test("a tag that never appears fails after five tries, about 30 s by default, naming the command", () => {
    const docker = fakeDocker(99);
    const { code, err } = run(docker.env);
    expect(code).not.toBe(0);
    expect(docker.calls()).toBe(5);
    expect(err).toContain("::error::Still not in the registry after 5 tries");
    // The default waits: 2, 4, 8 and 16 seconds.
    expect(readFileSync(RETRY, "utf8")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the script's own shell expansion.
      'delay="${REGISTRY_RETRY_FIRST_DELAY:-2}"',
    );
  });
});

// ghcr.io can stop answering without an error (26 Dec 2026). A Mac without GNU timeout has no limit.
describe.skipIf(!Bun.which("timeout"))(
  "a registry that stops answering",
  () => {
    /** A `docker` that never ends its first `hangs` calls, then prints the digest. */
    function hangingDocker(hangs: number) {
      const docker = fakeDocker(0);
      const path = join(docker.env.PATH.split(":")[0], "docker");
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          /^if .*$/m,
          `if [ "$n" -le ${hangs} ]; then exec sleep 60; fi`,
        ),
      );
      return {
        ...docker,
        env: {
          ...docker.env,
          // Timed on purpose: the limit is what this tests, against a call that never ends. The call
          // that does end answers at once.
          REGISTRY_RETRY_TRY_SECONDS: "4",
        },
      };
    }

    test("is asked again once the try's time is up", () => {
      const docker = hangingDocker(1);
      const { code, out } = run(docker.env);
      expect(code).toBe(0);
      expect(docker.calls()).toBe(2);
      expect(out.trim()).toBe(DIGEST);
    });

    test("fails after three such tries, naming the command", () => {
      const docker = hangingDocker(99);
      const { code, err } = run(docker.env);
      expect(code).toBe(124);
      expect(docker.calls()).toBe(3);
      expect(err).toContain("::error::The registry stopped answering");
    });
  },
);

/** A command that reads or writes a registry by name: a join, a read-back, a copy, a signature. */
const REGISTRY_COMMAND =
  /imagetools (create|inspect)|\bcrane |\bcosign (sign|verify|attest|copy|triangulate)\b|docker manifest inspect|\boras |\bskopeo |\bregctl /;

type Step = { name?: string; id?: string; run?: string };
const files = [
  ...readdirSync(join(root, ".github/workflows"))
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => `.github/workflows/${f}`),
  ...readdirSync(join(root, ".github/actions")).flatMap((d) =>
    ["action.yml", "action.yaml"]
      .map((f) => `.github/actions/${d}/${f}`)
      .filter((p) => {
        try {
          readFileSync(join(root, p));
          return true;
        } catch {
          return false;
        }
      }),
  ),
];

function stepsOf(text: string): Step[] {
  const parsed = Bun.YAML.parse(text) as {
    jobs?: Record<string, { steps?: Step[] }>;
    runs?: { steps?: Step[] };
  };
  return [
    ...Object.values(parsed?.jobs ?? {}).flatMap((job) => job.steps ?? []),
    ...(parsed?.runs?.steps ?? []),
  ];
}

describe("every workflow and action", () => {
  test.each(files)(
    "%s: every registry command goes through registry-retry.sh",
    (file) => {
      const text = readFileSync(join(root, file), "utf8");
      // One command per line, its shell continuations joined.
      for (const step of stepsOf(text))
        for (const line of (step.run ?? "").replace(/\\\n/g, " ").split("\n")) {
          if (!REGISTRY_COMMAND.test(line) || /^\s*#/.test(line)) continue;
          // An apt package list names the tool; installing it reads no registry.
          if (/\bapt-get install\b/.test(line)) continue;
          // Loopback registries in dry runs and local tests are not ghcr.io.
          if (/127\.0\.0\.1|localhost/.test(line)) continue;
          expect(
            line,
            `${file}: ${step.name ?? step.id}: ${line.trim()}`,
          ).toContain("registry-retry.sh");
        }
    },
  );

  test("the image workflow's joins and read-backs are among them", () => {
    const steps = stepsOf(
      readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
    );
    const lines = steps
      .flatMap((s) => (s.run ?? "").split("\n"))
      .filter((l) => REGISTRY_COMMAND.test(l) && !/^\s*#/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(4);
  });
});
