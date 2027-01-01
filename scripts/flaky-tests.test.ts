import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BROKEN_AFTER,
  fetchQuarantine,
  marked,
  notices,
  parseBunOutput,
  parseNote,
  RELEASE_AFTER,
  readableBunEnv,
} from "./flaky-tests";
import {
  GitHub,
  type Issue,
  RESERVE_PERCENT,
  MAX_REQUESTS,
  ownerOf,
  plan,
  type RunNotes,
  readState,
  renderBody,
  type State,
  WRITES_PER_REQUEST,
  watchRun,
} from "./flaky-tests-watch";
import { FLAKY_JOBS, flakyWatched, type SweptRun } from "./ci-sweep";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (10,506 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(55_000);

/**
 * Flaky tests set aside (scripts/flaky-tests.ts, scripts/flaky-tests-watch.ts), through real
 * `bun test` runs of the files in scripts/flaky-tests.fixtures, wrapped as CI wraps its test steps,
 * and the quarantine read from an issues endpoint that answers as GitHub's does.
 */

const ROOT = join(import.meta.dir, "..");
const FIXTURES = "scripts/flaky-tests.fixtures";
const REPOSITORY = "CopilotKit/OpenBot";

/** The open flaky-test issues the fake GitHub holds. */
let openIssues: { number: number; title: string; body: string }[] = [];

/**
 * An issue the watch opened from a recorded fail-then-pass: its body carries the state block.
 * `state` adds to it or changes it.
 */
const watched = (number: number, name: string, state: Partial<State> = {}) => ({
  number,
  title: `Flaky test: ${name}`,
  body: renderBody({
    v: 1,
    file: "scripts/flaky-tests.fixtures/broken.fixture.ts",
    owner: "someone",
    review: "2026-12-18",
    since: "2026-12-04",
    streak: 0,
    failures: 1,
    runs: [1],
    ...state,
  }),
});

/** An issue from before the watch, as ci-watch.ts writes them: no state block. */
const older = (number: number, name: string) => ({
  number,
  title: `Flaky test: ${name}`,
  body: "A test that failed and then passed on the same commit, with no change to the code. Each comment below is one time it happened, with the run and the job. Fix the cause and close this; it reopens if the test fails that way again.\n\nFailed in [tests (shard 2 of 5)](https://github.com/CopilotKit/OpenBot/actions/runs/1/job/2), then passed.",
});
let server: ReturnType<typeof Bun.serve>;
let summaryDir: string;
/** Every request the fake GitHub was sent. */
let requests = 0;
/** When set, the fake answers as GitHub does once the token's hour is spent. */
let rateLimited = false;
/** When set, the fake refuses this page of the issues: the token's hour ran out while paging. */
let failPage: number | undefined;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests += 1;
      if (rateLimited) {
        // GitHub's answer to a token past its primary rate limit.
        return Response.json(
          {
            message:
              "API rate limit exceeded for installation. If you reach out to GitHub Support for help, please include the request ID.",
            documentation_url:
              "https://docs.github.com/rest/overview/resources-in-the-rest-api#rate-limiting",
            status: "403",
          },
          {
            status: 403,
            headers: {
              "x-ratelimit-limit": "1000",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-used": "1000",
              "x-ratelimit-resource": "core",
            },
          },
        );
      }
      const url = new URL(request.url);
      if (
        url.pathname !== `/repos/${REPOSITORY}/issues` ||
        url.searchParams.get("labels") !== "flaky-test" ||
        url.searchParams.get("state") !== "open" ||
        request.headers.get("authorization") !== "Bearer test-token"
      ) {
        return new Response("Not Found", { status: 404 });
      }
      // The issues API's shape: issues newest first, pull requests among them, in pages of
      // `per_page` (30 when not given, at most 100), and a Link header to the next page
      // (docs.github.com, "Using pagination in the REST API").
      const all = [
        ...openIssues.map((issue) => ({
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: "open",
          html_url: `https://github.com/${REPOSITORY}/issues/${issue.number}`,
          labels: [{ name: "flaky-test" }],
        })),
        {
          number: 9999,
          title: "Flaky test: a pull request, not an issue",
          state: "open",
          html_url: `https://github.com/${REPOSITORY}/pull/9999`,
          pull_request: { url: "https://api.github.com/..." },
        },
      ];
      const perPage = Math.min(
        Number(url.searchParams.get("per_page") ?? 30),
        100,
      );
      const page = Number(url.searchParams.get("page") ?? 1);
      if (failPage === page)
        return Response.json(
          { message: "API rate limit exceeded for installation." },
          {
            status: 403,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-limit": "1000",
            },
          },
        );
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      return Response.json(all.slice((page - 1) * perPage, page * perPage), {
        headers:
          page * perPage < all.length
            ? { link: `<${next.href}>; rel="next"` }
            : {},
      });
    },
  });
  summaryDir = mkdtempSync(join(tmpdir(), "flaky-tests-"));
});

afterAll(() => {
  server.stop(true);
  rmSync(summaryDir, { recursive: true, force: true });
});

/** A child's environment: none of the runner's own GitHub settings, unless a test gives them. */
function childEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = {
    ...readableBunEnv(),
    GITHUB_API_URL: `http://127.0.0.1:${server.port}`,
    ...extra,
  };
  for (const name of [
    "GITHUB_ACTIONS",
    "GITHUB_REPOSITORY",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "FLAKY_TESTS_QUARANTINE",
    "RUNNER_TEMP",
    "GITHUB_STEP_SUMMARY",
  ]) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}

/**
 * CI's test job: the flaky-tests-quarantine step (`bun scripts/flaky-tests.ts quarantine <file>`,
 * with the job's token) when `quarantine`, then the wrapped step
 * (`bun scripts/flaky-tests.ts run -- bun test --retry=1 <files>`), which holds no token unless
 * `tokenInStep` puts one there.
 */
async function wrapped(
  files: string[],
  quarantine: boolean,
  tokenInStep = false,
) {
  const summary = join(summaryDir, `${crypto.randomUUID()}.md`);
  const list = join(summaryDir, `${crypto.randomUUID()}.json`);
  if (quarantine) {
    // Not spawnSync: the fake GitHub answers from this process's event loop.
    const read = Bun.spawn(
      ["bun", "scripts/flaky-tests.ts", "quarantine", list],
      {
        cwd: ROOT,
        env: childEnv({
          GITHUB_REPOSITORY: REPOSITORY,
          GH_TOKEN: "test-token",
        }),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const said = await new Response(read.stdout).text();
    expect(await read.exited).toBe(0);
    expect(said).not.toContain("could not read");
  }
  const env = childEnv({
    GITHUB_STEP_SUMMARY: summary,
    ...(quarantine ? { FLAKY_TESTS_QUARANTINE: list } : {}),
    ...(tokenInStep
      ? { GITHUB_REPOSITORY: REPOSITORY, GH_TOKEN: "test-token" }
      : {}),
  });
  const proc = Bun.spawn(
    [
      "bun",
      "scripts/flaky-tests.ts",
      "run",
      "--",
      "bun",
      "test",
      "--retry=1",
      ...files.map((file) => `./${FIXTURES}/${file}`),
    ],
    { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;
  let written = "";
  try {
    written = readFileSync(summary, "utf8");
  } catch {}
  return { exitCode, stdout, stderr, summary: written };
}

/** The note lines a step's `::notice title=Flaky tests::` commands carry, as GitHub stores them. */
function notesIn(stdout: string) {
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("::notice title=Flaky tests::"))
    .flatMap((line) =>
      parseNote(
        decodeURIComponent(
          line
            .slice("::notice title=Flaky tests::".length)
            .replaceAll("%0D", "\r"),
        ),
      ),
    );
}

describe("a CI test step wrapped by scripts/flaky-tests.ts", () => {
  test("a test that fails and then passes on its retry passes the run, and is named as flaky", async () => {
    const run = await wrapped(["flaky.fixture.ts"], false);
    expect(run.exitCode).toBe(0);
    expect(notesIn(run.stdout)).toEqual([
      {
        outcome: "flaky",
        name: "a flaky group > fails once, then passes",
        file: `${FIXTURES}/flaky.fixture.ts`,
      },
    ]);
    // Without a token nothing is set aside, and the step says so.
    expect(run.stdout).toContain("could not read the tests set aside");
    expect(run.summary).toContain(
      "Failed, then passed on its retry: a flaky group > fails once, then passes",
    );
  }, 60_000);

  test("a test that fails every time still fails the run", async () => {
    const run = await wrapped(["broken.fixture.ts"], false);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("(fail) a broken test > fails every time");
    expect(run.stdout).toContain("1 failing test(s) are not set aside");
  }, 60_000);

  test("a test set aside that fails does not fail the run; one that passes is counted", async () => {
    openIssues = [
      watched(101, "a broken test > fails every time"),
      watched(102, "a flaky group > passes every time"),
    ];
    const run = await wrapped(["broken.fixture.ts", "flaky.fixture.ts"], true);
    expect(run.exitCode).toBe(0);
    expect(notesIn(run.stdout)).toEqual([
      {
        outcome: "quarantined-failed",
        name: "a broken test > fails every time",
        file: `${FIXTURES}/broken.fixture.ts`,
      },
      {
        outcome: "flaky",
        name: "a flaky group > fails once, then passes",
        file: `${FIXTURES}/flaky.fixture.ts`,
      },
      {
        outcome: "quarantined-passed",
        name: "a flaky group > passes every time",
        file: `${FIXTURES}/flaky.fixture.ts`,
      },
    ]);
    expect(run.stdout).toContain(
      "every test that failed is set aside, so the run passes",
    );
    // Every test set aside is listed in the run's summary, the pull request's issue left out.
    expect(run.summary).toContain("2 tests set aside");
    expect(run.summary).toContain(
      `[#101](https://github.com/${REPOSITORY}/issues/101) a broken test > fails every time`,
    );
    expect(run.summary).not.toContain("#9999");
  }, 60_000);

  test("a failure bun cannot tie to a test still fails the run, though the test that failed is set aside", async () => {
    openIssues = [watched(101, "a broken test > fails every time")];
    const run = await wrapped(
      ["broken.fixture.ts", "load-error.fixture.ts"],
      true,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("error(s) outside a test");
  }, 60_000);

  test("a teardown that runs out of time after every test in its file passed is named, and does not fail the run", async () => {
    // CI run 48636293759: move-to-cloud-settings.test.tsx's afterAll closing WebKit ran past its
    // 5 s on a loaded runner, every test in it having passed, and failed the job.
    const run = await wrapped(["teardown-slow.fixture.ts"], false);
    expect(run.exitCode).toBe(0);
    expect(notesIn(run.stdout)).toEqual([
      {
        outcome: "teardown",
        name: `teardown of ${FIXTURES}/teardown-slow.fixture.ts`,
        file: `${FIXTURES}/teardown-slow.fixture.ts`,
      },
    ]);
  }, 60_000);

  test("a setup that runs out of time, or a teardown beside a failing test, still fails the run", async () => {
    const setup = await wrapped(["setup-slow.fixture.ts"], false);
    expect(setup.exitCode).toBe(1);
    const failing = await wrapped(
      ["teardown-slow.fixture.ts", "broken.fixture.ts"],
      false,
    );
    expect(failing.exitCode).toBe(1);
    expect(failing.stdout).toContain("1 failing test(s) are not set aside");
  }, 60_000);

  test("an issue from before the watch, without its mark, sets nothing aside; one the watch marked does", async () => {
    // The open "Flaky test:" issues ci-watch.ts filed before this keep blocking.
    openIssues = [older(101, "a broken test > fails every time")];
    const old = await wrapped(["broken.fixture.ts"], true);
    expect(old.exitCode).toBe(1);
    expect(old.stdout).toContain("Flaky tests: 0 set aside");
    expect(old.stdout).toContain("1 failing test(s) are not set aside");
    expect(notesIn(old.stdout)).toEqual([]);

    // The same issue once the watch took it on from a recorded fail-then-pass.
    openIssues = [watched(101, "a broken test > fails every time")];
    const taken = await wrapped(["broken.fixture.ts"], true);
    expect(taken.exitCode).toBe(0);
    expect(notesIn(taken.stdout)).toEqual([
      {
        outcome: "quarantined-failed",
        name: "a broken test > fails every time",
        file: `${FIXTURES}/broken.fixture.ts`,
      },
    ]);
  }, 60_000);
});

/**
 * A LIST THAT SHRANK WITH NO WORD SAID, AND A TEST THAT NEVER PASSED. The list read only the first
 * page of 100 open issues, newest first, so new ones pushed marked ones off it; and a test whose
 * issue was open stayed set aside though it failed every attempt of every run.
 */
describe("what the list may excuse", () => {
  /** A hundred and twenty open issues the watch did not mark, newest first. */
  const unmarked = Array.from({ length: 120 }, (_, i) =>
    older(5000 - i, `something ci-watch.ts filed ${i}`),
  );
  const env = () => ({
    GITHUB_REPOSITORY: REPOSITORY,
    GH_TOKEN: "test-token",
    GITHUB_API_URL: `http://127.0.0.1:${server.port}`,
  });

  test("every page of the open issues is read, and a page that can't be read leaves no shorter list", async () => {
    openIssues = [
      ...unmarked,
      watched(101, "a broken test > fails every time"),
    ];
    const before = requests;
    const read = await fetchQuarantine(env());
    expect(requests - before).toBe(2);
    expect([...read.tests.keys()]).toEqual([
      "a broken test > fails every time",
    ]);
    // The second page refused: nothing set aside, and said, never the first page alone.
    failPage = 2;
    try {
      const cut = await fetchQuarantine(env());
      expect(cut.tests.size).toBe(0);
      expect(cut.error).toContain("page 2");
    } finally {
      failPage = undefined;
    }
    // Through the real steps: the test past the first hundred is set aside.
    const run = await wrapped(["broken.fixture.ts"], true);
    expect(run.exitCode).toBe(0);
  });

  test(`a test set aside that passes no attempt in ${BROKEN_AFTER} runs is broken, not flaky: it counts`, async () => {
    const name = "a broken test > fails every time";
    openIssues = [watched(101, name, { dry: BROKEN_AFTER - 2 })];
    expect((await wrapped(["broken.fixture.ts"], true)).exitCode).toBe(0);

    openIssues = [watched(101, name, { dry: BROKEN_AFTER - 1 })];
    const tenth = await wrapped(["broken.fixture.ts"], true);
    expect(tenth.exitCode).toBe(1);
    expect(tenth.stdout).toContain("broken, not flaky");

    openIssues = [watched(101, name, { dry: BROKEN_AFTER + 30 })];
    const past = await wrapped(["broken.fixture.ts"], true);
    expect(past.exitCode).toBe(1);
    expect(past.stdout).toContain("broken, not flaky, so not set aside");

    // An issue from before `dry` was kept, whose last run failed every attempt (a test that fails
    // about one run in ten): that run is all that is known, so it counts as one, still set aside.
    openIssues = [
      watched(101, name, {
        streak: 0,
        failures: 9,
        last: {
          run: 9,
          url: "https://example.invalid",
          outcome: "quarantined-failed",
        },
      }),
    ];
    expect((await wrapped(["broken.fixture.ts"], true)).exitCode).toBe(0);
  });
});

describe("the token stays out of the test steps", () => {
  test("a test step never asks GitHub, even with a token in its environment", async () => {
    // Regression, 5 December: the steps held GH_TOKEN, the tests they ran inherited it, and
    // scripts/ci-run-tests.test.ts's run of ci-run-tests.ts asked GitHub through the suite's
    // closed network until its tests timed out. A test step only reads the job's list.
    openIssues = [watched(101, "a broken test > fails every time")];
    const before = requests;
    const run = await wrapped(["broken.fixture.ts"], false, true);
    expect(requests - before).toBe(0);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("no list of them was written");
  }, 60_000);

  test("ci.yml: every job that runs tests reads the list first, and no step that runs tests holds a token", () => {
    // Regression, 5 December: a token in the test shard's step also broke the upstream upgrade,
    // which runs that job's `run` steps itself and refuses a value it cannot read
    // (scripts/integrate-upstream.ts, ciChecks).
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          needs?: string | string[];
          steps?: {
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
            env?: Record<string, unknown>;
          }[];
        }
      >;
    };
    const runsTests = /flaky-tests\.ts run|bun run test:ci|ci-run-tests\.ts/;
    const jobs = Object.entries(workflow.jobs).filter(([, job]) =>
      (job.steps ?? []).some((step) => runsTests.test(step.run ?? "")),
    );
    // Regression, 5 December: each test job read the issues itself, a request a job, and with the
    // watch the repository's token ran out. `changes` reads them once a run, for every job.
    // The read is the shared flaky-tests-list action (scripts/flaky-tests.ts quarantine).
    const reads = Object.entries(workflow.jobs).filter(([, job]) =>
      (job.steps ?? []).some(
        (step) =>
          /flaky-tests\.ts quarantine/.test(step.run ?? "") ||
          step.uses === "$/.github/actions/flaky-tests-list",
      ),
    );
    expect(reads.map(([id]) => id)).toEqual(["changes"]);
    // And uploads it as the artifact each test job downloads.
    expect(
      (workflow.jobs.changes?.steps ?? []).find(
        (step) => step.uses === "$/.github/actions/flaky-tests-list",
      )?.with?.artifact,
    ).toBe("flaky-tests-quarantine");
    expect(jobs.map(([id]) => id).sort()).toEqual([
      "api",
      "app-browser",
      "app-browser-desktop",
      "app-browser-soak",
      "app-browser-webkit",
      "changed-tests",
      "python-harness",
      "python-harness-compose",
      "startup",
      "test",
    ]);
    for (const [id, job] of jobs) {
      const steps = job.steps ?? [];
      const list = steps.findIndex(
        (step) => step.uses === "$/.github/actions/flaky-tests-quarantine",
      );
      const first = steps.findIndex((step) => runsTests.test(step.run ?? ""));
      expect({
        id,
        listFirst: list >= 0 && list < first,
        // A file in the run's artifact that `changes` uploads, never the list through an input
        // (scripts/ci-generated-lists.test.ts).
        from: steps[list]?.with?.artifact,
        needs: [job.needs ?? []].flat().includes("changes"),
      }).toEqual({
        id,
        listFirst: true,
        from: "flaky-tests-quarantine",
        needs: true,
      });
      for (const step of steps) {
        if (!runsTests.test(step.run ?? "")) continue;
        const tokens = Object.entries(step.env ?? {})
          .filter(([, value]) => String(value).includes("token"))
          .map(([name]) => name);
        expect({ id, tokens }).toEqual({ id, tokens: [] });
      }
    }
  });

  test("every workflow: a job that runs tests under scripts/flaky-tests.ts writes the list before its first test step", () => {
    // Regression, 12 December: the nightly shuffled run (.github/workflows/shuffled-tests.yml) ran
    // the suite as CI's shards do, but without the flaky-tests-quarantine step, so every shard said
    // "no list of them was written" and a test set aside failed it. The check above reads ci.yml
    // only; this one reads every workflow, so a new one that runs tests cannot leave the list out.
    // Every one of them, with no exceptions (12 December: the nightly date-bomb legs and the
    // release's changed tests were the last two without it). The list is written by the shared
    // action, from a job this one needs that read it with .github/actions/flaky-tests-list, or by a
    // step that reads it and writes the same file itself.
    type Step = {
      id?: string;
      uses?: string;
      run?: string;
      with?: Record<string, unknown>;
    };
    type Job = {
      needs?: string | string[];
      outputs?: Record<string, string>;
      steps?: Step[];
    };
    const runsTests = /flaky-tests\.ts run|bun run test:ci|ci-run-tests\.ts/;
    const QUARANTINE = /\/\.github\/actions\/flaky-tests-quarantine(@|$)/;
    const LIST_READ = /\/\.github\/actions\/flaky-tests-list(@|$)/;
    // Or reads it with the list action in the job itself, which writes the same file (a workflow of
    // one job, such as guards.yml).
    const writesItself = (step: Step) =>
      /flaky-tests\.ts quarantine "?\$list"?/.test(step.run ?? "") ||
      LIST_READ.test(step.uses ?? "");
    /** Whether `artifact` is uploaded by a job `job` needs, which read the list with flaky-tests-list. */
    const readByANeededJob = (
      jobs: Record<string, Job>,
      job: Job,
      artifact: unknown,
    ) =>
      typeof artifact === "string" &&
      artifact !== "" &&
      [job.needs ?? []]
        .flat()
        .some((needed) =>
          (jobs[needed]?.steps ?? []).some(
            (read) =>
              LIST_READ.test(read.uses ?? "") &&
              read.with?.artifact === artifact,
          ),
        );
    // ci-reads: .github/workflows/**
    const workflows = join(ROOT, ".github/workflows");
    const missing: string[] = [];
    for (const file of readdirSync(workflows).filter((name) =>
      /\.ya?ml$/.test(name),
    )) {
      const jobs =
        (
          Bun.YAML.parse(readFileSync(join(workflows, file), "utf8")) as {
            jobs?: Record<string, Job>;
          }
        ).jobs ?? {};
      for (const [id, job] of Object.entries(jobs)) {
        const steps = job.steps ?? [];
        const first = steps.findIndex((step) => runsTests.test(step.run ?? ""));
        if (first < 0) continue;
        const written = steps
          .slice(0, first)
          .some(
            (step) =>
              writesItself(step) ||
              (QUARANTINE.test(step.uses ?? "") &&
                readByANeededJob(jobs, job, step.with?.artifact)),
          );
        if (!written) missing.push(`${file}: ${id}`);
      }
    }
    expect(missing.sort()).toEqual([]);
  });
});

test("the sweep reads the notes of every job that runs tests, and of no other, after a push's run only", () => {
  // Reading every job's annotations took the backend's first sweep past its time; the sweep reads
  // only the jobs FLAKY_JOBS names, so it must name each one a note can come from. A pull request's
  // run is never read: its own change may be what fails.
  const jobs = FLAKY_JOBS;
  const push = { event: "push" } as SweptRun;
  expect(flakyWatched(push)).toBe(true);
  for (const event of ["pull_request", "merge_group", "schedule"])
    expect(flakyWatched({ ...push, event })).toBe(false);
  const ci = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as { jobs: Record<string, { name?: string; steps?: { run?: string }[] }> };
  const runsTests = /flaky-tests\.ts run|bun run test:ci|ci-run-tests\.ts/;
  for (const [id, job] of Object.entries(ci.jobs)) {
    const named = jobs.test(job.name ?? id);
    const tests = (job.steps ?? []).some((step) =>
      runsTests.test(step.run ?? ""),
    );
    expect({ id, named }).toEqual({ id, named: tests });
  }
});

describe("the repository's token is shared: a rate limit never fails CI", () => {
  test("a read of the tests set aside that GitHub refuses for its rate limit sets nothing aside, warns, and the step passes", async () => {
    // Regression, 5 December: the token's hour ran out and held up a deploy. The read must cost one
    // request, and a refusal must cost the test steps nothing.
    openIssues = [watched(101, "a flaky group > passes every time")];
    rateLimited = true;
    try {
      const list = join(summaryDir, `${crypto.randomUUID()}.json`);
      const before = requests;
      const read = Bun.spawn(
        ["bun", "scripts/flaky-tests.ts", "quarantine", list],
        {
          cwd: ROOT,
          env: childEnv({
            GITHUB_REPOSITORY: REPOSITORY,
            GH_TOKEN: "test-token",
          }),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const said = await new Response(read.stdout).text();
      expect(await read.exited).toBe(0);
      // .github/api-budgets.json prices CI's run with it (scripts/api-spend.test.ts).
      const budgets = JSON.parse(
        readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
      ) as Record<string, { rest: number }>;
      expect(requests - before).toBe(1);
      expect(budgets["flaky-tests list per run"]?.rest).toBe(1);
      expect(said).toContain("::warning title=Tests set aside::");
      expect(said).toContain("HTTP 403 (rate limit)");
      expect(JSON.parse(readFileSync(list, "utf8"))).toEqual({
        tests: {},
        error:
          "GitHub answered HTTP 403 (rate limit) for page 1 of the open flaky-test issues",
      });
      // The test step, with that list: nothing set aside, and a run that passes still passes.
      const run = await wrapped(["flaky.fixture.ts"], false);
      expect(run.exitCode).toBe(0);
    } finally {
      rateLimited = false;
    }
  }, 60_000);

  // 11 Dec 2026: a spent hour made every run's read fail, which set nothing aside, so every known
  // flaky test failed its run again and was re-run, spending more. With the last good read kept
  // (the Actions cache, .github/actions/flaky-tests-list), a refused read sets aside what it did.
  test("a refused read sets aside what the last good read did, in one request, and keeps that copy", async () => {
    openIssues = [watched(101, "a flaky group > passes every time")];
    const last = join(summaryDir, `${crypto.randomUUID()}-last.json`);
    const read = async () => {
      const list = join(summaryDir, `${crypto.randomUUID()}.json`);
      const child = Bun.spawn(
        ["bun", "scripts/flaky-tests.ts", "quarantine", list, "--last", last],
        {
          cwd: ROOT,
          env: childEnv({
            GITHUB_REPOSITORY: REPOSITORY,
            GH_TOKEN: "test-token",
          }),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const said = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      return { said, file: JSON.parse(readFileSync(list, "utf8")) };
    };
    const good = await read();
    expect(Object.keys(good.file.tests)).toHaveLength(1);
    expect(JSON.parse(readFileSync(last, "utf8"))).toEqual(good.file);
    rateLimited = true;
    try {
      const before = requests;
      const refused = await read();
      expect(requests - before).toBe(1);
      expect(refused.file.tests).toEqual(good.file.tests);
      expect(refused.file.error).toBeUndefined();
      expect(refused.file.stale).toBe(
        "GitHub answered HTTP 403 (rate limit) for page 1 of the open flaky-test issues",
      );
      expect(refused.said).toContain("the last good read's 1 are set aside");
      // The kept copy is still the good read, not the refusal.
      expect(JSON.parse(readFileSync(last, "utf8"))).toEqual(good.file);
    } finally {
      rateLimited = false;
    }
  }, 60_000);
});

describe("the watch of one finished run makes a bounded number of requests", () => {
  /** A fake GitHub for one run of CI: its jobs, their notes, the issues, and every write. */
  const FAKE_REPOSITORY = "CopilotKit/OpenBot";
  let fake: ReturnType<typeof Bun.serve>;
  let calls: string[] = [];
  let graphqlWrites: string[] = [];
  /** The tests set aside that passed, named in each job's note. */
  let testsPerNote = 1;
  const testName = (job: number, k: number) =>
    k === 0 ? `test ${job}` : `test ${job}.${k}`;
  let jobs = 0;
  let notes = 0;
  let warnings = false;
  let remaining = 4000;

  beforeAll(() => {
    fake = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        calls.push(`${request.method} ${url.pathname}`);
        // As GitHub sends them on every answer (a token with 5,000 an hour).
        const headers = {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": String(remaining),
          "x-ratelimit-resource": "core",
        };
        if (remaining === 0) {
          return Response.json(
            { message: "API rate limit exceeded for installation." },
            { status: 403, headers },
          );
        }
        const path = url.pathname.replace(`/repos/${FAKE_REPOSITORY}`, "");
        if (path === "/check-suites/7/check-runs") {
          // The check runs API's shape: a page of a run's jobs, a hundred at most.
          const page = Number(url.searchParams.get("page") ?? 1);
          // Every third job runs tests; each job that ran a test set aside carries the note, and
          // when `warnings`, every job carries a warning of its own as well.
          const all = Array.from({ length: jobs }, (_, index) => ({
            id: 1000 + index,
            name:
              index % 3 === 0
                ? `tests (shard ${index} of ${jobs})`
                : `component dockerfile (agent-${index})`,
            output: {
              annotations_count:
                (index % 3 === 0 && index < notes * 3 ? 1 : 0) +
                (warnings ? 1 : 0),
            },
          }));
          return Response.json(
            {
              total_count: all.length,
              check_runs: all.slice((page - 1) * 100, page * 100),
            },
            { headers },
          );
        }
        const annotations = /^\/check-runs\/(\d+)\/annotations$/.exec(path);
        if (annotations) {
          const id = Number(annotations[1]);
          return Response.json(
            [
              {
                title: "Node.js 20 is deprecated",
                annotation_level: "warning",
                message: "…",
              },
              ...(id - 1000 < notes * 3
                ? [
                    {
                      title: "Flaky tests",
                      annotation_level: "notice",
                      // A job's note names each of its tests set aside that passed, a line each.
                      message: Array.from(
                        { length: testsPerNote },
                        (_, k) =>
                          `Set aside, passed: ${testName(id, k)} (in app/tests/t${id}.test.tsx)`,
                      ).join("\n"),
                    },
                  ]
                : []),
            ],
            { headers },
          );
        }
        if (url.pathname === "/graphql" && request.method === "POST") {
          // GraphQL's shape: aliased mutations, each answered under its alias, in GraphQL's own
          // hour. Each issue write is kept, so a test can count them.
          const { query, variables } = (await request.json()) as {
            query: string;
            variables: Record<string, string>;
          };
          const data: Record<string, unknown> = {};
          for (const [, alias, mutation] of query.matchAll(
            /\b([uc]\d+): (updateIssue|addComment)\(/g,
          )) {
            graphqlWrites.push(
              `${mutation} ${variables[`id${alias?.slice(1)}`]}`,
            );
            data[alias as string] =
              mutation === "updateIssue"
                ? { issue: { number: 1 } }
                : { clientMutationId: null };
          }
          return Response.json(
            { data },
            { headers: { ...headers, "x-ratelimit-resource": "graphql" } },
          );
        }
        if (path === "/issues" && request.method === "GET") {
          // The issues API's shape: open or closed as asked, in pages of `per_page` (30 when not
          // given, at most 100), with a Link header to the next page.
          const all = Array.from({ length: notes * testsPerNote }, (_, at) => ({
            number: 10 + at,
            node_id: `I_${10 + at}`,
            title: `Flaky test: ${testName(1000 + Math.floor(at / testsPerNote) * 3, at % testsPerNote)}`,
            state: "open",
            created_at: "2026-12-01T00:00:00Z",
            body: renderBody({
              v: 1,
              review: "2026-12-30",
              since: "2026-12-01",
              streak: 1,
              failures: 1,
              runs: [1],
            }),
          })).filter(
            (issue) =>
              (url.searchParams.get("state") ?? "open") === "all" ||
              issue.state === (url.searchParams.get("state") ?? "open"),
          );
          const perPage = Math.min(
            Number(url.searchParams.get("per_page") ?? 30),
            100,
          );
          const page = Number(url.searchParams.get("page") ?? 1);
          const next = new URL(url);
          next.searchParams.set("page", String(page + 1));
          return Response.json(
            all.slice((page - 1) * perPage, page * perPage),
            {
              headers: {
                ...headers,
                ...(page * perPage < all.length
                  ? { link: `<${next.href}>; rel="next"` }
                  : {}),
              },
            },
          );
        }
        if (/^\/issues\/\d+(\/comments)?$/.test(path)) {
          return Response.json({ number: 1 }, { headers });
        }
        return Response.json(
          { message: "Not Found" },
          { status: 404, headers },
        );
      },
    });
  });
  afterAll(() => fake.stop(true));

  const run = {
    id: 5,
    html_url: "https://github.com/CopilotKit/OpenBot/actions/runs/5",
    check_suite_id: 7,
    event: "merge_group",
  };
  const watch = async () => {
    calls = [];
    graphqlWrites = [];
    const github = new GitHub(`http://127.0.0.1:${fake.port}`, "t");
    const said = await watchRun(github, FAKE_REPOSITORY, run, {
      jobs: /^tests \(/,
      dryRun: false,
      now: new Date("2026-12-05T00:00:00Z"),
    }).catch((error: Error) => [`Stopped: ${error.message}`]);
    return { github, said };
  };

  test("a run that left no note costs one request", async () => {
    jobs = 45;
    notes = 0;
    warnings = false;
    const { github, said } = await watch();
    // The jobs' list, and nothing else: no job that runs tests carries an annotation.
    expect(calls).toEqual([
      "GET /repos/CopilotKit/OpenBot/check-suites/7/check-runs",
    ]);
    expect(github.requests).toBe(1);
    expect(said.join("\n")).toContain("left no note");
  });

  test(`a run of 150 jobs, every one annotated and every test job with notes, stays within ${MAX_REQUESTS} requests`, async () => {
    jobs = 150;
    notes = 50;
    warnings = true;
    const { github } = await watch();
    expect(calls.length).toBe(github.requests);
    expect(calls.length).toBeLessThanOrEqual(MAX_REQUESTS);
    // Two pages of jobs, at most 12 jobs' notes, the issues (the open ones, a page here, and the
    // closed ones most lately changed), and the writes in GraphQL.
    expect(calls.filter((call) => call.endsWith("/check-runs")).length).toBe(2);
    expect(
      calls.filter((call) => call.endsWith("/annotations")).length,
    ).toBeLessThanOrEqual(12);
    expect(
      calls.filter((call) => call === "GET /repos/CopilotKit/OpenBot/issues"),
    ).toHaveLength(2);
  });

  // 17 Dec 2026: the watch read the first 100 flaky-test issues only, so an open issue past them
  // was not found, and a run that named its test would open a second issue for it.
  test("every page of the open issues is read: a test past the first hundred updates its own issue, never a second", async () => {
    // 12 test jobs, each passing 10 tests set aside: 120 open issues, two pages.
    jobs = 36;
    notes = 12;
    testsPerNote = 10;
    warnings = false;
    const { github, said } = await watch().finally(() => {
      testsPerNote = 1;
    });
    expect(said.join("\n")).not.toContain("Stopped");
    expect(said.join("\n")).not.toContain("opened");
    expect(
      graphqlWrites.filter((w) => w.startsWith("updateIssue")),
    ).toHaveLength(120);
    expect(
      calls.filter((call) => /^POST \/repos\/.+\/issues$/.test(call)),
    ).toEqual([]);
    expect(github.requests).toBeLessThanOrEqual(MAX_REQUESTS);
  });

  // 12 Dec 2026: runs 48941080393 and 48942081467 of CI each left notes on 36 tests set aside that
  // passed, so 36 issues to update; at a REST call each the watch stopped at its 25 requests, and
  // the clean runs of the rest went uncounted.
  test(`a run that passed 48 tests set aside updates every one of their issues, a GraphQL request per ${WRITES_PER_REQUEST}, and no REST write`, async () => {
    // 12 test jobs (the most whose notes are read), each passing 4 tests set aside.
    jobs = 36;
    notes = 12;
    testsPerNote = 4;
    warnings = false;
    const { github, said } = await watch().finally(() => {
      testsPerNote = 1;
    });
    expect(notes * 4).toBe(48);
    expect(said.join("\n")).not.toContain("Stopped");
    // Every issue updated once, in two requests; no REST write at all.
    expect(
      graphqlWrites.filter((w) => w.startsWith("updateIssue")),
    ).toHaveLength(48);
    expect(new Set(graphqlWrites).size).toBe(48);
    expect(calls.filter((call) => call === "POST /graphql")).toHaveLength(2);
    expect(
      calls.filter((call) => /^(PATCH|POST) \/repos\//.test(call)),
    ).toEqual([]);
    expect(github.requests).toBeLessThanOrEqual(MAX_REQUESTS);
  });

  test(`a token with less than ${RESERVE_PERCENT}% of its hour left stops the watch after its first answer says so`, async () => {
    jobs = 45;
    notes = 5;
    remaining = (5000 * RESERVE_PERCENT) / 100 - 1;
    try {
      const { said } = await watch();
      expect(calls).toHaveLength(1);
      expect(said.join("\n")).toContain(`under the ${RESERVE_PERCENT}% kept`);
    } finally {
      remaining = 4000;
    }
  });

  test("the watch never fails: a rate limit is a warning, and it exits 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flaky-watch-"));
    const event = join(dir, "event.json");
    await Bun.write(event, JSON.stringify({ workflow_run: run }));
    remaining = 0;
    try {
      const proc = Bun.spawn(["bun", "scripts/flaky-tests-watch.ts"], {
        cwd: ROOT,
        env: {
          ...childEnv(),
          GITHUB_API_URL: `http://127.0.0.1:${fake.port}`,
          GITHUB_REPOSITORY: FAKE_REPOSITORY,
          GITHUB_EVENT_PATH: event,
          GH_TOKEN: "t",
          JOBS: "^tests \\(",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const said = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      expect(said).toContain("::warning title=Flaky tests watch::Stopped:");
    } finally {
      remaining = 4000;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reading bun's output", () => {
  test("names on GitHub Actions come in log groups, and a run in a folder is named from the root", () => {
    const run = parseBunOutput(
      [
        "::group::src/setupLayout.browser.test.ts:",
        "(pass) the setup window > holds still (attempt 2) [812.40ms]",
        "(fail) the setup window > the key field [5001.00ms]",
        "(skip) the setup window > only on a Mac",
        "::endgroup::",
        "",
        " 1 pass",
        " 1 skip",
        " 1 fail",
        "Ran 3 tests across 1 file. [6.00s]",
      ].join("\n"),
      "desktop",
    );
    expect(run.tests).toEqual([
      {
        file: "desktop/src/setupLayout.browser.test.ts",
        name: "the setup window > holds still",
        status: "pass",
        attempt: 2,
      },
      {
        file: "desktop/src/setupLayout.browser.test.ts",
        name: "the setup window > the key field",
        status: "fail",
        attempt: 1,
      },
      {
        file: "desktop/src/setupLayout.browser.test.ts",
        name: "the setup window > only on a Mac",
        status: "skip",
        attempt: 1,
      },
    ]);
    expect(run.counts).toEqual({ pass: 1, skip: 1, fail: 1 });
  });

  test("a note round-trips through the notice command, and a long list splits into several", () => {
    const observations = Array.from({ length: 400 }, (_, index) => ({
      outcome: "quarantined-passed" as const,
      name: `a test with a long name, number ${index} ${"x".repeat(100)}`,
      file: "app/tests/a.test.tsx",
    }));
    const commands = notices(observations);
    expect(commands.length).toBeGreaterThan(1);
    expect(notesIn(commands.join("\n"))).toEqual(observations);
  });
});

describe("the watch (scripts/flaky-tests-watch.ts)", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const owners = new Map([["app/tests/home.test.tsx", "someone"]]);
  const name = "home > holds still";
  const title = `Flaky test: ${name}`;
  const runOf = (
    id: number,
    outcome: RunNotes["observations"][0]["outcome"],
  ) => ({
    id,
    url: `https://github.com/${REPOSITORY}/actions/runs/${id}`,
    observations: [{ outcome, name, file: "app/tests/home.test.tsx" }],
  });
  const applied = (issue: Issue, actions: ReturnType<typeof plan>): Issue => {
    const action = actions.find(
      (a) => a.kind === "update" && a.number === issue.number,
    );
    if (action?.kind !== "update") return issue;
    return {
      ...issue,
      body: action.body,
      state: action.state ?? issue.state,
    };
  };

  test("a new flaky test opens its issue, set aside, with its owner and a review date", () => {
    const actions = plan([], [runOf(1, "flaky")], owners, now);
    expect(actions).toHaveLength(1);
    const [open] = actions;
    if (open?.kind !== "open") throw new Error("expected an issue opened");
    expect(open.title).toBe(title);
    expect(open.assignees).toEqual(["someone"]);
    const state = readState(open.body);
    expect(state).toMatchObject({
      owner: "someone",
      file: "app/tests/home.test.tsx",
      since: "2026-12-04",
      review: "2026-12-18",
      streak: 0,
      failures: 1,
      runs: [1],
    });
    expect(open.body).toContain("@someone");
  });

  test(`a test set aside is released after ${RELEASE_AFTER} runs in a row that pass it, and a flake starts the count again`, () => {
    let issue: Issue = {
      number: 7,
      title,
      state: "open",
      created_at: "2026-12-01T00:00:00Z",
      assignees: [{ login: "someone" }],
      body: renderBody({
        v: 1,
        file: "app/tests/home.test.tsx",
        owner: "someone",
        review: "2026-12-18",
        since: "2026-12-04",
        streak: 0,
        failures: 1,
        runs: [1],
      }),
    };
    // Fifty clean runs, then a flake: the count starts again, and the issue stays open.
    let id = 100;
    for (let i = 0; i < 50; i++) {
      issue = applied(
        issue,
        plan([issue], [runOf(id++, "quarantined-passed")], owners, now),
      );
    }
    expect(readState(issue.body)?.streak).toBe(50);
    issue = applied(issue, plan([issue], [runOf(id++, "flaky")], owners, now));
    expect(readState(issue.body)).toMatchObject({ streak: 0, failures: 2 });
    expect(issue.state).toBe("open");
    // A run read twice counts once.
    const again = plan([issue], [runOf(id - 1, "flaky")], owners, now);
    expect(again).toEqual([]);
    // Then RELEASE_AFTER clean runs in a row, read a few at a time: released.
    for (let i = 0; i < RELEASE_AFTER - 1; i++) {
      issue = applied(
        issue,
        plan([issue], [runOf(id++, "quarantined-passed")], owners, now),
      );
    }
    expect(issue.state).toBe("open");
    const last = plan(
      [issue],
      [runOf(id++, "quarantined-passed")],
      owners,
      now,
    );
    issue = applied(issue, last);
    expect(issue.state).toBe("closed");
    const release = last[0];
    expect(release?.kind === "update" && release.comment).toContain(
      `Passed ${RELEASE_AFTER} runs in a row first time`,
    );
    // Released, a pass counts for nothing; a flake sets it aside again.
    expect(
      plan([issue], [runOf(id++, "quarantined-passed")], owners, now),
    ).toEqual([]);
    const back = plan([issue], [runOf(id++, "flaky")], owners, now);
    expect(back[0]).toMatchObject({ kind: "update", number: 7, state: "open" });
    // Reopened by hand after its release: set aside again, its count starting afresh.
    const reopened: Issue = { ...issue, state: "open" };
    const counted = plan(
      [reopened],
      [runOf(id++, "quarantined-passed")],
      owners,
      now,
    );
    expect(counted[0]).toMatchObject({ kind: "update", number: 7 });
    expect(counted[0]).not.toHaveProperty("state");
    expect(readState(applied(reopened, counted).body)?.streak).toBe(1);
  });

  test(`a test set aside that passes no attempt in ${BROKEN_AFTER} runs in a row is released as broken, not flaky`, () => {
    let issue: Issue = {
      number: 9,
      title,
      state: "open",
      created_at: "2026-12-01T00:00:00Z",
      assignees: [{ login: "someone" }],
      body: renderBody({
        v: 1,
        file: "app/tests/home.test.tsx",
        owner: "someone",
        review: "2026-12-18",
        since: "2026-12-04",
        streak: 0,
        failures: 1,
        dry: 0,
        runs: [1],
      }),
    };
    let id = 200;
    // A pass on the retry is a pass: the count of runs with none starts again.
    for (let i = 0; i < BROKEN_AFTER - 2; i++)
      issue = applied(
        issue,
        plan([issue], [runOf(id++, "quarantined-failed")], owners, now),
      );
    issue = applied(issue, plan([issue], [runOf(id++, "flaky")], owners, now));
    expect(readState(issue.body)?.dry).toBe(0);
    expect(issue.state).toBe("open");
    // Then BROKEN_AFTER runs in a row failing every attempt: released, and said why.
    for (let i = 0; i < BROKEN_AFTER - 1; i++)
      issue = applied(
        issue,
        plan([issue], [runOf(id++, "quarantined-failed")], owners, now),
      );
    expect(issue.state).toBe("open");
    expect(readState(issue.body)?.dry).toBe(BROKEN_AFTER - 1);
    const last = plan(
      [issue],
      [runOf(id++, "quarantined-failed")],
      owners,
      now,
    );
    issue = applied(issue, last);
    expect(issue.state).toBe("closed");
    expect(last[0]?.kind === "update" && last[0].comment).toContain(
      "broken, not flaky",
    );
    // A run that read the list before the release still says "set aside, failed": it stays closed.
    expect(
      plan([issue], [runOf(id++, "quarantined-failed")], owners, now),
    ).toEqual([]);
    // A fail-then-pass sets it aside again, counted from nothing.
    const back = plan([issue], [runOf(id++, "flaky")], owners, now);
    expect(back[0]).toMatchObject({ kind: "update", number: 9, state: "open" });
    expect(readState(applied(issue, back).body)?.dry).toBe(0);

    // An issue from before `dry` was kept, its last run failing every attempt and no run in a row
    // passed since: that run is all that is known, so it counts as one. A test that fails about one
    // run in ten (9 failures in 117 runs) whose both goes failed once is still set aside.
    const unknown: Issue = {
      ...issue,
      number: 10,
      state: "open",
      body: renderBody({
        v: 1,
        file: "app/tests/home.test.tsx",
        owner: "someone",
        review: "2026-12-18",
        since: "2026-12-04",
        streak: 0,
        failures: 9,
        last: {
          run: 1,
          url: "https://github.com/o/r/actions/runs/1",
          outcome: "quarantined-failed",
        },
        runs: [1],
      }),
    };
    let old = applied(
      unknown,
      plan([unknown], [runOf(id++, "quarantined-failed")], owners, now),
    );
    expect(old.state).toBe("open");
    expect(readState(old.body)?.dry).toBe(2);
    // And one that never passes again is still released within BROKEN_AFTER runs.
    for (let i = 2; i < BROKEN_AFTER; i++)
      old = applied(
        old,
        plan([old], [runOf(id++, "quarantined-failed")], owners, now),
      );
    expect(old.state).toBe("closed");
  });

  test("an issue from before the watch is taken on only by a recorded fail-then-pass, and its review date asks its owner once", () => {
    const old: Issue = {
      number: 8,
      title,
      state: "open",
      created_at: "2026-11-01T00:00:00Z",
      body: "A test that failed and then passed on the same commit, with no change to the code.",
    };
    // It set nothing aside, so a run never counts it as passed set aside: nothing to do.
    expect(plan([old], [runOf(4, "quarantined-passed")], owners, now)).toEqual(
      [],
    );
    // A recorded fail-then-pass marks it: from then on it sets its test aside.
    const taken = plan([old], [runOf(5, "flaky")], owners, now);
    expect(taken[0]).toMatchObject({ kind: "update", assignees: ["someone"] });
    const body = taken[0]?.kind === "update" ? taken[0].body : "";
    expect(marked(old.body)).toBe(false);
    expect(marked(body)).toBe(true);
    expect(taken[0]?.kind === "update" && taken[0].comment).toContain(
      "Set aside from now",
    );
    const state = readState(body);
    expect(state).toMatchObject({
      since: "2026-12-04",
      streak: 0,
      failures: 1,
      owner: "someone",
    });

    const due: Issue = {
      ...old,
      body: renderBody({ ...(state ?? ({} as never)), review: "2026-12-03" }),
    };
    const reminded = plan([due], [], owners, now);
    expect(reminded[0]).toMatchObject({ kind: "update", number: 8 });
    expect(reminded[0]?.kind === "update" && reminded[0].comment).toContain(
      "@someone, this test has been set aside since 2026-12-04",
    );
    const after = applied(due, reminded);
    expect(readState(after.body)?.review).toBe("2026-12-18");
    expect(plan([after], [], owners, now)).toEqual([]);
  });

  test("a file's owner is the last person to change it, not a bot", () => {
    expect(
      ownerOf([
        { author: { login: "renovate[bot]", type: "Bot" } },
        { author: null },
        { author: { login: "someone", type: "User" } },
      ]),
    ).toBe("someone");
    expect(
      ownerOf([{ author: { login: "github-actions[bot]", type: "Bot" } }]),
    ).toBeNull();
  });
});
