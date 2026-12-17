/**
 * An answer GitHub cuts short is a blip, ridden out by both retries every CI call to GitHub goes
 * through: scripts/gh.sh (run with the real gh CLI) and fetchWithRetry (scripts/fetch-retry.ts).
 *
 * FOUND ON MAIN, 17 Dec 2026 (the backend's Guards sweep, run 50154794448): `gh api graphql` failed
 * with gh's "unexpected end of JSON input", GitHub having closed the answer before its JSON ended,
 * and gh.sh's words for a blip didn't include it, so the job died on its first try. GitHub's own
 * status page on such cuts (GraphQL, 26 Jul 2026): "Requests that failed generally succeeded when
 * retried".
 *
 * The stand-in answers on loopback as GitHub's servers do: 200 with `content-type:
 * application/json; charset=utf-8` and a body that stops part way (as sent, and with a
 * Content-Length longer than what arrives before the connection closes), GitHub's real 422, and the
 * whole answer. gh reaches it through its local-development host (scripts/github-api-stand-in.ts).
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchWithRetry } from "./fetch-retry";
import { GH } from "./gh";

// Starts the real gh several times, each through gh.sh (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

const dir = mkdtempSync(join(tmpdir(), "cut-short-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const JSON_TYPE = { "content-type": "application/json; charset=utf-8" };
/** One page of open pull requests as GitHub's GraphQL answers the Guards sweep's query. */
const PAGE = JSON.stringify({
  data: {
    rateLimit: { remaining: 4987, resetAt: "2026-12-17T21:00:00Z" },
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: false, endCursor: "Y3Vyc29yOnYyOpHOd2l0aA==" },
        nodes: [{ number: 2817, headRefName: "gh-retry-all", isDraft: true }],
      },
    },
  },
});
/** The same answer, stopped part way, as GitHub's server sent it before it closed. */
const CUT = PAGE.slice(0, 61);
/** GET /repos/{owner}/{repo}/pulls, in the shape REST answers it (a few of its fields). */
const PULLS = JSON.stringify([
  {
    number: 4269,
    state: "open",
    draft: false,
    head: { ref: "gh-retry", sha: "354bf863c575c28f4b0c6867eab1734d2a4f9348" },
  },
]);
const UNPROCESSABLE = JSON.stringify({
  message: "Validation Failed",
  errors: [{ resource: "Label", code: "already_exists", field: "name" }],
  documentation_url:
    "https://docs.github.com/rest/issues/labels#create-a-label",
  status: "422",
});

/** A GitHub that cuts the first `cuts` answers to every path short, then answers whole. */
function github(cuts: number) {
  let asked = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      asked++;
      const path = new URL(request.url).pathname;
      if (path.endsWith("/labels"))
        return new Response(UNPROCESSABLE, { status: 422, headers: JSON_TYPE });
      const body = path.endsWith("/graphql") ? PAGE : PULLS;
      return new Response(asked <= cuts ? body.slice(0, 61) : body, {
        headers: JSON_TYPE,
      });
    },
  });
  const proxy = `http://127.0.0.1:${server.port}`;
  return {
    url: proxy,
    asked: () => asked,
    stop: () => server.stop(true),
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      GH_HOST: "github.localhost",
      GH_TOKEN: "stand-in-token",
      GH_CONFIG_DIR: join(dir, "gh"),
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      NO_PROXY: "",
      no_proxy: "",
      RUNNER_TEMP: mkdtempSync(join(dir, "runner-")),
      GH_FIRST_DELAY: "0",
    },
  };
}

/** A GitHub whose every answer promises more than it sends, then closes the connection. */
function closesEarly(cuts: number) {
  let asked = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        asked++;
        const body = asked <= cuts ? CUT : PAGE;
        socket.write(
          `HTTP/1.1 200 OK\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(PAGE)}\r\nconnection: close\r\n\r\n${body}`,
        );
        socket.end();
      },
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    asked: () => asked,
    stop: () => server.stop(true),
  };
}

const QUERY =
  'query=query { repository(owner: "CopilotKit", name: "openbot-backend") { pullRequests(first: 50) { nodes { number } } } }';

/** gh.sh as a step runs it: a process of its own (the stand-in answers in this one, so not sync). */
async function ghSh(env: Record<string, string>, ...args: string[]) {
  const run = Bun.spawn([...GH, ...args], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  return { code, out, err };
}

describe.skipIf(!Bun.which("gh"))("scripts/gh.sh, with the real gh", () => {
  test("a GraphQL answer cut short (gh: unexpected end of JSON input) is tried again, and the whole one passes", async () => {
    const stand = github(1);
    try {
      const run = await ghSh(stand.env, "api", "graphql", "-f", QUERY);
      expect(run.code).toBe(0);
      expect(JSON.parse(run.out)).toEqual(JSON.parse(PAGE));
      expect(stand.asked()).toBe(2);
      // gh's own words for the cut, said as a retry in the job's log.
      expect(run.err).toContain("unexpected end of JSON input");
      expect(run.err).toContain("try 1 of 4");
    } finally {
      stand.stop();
    }
  });

  test("a REST answer cut short, which gh prints as it came, is tried again too", async () => {
    const stand = github(2);
    try {
      const run = await ghSh(
        stand.env,
        "api",
        "repos/CopilotKit/OpenBot/pulls?state=open",
      );
      expect(run.code).toBe(0);
      expect(JSON.parse(run.out)).toEqual(JSON.parse(PULLS));
      expect(stand.asked()).toBe(3);
    } finally {
      stand.stop();
    }
  });

  test("cut short on every try, it stops at its tries and fails, naming the cut", async () => {
    const stand = github(99);
    try {
      const graphql = await ghSh(stand.env, "api", "graphql", "-f", QUERY);
      expect(graphql.code).not.toBe(0);
      expect(stand.asked()).toBe(4);
      expect(graphql.err).toContain("unexpected end of JSON input");
      const rest = await ghSh(
        stand.env,
        "api",
        "repos/CopilotKit/OpenBot/pulls",
      );
      expect(rest.code).not.toBe(0);
      expect(stand.asked()).toBe(8);
      expect(rest.err).toContain("ended before its JSON did");
    } finally {
      stand.stop();
    }
  });

  test("GitHub's 422 is a real refusal: one request, and gh's own failure", async () => {
    const stand = github(0);
    try {
      const run = await ghSh(
        stand.env,
        "api",
        "-X",
        "POST",
        "repos/CopilotKit/OpenBot/labels",
        "-f",
        "name=bug",
      );
      expect(run.code).toBe(1);
      expect(stand.asked()).toBe(1);
      expect(run.err).toContain("HTTP 422");
    } finally {
      stand.stop();
    }
  });
});

describe("fetchWithRetry", () => {
  const noWait = async () => {};
  const quiet = () => {};

  test("an answer whose JSON is cut short is tried again, and the caller reads the whole one", async () => {
    const stand = github(1);
    try {
      const response = await fetchWithRetry(
        `${stand.url}/graphql`,
        { method: "POST", body: "{}" },
        { wait: noWait, log: quiet },
      );
      expect(await response.json()).toEqual(JSON.parse(PAGE));
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(stand.asked()).toBe(2);
    } finally {
      stand.stop();
    }
  });

  test("a connection GitHub closes before the body it promised is tried again", async () => {
    const stand = closesEarly(2);
    try {
      const said: string[] = [];
      const response = await fetchWithRetry(
        `${stand.url}/graphql`,
        {},
        { wait: noWait, log: (line) => said.push(line) },
      );
      expect(await response.json()).toEqual(JSON.parse(PAGE));
      expect(stand.asked()).toBe(3);
      expect(said).toHaveLength(2);
    } finally {
      stand.stop();
    }
  });

  test("cut short on every try, it stops at its tries with an error that says so", async () => {
    const stand = github(99);
    try {
      await expect(
        fetchWithRetry(
          `${stand.url}/graphql`,
          {},
          { wait: noWait, log: quiet },
        ),
      ).rejects.toThrow(/cut short 5 times in a row/);
      expect(stand.asked()).toBe(5);
    } finally {
      stand.stop();
    }
  });

  test("GitHub's 422 is returned at once for the caller to judge, its body whole", async () => {
    const stand = github(0);
    try {
      const response = await fetchWithRetry(
        `${stand.url}/repos/CopilotKit/OpenBot/labels`,
        { method: "POST", body: '{"name":"bug"}' },
        { wait: noWait, log: quiet },
      );
      expect(response.status).toBe(422);
      expect(((await response.json()) as { message: string }).message).toBe(
        "Validation Failed",
      );
      expect(stand.asked()).toBe(1);
    } finally {
      stand.stop();
    }
  });
});
