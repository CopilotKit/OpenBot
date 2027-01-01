/**
 * Every registry command CI runs waits out a registry that has not caught up (scripts/registry-retry.sh).
 *
 * FOUND ON MAIN, 12 Dec 2026 (Commit images, run 48942081875). `images / reuse` wrote the ag2 and agno
 * tags and read them back 0.1 s later: "not found". ghcr.io had not caught up; the rerun passed.
 *
 * AGAIN, 31 Dec 2026 (run 52999642102): a digest was still "not found" 146 s after its push, and the
 * script gave up after 30. It passed every test here, because the fake caught up after two tries,
 * however long that was. So the fake now catches up after a TIME, as ghcr.io does, on a clock only
 * the script's own waits move: nothing here waits for real.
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

/** The seconds the script waits in all before it gives up: its own default. */
const WINDOW = Number(
  /REGISTRY_RETRY_WINDOW_SECONDS:-(\d+)/.exec(readFileSync(RETRY, "utf8"))?.[1],
);
/** The longest ghcr.io was seen to take to show what it had accepted, in seconds (31 Dec 2026). */
const LONGEST_LAG_SEEN = 146;

/**
 * A `docker` that answers `answer` on stderr until `lag` seconds have been waited, then prints the
 * digest; and the `sleep` that moves that clock, at once.
 */
function fakeDocker(lag: number, answer = GHCR_NOT_FOUND) {
  const dir = mkdtempSync(join(tmpdir(), "registry-retry-"));
  const calls = join(dir, "calls");
  const waits = join(dir, "waits");
  writeFileSync(calls, "");
  writeFileSync(waits, "");
  writeFileSync(
    join(dir, "sleep"),
    `#!/usr/bin/env bash
echo "$1" >> "${waits}"
`,
  );
  chmodSync(join(dir, "sleep"), 0o755);
  writeFileSync(
    join(dir, "docker"),
    `#!/usr/bin/env bash
echo x >> "${calls}"
n=$(wc -l < "${calls}")
clock=$(awk '{ s += $1 } END { print s + 0 }' "${waits}")
if [ "$clock" -lt ${lag} ]; then echo ${JSON.stringify(answer)} >&2; exit 1; fi
echo "${DIGEST}"
`,
  );
  chmodSync(join(dir, "docker"), 0o755);
  return {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
    },
    /** The seconds the script waited, one entry a wait. */
    waits: () =>
      readFileSync(waits, "utf8").split("\n").filter(Boolean).map(Number),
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
    const docker = fakeDocker(LONGEST_LAG_SEEN, answer);
    const { code, out } = run(docker.env);
    expect(code).toBe(0);
    expect(out.trim()).toBe(DIGEST);
  });

  test("that answers the first time is asked once, with no wait", () => {
    const docker = fakeDocker(0);
    const { code, out } = run(docker.env);
    expect(code).toBe(0);
    expect(out.trim()).toBe(DIGEST);
    expect(docker.calls()).toBe(1);
    expect(docker.waits()).toEqual([]);
  });

  test("any other failure fails at once", () => {
    const docker = fakeDocker(
      LONGEST_LAG_SEEN,
      "ERROR: unauthorized: authentication required",
    );
    expect(run(docker.env).code).not.toBe(0);
    expect(docker.calls()).toBe(1);
    expect(docker.waits()).toEqual([]);
  });

  test("a tag that never appears fails once the window is used up, naming the command", () => {
    const docker = fakeDocker(Number.MAX_SAFE_INTEGER);
    const { code, err } = run(docker.env);
    expect(code).not.toBe(0);
    const waits = docker.waits();
    expect(waits.reduce((sum, wait) => sum + wait, 0)).toBe(WINDOW);
    // Backing off, never by more than 15 seconds, and never at once.
    expect(Math.max(...waits)).toBeLessThanOrEqual(15);
    expect(Math.min(...waits)).toBeGreaterThan(0);
    expect(err).toMatch(
      /::error::Still not in the registry after \d+ tries over \d+s: docker buildx imagetools inspect r:t/,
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
          `if [ "$n" -le ${hangs} ]; then exec /bin/sleep 60; fi`,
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
// ci-reads: .github/workflows/** .github/actions/**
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

  test("a job that calls it has time for a write and its read-back to wait their whole window", () => {
    const { jobs } = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows/images.yml"), "utf8"),
    ) as {
      jobs: Record<string, { "timeout-minutes": number; steps?: Step[] }>;
    };
    const callers = Object.entries(jobs).filter(([, job]) =>
      job.steps?.some((step) => /registry-retry\.sh/.test(step.run ?? "")),
    );
    expect(callers.map(([id]) => id)).toEqual(["reuse", "component-manifests"]);
    // And as long again for the tries themselves and the job's other steps.
    for (const [id, job] of callers)
      expect(job["timeout-minutes"] * 60, id).toBeGreaterThanOrEqual(
        2 * WINDOW * 2,
      );
  });
});
