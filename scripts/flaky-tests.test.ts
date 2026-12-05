import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  marked,
  notices,
  parseBunOutput,
  parseNote,
  RELEASE_AFTER,
  readableBunEnv,
} from "./flaky-tests";
import {
  type Issue,
  ownerOf,
  plan,
  type RunNotes,
  readState,
  renderBody,
} from "./flaky-tests-watch";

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

/** An issue the watch opened from a recorded fail-then-pass: its body carries the state block. */
const watched = (number: number, name: string) => ({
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

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      requests += 1;
      const url = new URL(request.url);
      if (
        url.pathname !== `/repos/${REPOSITORY}/issues` ||
        url.searchParams.get("labels") !== "flaky-test" ||
        url.searchParams.get("state") !== "open" ||
        request.headers.get("authorization") !== "Bearer test-token"
      ) {
        return new Response("Not Found", { status: 404 });
      }
      // The issues API's shape: a page of issues, pull requests among them.
      const page = Number(url.searchParams.get("page") ?? 1);
      const body =
        page === 1
          ? [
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
            ]
          : [];
      return Response.json(body);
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
          steps?: {
            uses?: string;
            run?: string;
            env?: Record<string, unknown>;
          }[];
        }
      >;
    };
    const runsTests = /flaky-tests\.ts run|bun run test:ci|ci-run-tests\.ts/;
    const jobs = Object.entries(workflow.jobs).filter(([, job]) =>
      (job.steps ?? []).some((step) => runsTests.test(step.run ?? "")),
    );
    expect(jobs.map(([id]) => id).sort()).toEqual([
      "app-browser",
      "app-browser-desktop",
      "app-browser-webkit",
      "changed-tests",
      "test",
    ]);
    for (const [id, job] of jobs) {
      const steps = job.steps ?? [];
      const list = steps.findIndex(
        (step) => step.uses === "$/.github/actions/flaky-tests-quarantine",
      );
      const first = steps.findIndex((step) => runsTests.test(step.run ?? ""));
      expect({ id, listFirst: list >= 0 && list < first }).toEqual({
        id,
        listFirst: true,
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
});

test("the watch reads the notes of every job that runs tests, and of no other", () => {
  // Reading every job's annotations took the backend's first sweep past its time; the watch reads
  // only the jobs JOBS names, so it must name each one a note can come from.
  const watch = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/flaky-tests.yml"), "utf8"),
  ) as {
    on: Record<string, unknown>;
    jobs: { watch: { steps: { env?: Record<string, string> }[] } };
  };
  // On a timer, not after every run: one sweep per run used the token's requests over and over.
  expect(Object.keys(watch.on).sort()).toEqual([
    "schedule",
    "workflow_dispatch",
  ]);
  const pattern = watch.jobs.watch.steps.find((step) => step.env?.JOBS)?.env
    ?.JOBS;
  expect(pattern).toBeDefined();
  const jobs = new RegExp(pattern ?? "");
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
