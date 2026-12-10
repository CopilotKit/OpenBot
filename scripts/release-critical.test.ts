/**
 * A pull request the release plan lists takes the reserved runner with no label to remember, and a
 * pull request cannot list itself (scripts/release-critical.ts).
 */
import { describe, expect, test } from "bun:test";
import { decide, type Plan, rerunListed } from "./release-critical";

const REPO = "CopilotKit/OpenBot";
const API = "https://api.github.test";

/** GitHub, as these calls see it: the plan file on each ref, labels, pulls and runs. */
function github(state: {
  plans?: Record<string, Plan>;
  labels?: Record<number, string[]>;
  pulls?: Record<number, { state: string; sha: string }>;
  runs?: Record<string, { id: number; status: string }[]>;
}) {
  const calls: string[] = [];
  const statuses = new Map<number, string>();
  for (const runs of Object.values(state.runs ?? {}))
    for (const run of runs) statuses.set(run.id, run.status);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.replace(API, "")}`);
    const u = new URL(url);
    const path = u.pathname.replace(`/repos/${REPO}`, "");
    if (path === "/contents/.github/release-plan.json") {
      const plan = state.plans?.[u.searchParams.get("ref") ?? ""];
      return plan
        ? new Response(JSON.stringify(plan))
        : json({ message: "Not Found" }, 404);
    }
    let m = /^\/issues\/(\d+)\/labels$/.exec(path);
    if (m)
      return json(
        (state.labels?.[Number(m[1])] ?? []).map((name) => ({ name })),
      );
    m = /^\/pulls\/(\d+)$/.exec(path);
    if (m) {
      const pull = state.pulls?.[Number(m[1])];
      return pull
        ? json({ state: pull.state, head: { sha: pull.sha } })
        : json({}, 404);
    }
    if (path === "/actions/runs")
      return json({
        workflow_runs: (
          state.runs?.[u.searchParams.get("head_sha") ?? ""] ?? []
        ).map((run) => ({
          ...run,
          status: statuses.get(run.id),
          event: "pull_request",
        })),
      });
    m = /^\/actions\/runs\/(\d+)(\/force-cancel|\/rerun)?$/.exec(path);
    if (m) {
      const id = Number(m[1]);
      if (m[2] === "/force-cancel") statuses.set(id, "completed");
      if (m[2] === "/rerun") {
        if (statuses.get(id) !== "completed")
          return json({ message: "This workflow is already running" }, 403);
        statuses.set(id, "queued");
      }
      return json({ id, status: statuses.get(id) });
    }
    return json({ message: `no ${path}` }, 404);
  };
  return { calls, fetch, statuses };
}

const context = (fetch: ReturnType<typeof github>["fetch"]) => ({
  api: API,
  repository: REPO,
  token: "t",
  fetch,
});

const pullRequest = (number: number, branch = "a-branch") => ({
  pull_request: { number, base: { ref: "main" }, head: { ref: branch } },
});

describe("a pull request's run is release-critical", () => {
  test("when the release plan on its base branch lists it, with no label", async () => {
    const gh = github({
      plans: { main: { release: "1.2.16", pulls: [1486] } },
    });
    expect(
      (await decide(context(gh.fetch), "pull_request", pullRequest(1486)))
        .critical,
    ).toBe(true);
  });

  test("when the plan lists its branch", async () => {
    const gh = github({ plans: { main: { branches: ["fix/release"] } } });
    expect(
      (
        await decide(
          context(gh.fetch),
          "pull_request",
          pullRequest(7, "fix/release"),
        )
      ).critical,
    ).toBe(true);
  });

  test("when it carries a release label now, though its event recorded none", async () => {
    const gh = github({ labels: { 9: ["release-blocker"] } });
    expect(
      (await decide(context(gh.fetch), "pull_request", pullRequest(9)))
        .critical,
    ).toBe(true);
  });

  test("not when unlisted and unlabelled", async () => {
    const gh = github({
      plans: { main: { pulls: [1486] } },
      labels: { 8: ["bug"] },
    });
    expect(
      (await decide(context(gh.fetch), "pull_request", pullRequest(8)))
        .critical,
    ).toBe(false);
  });

  test("not when only the pull request's own copy of the plan lists it", async () => {
    // Its own tree, and its merge ref, list it; main's plan does not.
    const gh = github({
      plans: {
        main: { pulls: [1486] },
        "a-branch": { pulls: [55] },
        "refs/pull/55/merge": { pulls: [55] },
      },
    });
    expect(
      (await decide(context(gh.fetch), "pull_request", pullRequest(55)))
        .critical,
    ).toBe(false);
    expect(
      gh.calls.filter((call) => call.includes("release-plan.json")),
    ).toEqual([
      "GET /repos/CopilotKit/OpenBot/contents/.github/release-plan.json?ref=main",
    ]);
  });

  test("not for a push: the event decides those", async () => {
    const gh = github({ plans: { main: { pulls: [1] } } });
    expect((await decide(context(gh.fetch), "push", {})).critical).toBe(false);
    expect(gh.calls).toEqual([]);
  });
});

describe("a plan change restarts each listed pull request's unfinished runs", () => {
  test("in-progress runs are stopped and run again; finished ones and closed pulls are left", async () => {
    const gh = github({
      pulls: {
        1486: { state: "open", sha: "aaa" },
        1500: { state: "closed", sha: "bbb" },
      },
      runs: {
        aaa: [
          { id: 1, status: "in_progress" },
          { id: 2, status: "queued" },
          { id: 3, status: "completed" },
        ],
        bbb: [{ id: 4, status: "in_progress" }],
      },
    });
    const restarted = await rerunListed(
      context(gh.fetch),
      { pulls: [1486, 1500] },
      async () => {},
    );
    expect(restarted).toEqual([1, 2]);
    expect(gh.statuses.get(1)).toBe("queued");
    expect(gh.statuses.get(3)).toBe("completed");
    expect(gh.statuses.get(4)).toBe("in_progress");
  });
});
