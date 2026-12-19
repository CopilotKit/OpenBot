/**
 * Every GitHub call a release or CI script makes rides out a blip, and Publish release's classify
 * is one of them.
 *
 * On 17 Dec 2026 Publish release (run 50128164068) died in `classify`: its github-script step asked
 * GitHub for the pull requests of the pushed commit, the connection timed out once (answered as a 500
 * after 10 s), and github-script's client, which tries nothing again unless told to, failed the
 * run. Classify now runs scripts/release-classify.ts on scripts/fetch-retry.ts, the retry every CI
 * script's request goes through (scripts/ci-downloads.test.ts holds every caller to it, or to
 * scripts/gh.sh, and holds every github-script step to no API call at all).
 *
 * The stand-in answers as GitHub's REST API does: its status codes, its headers (`retry-after`,
 * `x-ratelimit-*`) and its bodies (`{"message", "documentation_url", "status"}`), from GitHub's
 * docs (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api, read 17 Dec
 * 2026) and from its answers to this repository. The pull requests are GitHub's own answer for
 * Release v1.2.24's merge commit and for a commit that is not a release (scripts/fixtures/
 * release-classify, read 17 Dec 2026), trimmed to the fields classify reads.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchWithRetry } from "./fetch-retry";
import { classify, type Pull } from "./release-classify";

// Starts the script as a process, and servers on loopback (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(import.meta.dir, "fixtures", "release-classify");
const REPOSITORY = "CopilotKit/OpenBot";
const RELEASE_SHA = "3675235d132f3f663eb6f918a3c7783613e68ac4";
const OTHER_SHA = "9ac77339d160fc5a83d4d2b91d3b09736e0fc25e";
const released = JSON.parse(
  readFileSync(join(FIXTURES, "pulls-v1.2.24.json"), "utf8"),
) as Pull[];
// The same release PR as merged into its release branch, where every release now merges
// (docs/releasing.md, "Release branches").
const releasedOnBranch = released.map((pull) => ({
  ...pull,
  base: { ref: "release/1.2" },
}));
const notReleased = JSON.parse(
  readFileSync(join(FIXTURES, "pulls-not-release.json"), "utf8"),
) as Pull[];

/** The headers GitHub sends with every REST answer that counts against a token's limit. */
function rateHeaders(remaining = 4999, reset = 1_800_000_000) {
  return {
    "content-type": "application/json; charset=utf-8",
    "x-github-api-version-selected": "2022-11-28",
    "x-github-request-id": "EFED:5461A:5BD051:8F78D0:6B242ED6",
    "x-ratelimit-limit": "5000",
    "x-ratelimit-remaining": String(remaining),
    "x-ratelimit-reset": String(reset),
    "x-ratelimit-resource": "core",
    "x-ratelimit-used": String(5000 - remaining),
  };
}

/** GitHub's error body. */
const error = (status: number, message: string, docs: string) =>
  JSON.stringify({ message, documentation_url: docs, status: String(status) });

const answers = {
  ok: (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: rateHeaders() }),
  serverError: () =>
    new Response(error(500, "Server Error", "https://docs.github.com/rest"), {
      status: 500,
      headers: rateHeaders(),
    }),
  badGateway: () =>
    new Response(error(502, "Server Error", "https://docs.github.com/rest"), {
      status: 502,
      headers: rateHeaders(),
    }),
  notFound: () =>
    new Response(
      error(
        404,
        "Not Found",
        "https://docs.github.com/rest/commits/commits#list-pull-requests-associated-with-a-commit",
      ),
      { status: 404, headers: rateHeaders() },
    ),
  /** A secondary rate limit, as GitHub answers one: 403, `retry-after`, its own words. */
  secondary: (retryAfter: number) =>
    new Response(
      error(
        403,
        "You have exceeded a secondary rate limit. Please wait a few minutes before you try again. If you reach out to GitHub Support for help, please include the request ID EFED:5461A:5BD051:8F78D0:6B242ED6.",
        "https://docs.github.com/free-pro-team@latest/rest/overview/rate-limits-for-the-rest-api#about-secondary-rate-limits",
      ),
      {
        status: 403,
        headers: { ...rateHeaders(4900), "retry-after": String(retryAfter) },
      },
    ),
  /** A 403 that is no rate limit: the token lacks the scope. */
  forbidden: () =>
    new Response(
      error(
        403,
        "Resource not accessible by integration",
        "https://docs.github.com/rest/commits/commits#list-pull-requests-associated-with-a-commit",
      ),
      { status: 403, headers: rateHeaders() },
    ),
};

type Served = { url: string; asked: string[]; stop: () => void };

/** A stand-in on loopback that gives each request the next answer in `script` (the last repeats). */
function standIn(
  script: ((request: Request) => Response | Promise<Response>)[],
): Served {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      asked.push(
        `${request.method} ${url.pathname}${url.search} ${request.headers.get("authorization") ?? "-"}`,
      );
      const next = script[Math.min(asked.length, script.length) - 1];
      if (!next) throw new Error("no answer scripted");
      return next(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    asked,
    stop: () => server.stop(true),
  };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/**
 * Runs scripts/release-classify.ts as Publish release does, against `api`. Not spawnSync: the
 * stand-in answers from this process, which must keep running while the script asks it.
 */
async function runClassify(api: string, sha: string, ref = "refs/heads/main") {
  const dir = mkdtempSync(join(tmpdir(), "release-classify-"));
  try {
    const output = join(dir, "output");
    const run = Bun.spawn(["bun", join(ROOT, "scripts/release-classify.ts")], {
      env: {
        ...process.env,
        GITHUB_API_URL: api,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_SHA: sha,
        GITHUB_REF: ref,
        GITHUB_OUTPUT: output,
        GH_TOKEN: "ghs_stand-in",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    let outputs: Record<string, string> = {};
    try {
      outputs = Object.fromEntries(
        readFileSync(output, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
      );
    } catch {}
    return { code, out, err, outputs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Publish release's classify, through the retry", () => {
  test("GitHub's 500 once, then its answer: the release is classified, not failed", async () => {
    const github = standIn([
      answers.serverError,
      () => answers.ok(releasedOnBranch),
    ]);
    stops.push(github.stop);
    const run = await runClassify(
      github.url,
      RELEASE_SHA,
      "refs/heads/release/1.2",
    );
    expect(run.code).toBe(0);
    expect(run.outputs).toEqual({
      is_release: "true",
      version: "v1.2.24",
      prerelease: "false",
      final_from_candidate: "true",
    });
    // The same request twice, with the run's token, and the retry said in the log.
    expect(github.asked).toEqual([
      `GET /repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls?per_page=100 Bearer ghs_stand-in`,
      `GET /repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls?per_page=100 Bearer ghs_stand-in`,
    ]);
    expect(run.err).toContain("HTTP 500 (try 1 of 5)");
  });

  test("a commit that is not a release says so, as the github-script step did", async () => {
    const github = standIn([() => answers.ok(notReleased)]);
    stops.push(github.stop);
    const run = await runClassify(github.url, OTHER_SHA);
    expect(run.code).toBe(0);
    expect(run.outputs).toEqual({
      is_release: "false",
      version: "",
      prerelease: "false",
      final_from_candidate: "false",
    });
  });

  test("a 404 fails the job at once, on GitHub's own answer", async () => {
    const github = standIn([answers.notFound]);
    stops.push(github.stop);
    const run = await runClassify(github.url, RELEASE_SHA);
    expect(run.code).toBe(1);
    expect(github.asked).toHaveLength(1);
    expect(run.out).toContain("HTTP 404");
    expect(run.outputs).toEqual({});
  });

  test("the decision is the github-script step's, case by case", () => {
    const at = (branch: string, sha = RELEASE_SHA) => ({
      repository: REPOSITORY,
      branch,
      sha,
    });
    const pr = (headRef: string, base: string, more: Partial<Pull> = {}) =>
      [
        {
          ...(released[0] as Pull),
          head: { ref: headRef, repo: { full_name: REPOSITORY } },
          base: { ref: base },
          ...more,
        },
      ] as Pull[];
    // A stable release is published from its release branch, and a release PR merged into main
    // stops the run: nothing is ever released from main.
    expect(classify(releasedOnBranch, at("release/1.2"))).toEqual({
      release: true,
      version: "v1.2.24",
      prerelease: false,
      finalFromCandidate: true,
    });
    expect(classify(released, at("main"))).toEqual({
      release: "refused",
      message:
        "v1.2.24 was merged into main, but it can only be released from release/1.2, never main.",
    });
    expect(classify(notReleased, at("main", OTHER_SHA)).release).toBe(false);
    expect(classify([], at("main")).release).toBe(false);
    // A candidate from its own branch, and the final cut from it.
    expect(
      classify(
        pr("release/publish/v1.3.0-rc.2", "release/1.3"),
        at("release/1.3"),
      ),
    ).toEqual({
      release: true,
      version: "v1.3.0-rc.2",
      prerelease: true,
      finalFromCandidate: false,
    });
    expect(
      classify(pr("release/publish/v1.3.0", "release/1.3"), at("release/1.3")),
    ).toEqual({
      release: true,
      version: "v1.3.0",
      prerelease: false,
      finalFromCandidate: true,
    });
    // A candidate merged into main, or a release into another line's branch, stops the run.
    expect(
      classify(pr("release/publish/v1.3.0-rc.2", "main"), at("main")),
    ).toEqual({
      release: "refused",
      message:
        "v1.3.0-rc.2 was merged into main, but it can only be released from release/1.3, never main.",
    });
    expect(
      classify(pr("release/publish/v1.3.0", "release/1.4"), at("release/1.4")),
    ).toEqual({
      release: "refused",
      message:
        "v1.3.0 was merged into release/1.4, but it can only be released from release/1.3, never main.",
    });
    // Not this release: a fork's branch, no label, merged elsewhere, or as another commit.
    const fork = pr("release/publish/v1.2.24", "main", {
      head: {
        ref: "release/publish/v1.2.24",
        repo: { full_name: "someone/OpenBot" },
      },
    });
    expect(classify(fork, at("main")).release).toBe(false);
    expect(
      classify(
        pr("release/publish/v1.2.24", "main", { labels: [] }),
        at("main"),
      ).release,
    ).toBe(false);
    expect(classify(released, at("release/1.2")).release).toBe(false);
    expect(classify(released, at("main", OTHER_SHA)).release).toBe(false);
    expect(
      classify(
        pr("release/publish/v1.2.24", "main", { merged_at: null }),
        at("main"),
      ).release,
    ).toBe(false);
  });
});

describe("scripts/fetch-retry.ts against GitHub's answers", () => {
  const noWait = async () => {};
  const quiet = () => {};

  test("a 500 then a 200 passes, saying the retry", async () => {
    const github = standIn([answers.serverError, () => answers.ok(released)]);
    stops.push(github.stop);
    const said: string[] = [];
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls?token=secret`,
      {},
      { wait: noWait, log: (line) => said.push(line) },
    );
    expect(response.status).toBe(200);
    expect(github.asked).toHaveLength(2);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(
      `GET ${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls: HTTP 500 (try 1 of 5). Trying again in`,
    );
    // The query, which can carry a signed URL's credentials, stays out of the log.
    expect(said[0]).not.toContain("secret");
  });

  test("a request that times out, then a 200, passes", async () => {
    let first = true;
    const github = standIn([
      async () => {
        // Longer than the try's own limit: the request is given up and asked again.
        if (first) {
          first = false;
          await Bun.sleep(2_000);
        }
        return answers.ok(released);
      },
    ]);
    stops.push(github.stop);
    const said: string[] = [];
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      { wait: noWait, timeoutMs: 300, log: (line) => said.push(line) },
    );
    expect(response.status).toBe(200);
    expect(github.asked).toHaveLength(2);
    expect(said[0]).toContain("(try 1 of 5)");
  });

  test("a connection reset, then a 200, passes", async () => {
    // A server that drops the first connection without a word, as a reset does, then answers.
    let connections = 0;
    const server: Server = createServer((socket) => {
      connections++;
      if (connections === 1) {
        socket.resetAndDestroy();
        return;
      }
      socket.once("data", () => {
        const body = JSON.stringify(released);
        socket.end(
          `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    stops.push(() => server.close());
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const response = await fetchWithRetry(
      `http://127.0.0.1:${port}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      { wait: noWait, log: quiet },
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as Pull[])[0]?.merge_commit_sha).toBe(
      RELEASE_SHA,
    );
    expect(connections).toBe(2);
  });

  test("a 403 secondary rate limit with retry-after waits exactly that long, then passes", async () => {
    const github = standIn([
      () => answers.secondary(37),
      () => answers.ok(released),
    ]);
    stops.push(github.stop);
    const waits: number[] = [];
    const said: string[] = [];
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      {
        wait: async (ms) => {
          waits.push(ms);
        },
        log: (line) => said.push(line),
      },
    );
    expect(response.status).toBe(200);
    expect(waits).toEqual([37_000]);
    expect(said[0]).toContain("HTTP 403, a rate limit");
    expect(said[0]).toContain("Trying again in 37.0s");
  });

  test("a 403 secondary rate limit really waits, on the clock", async () => {
    const github = standIn([
      () => answers.secondary(1),
      () => answers.ok(released),
    ]);
    stops.push(github.stop);
    const started = Date.now();
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      { log: quiet },
    );
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
  });

  test("a 404, and a 403 that is no rate limit, fail at once", async () => {
    for (const answer of [answers.notFound, answers.forbidden]) {
      const github = standIn([answer, () => answers.ok(released)]);
      stops.push(github.stop);
      const said: string[] = [];
      const response = await fetchWithRetry(
        `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
        {},
        { wait: noWait, log: (line) => said.push(line) },
      );
      expect([404, 403]).toContain(response.status);
      expect(github.asked).toHaveLength(1);
      expect(said).toEqual([]);
    }
  });

  test("tries stop at the bound, and the last answer is the caller's", async () => {
    const github = standIn([answers.badGateway]);
    stops.push(github.stop);
    const said: string[] = [];
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      { wait: noWait, tries: 4, log: (line) => said.push(line) },
    );
    expect(response.status).toBe(502);
    expect(((await response.json()) as { message: string }).message).toBe(
      "Server Error",
    );
    expect(github.asked).toHaveLength(4);
    expect(said).toHaveLength(4);
    expect(said[3]).toContain("HTTP 502, 4 times in a row");
  });

  test("a rate limit's waits stop at their cap, and the limit's answer is the caller's", async () => {
    const github = standIn([() => answers.secondary(600)]);
    stops.push(github.stop);
    const waits: number[] = [];
    const response = await fetchWithRetry(
      `${github.url}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      {
        wait: async (ms) => {
          waits.push(ms);
        },
        maxRateLimitWaitMs: 900_000,
        log: quiet,
      },
    );
    expect(response.status).toBe(403);
    // 600 s once fits the 900 s cap; a second 600 s would not.
    expect(waits).toEqual([600_000]);
    expect(github.asked).toHaveLength(2);
  });

  test("a request that never connects throws the last error itself, after its tries", async () => {
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = closed.port;
    closed.stop(true);
    let last: unknown;
    let tries = 0;
    const said: string[] = [];
    const thrown = await fetchWithRetry(
      `http://127.0.0.1:${port}/repos/${REPOSITORY}/commits/${RELEASE_SHA}/pulls`,
      {},
      {
        wait: noWait,
        log: (line) => said.push(line),
        fetcher: async (input, init) => {
          tries++;
          try {
            return await fetch(input, init);
          } catch (error) {
            last = error;
            throw error;
          }
        },
      },
    ).catch((error: unknown) => error);
    expect(tries).toBe(5);
    expect(thrown).toBe(last);
    expect(said).toHaveLength(5);
    expect(said[4]).toContain("5 times in a row");
  });
});
