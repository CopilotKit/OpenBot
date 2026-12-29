/**
 * A scheduled run on main that failed, or failed to start, is on one `main-red` issue the same day,
 * and comes off it when green (scripts/main-red.ts, run each tick by ci-sweep.yml).
 *
 * The script runs against a stand-in for `gh` that answers the REST paths it reads as GitHub does
 * (open issues by label; every workflow's runs, newest first, filtered by branch, event and status
 * when given; a run's jobs; a check run's annotations) and keeps the issue as GitHub would.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { type Gh, type Run, watch } from "./main-red";

// Imports a script that starts `gh` (scripts/test-timeouts.ts): the 15-second floor, for a busy runner.
setDefaultTimeout(15_000);

type Issue = {
  number: number;
  body: string;
  state: string;
  comments: string[];
};

function github(
  runs: Partial<Run>[],
  issues: Issue[] = [],
  annotations: Record<string, unknown[]> = {},
) {
  const calls: string[][] = [];
  const jobs: Record<string, unknown[]> = {};
  const gh: Gh = (args, input) => {
    calls.push(args);
    if (args[0] === "api") {
      const url = new URL(args[1] as string, "https://api.github.com/");
      if (url.pathname.endsWith("/issues"))
        return JSON.stringify(issues.filter((issue) => issue.state === "open"));
      if (url.pathname.endsWith("/actions/runs")) {
        const page = Number(url.searchParams.get("page") ?? 1);
        const size = Number(url.searchParams.get("per_page") ?? 30);
        // As GitHub filters: a parameter left out filters nothing.
        const event = url.searchParams.get("event");
        const status = url.searchParams.get("status");
        return JSON.stringify({
          workflow_runs: runs
            .filter(
              (run) =>
                (!event || run.event === event) &&
                (!status || run.status === status),
            )
            .slice((page - 1) * size, page * size),
        });
      }
      const id = /\/runs\/(\d+)\/jobs$/.exec(url.pathname)?.[1];
      if (id) return JSON.stringify({ jobs: jobs[id] ?? [] });
      // A check run's annotations: an array, empty for one with none.
      const checkRun = /\/check-runs\/(\d+)\/annotations$/.exec(
        url.pathname,
      )?.[1];
      if (checkRun) return JSON.stringify(annotations[checkRun] ?? []);
      throw new Error(`HTTP 404 ${url.pathname}`);
    }
    if (args[0] === "label") return "";
    if (args[0] === "issue" && args[1] === "create") {
      issues.push({
        number: issues.length + 1,
        body: input ?? "",
        state: "open",
        comments: [],
      });
      return `https://github.com/o/r/issues/${issues.length}\n`;
    }
    const issue = issues.find((each) => each.number === Number(args[2]));
    if (!issue) throw new Error("no such issue");
    if (args[1] === "edit") issue.body = input ?? "";
    if (args[1] === "comment")
      issue.comments.push(args[args.indexOf("--body") + 1] as string);
    if (args[1] === "close") issue.state = "closed";
    return "";
  };
  return { gh, calls, issues, jobs };
}

let id = 100;
function run(file: string, conclusion: string, event = "schedule"): Run {
  id++;
  return {
    id,
    name: file.replace(".yml", ""),
    event,
    status: "completed",
    conclusion,
    head_sha: "a".repeat(40),
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    path: `.github/workflows/${file}`,
  };
}

describe("a red scheduled run on main is on the main-red issue until it is green", () => {
  test("one that failed, and one that failed to start, open one issue; green closes it", () => {
    // Created oldest first, so their ids go up as GitHub's do; listed newest first, as GitHub lists.
    const passedBefore = run("model-compat.yml", "success");
    const failed = run("model-compat.yml", "failure");
    const unstarted = run("security-floor.yml", "startup_failure");
    const world = github([
      failed,
      unstarted,
      passedBefore,
      run("desktop.yml", "failure", "push"),
    ]);
    world.jobs[failed.id] = [{ name: "Report", conclusion: "failure" }];
    watch("o/r", world.gh);
    expect(world.issues).toHaveLength(1);
    const [issue] = world.issues as [Issue];
    expect(issue.body).toContain("**model-compat.yml**");
    expect(issue.body).toContain("**security-floor.yml**");
    // A push is not a schedule's verdict.
    expect(issue.body).not.toContain("desktop.yml");
    expect(issue.comments.join("\n")).toContain("failed: Report");
    expect(issue.comments.join("\n")).toContain("failed to start");

    // Still red: nothing is said again.
    const again = github([failed, unstarted], world.issues);
    watch("o/r", again.gh, false, new Date("2026-12-11T20:00:00Z"));
    expect(again.calls.map((args) => args.slice(0, 2).join(" "))).toEqual([
      "api repos/o/r/issues?labels=main-red&state=open&per_page=1",
      "api repos/o/r/actions/runs?branch=main&event=schedule&created=%3E%3D2026-12-10T18%3A00%3A00Z&per_page=100&page=1",
    ]);

    // Both green again: closed.
    const green = github(
      [
        run("model-compat.yml", "success"),
        run("security-floor.yml", "success"),
      ],
      world.issues,
    );
    watch("o/r", green.gh);
    expect(issue.state).toBe("closed");
  });

  test("a morning nightly is seen behind a day of the sweep's own runs, past the first page", () => {
    const busy = Array.from({ length: 250 }, () =>
      run("ci-sweep.yml", "success"),
    );
    const world = github([...busy, run("model-compat.yml", "failure")]);
    watch("o/r", world.gh);
    expect(world.issues[0]?.body).toContain("**model-compat.yml**");
  });

  test("a red one whose newest run has left the listing stays on the issue", () => {
    const world = github([run("model-compat.yml", "failure")]);
    watch("o/r", world.gh);
    const later = github([run("date-bomb.yml", "success")], world.issues);
    watch("o/r", later.gh);
    expect(world.issues[0]?.state).toBe("open");
    expect(world.issues[0]?.body).toContain("**model-compat.yml**");
  });

  test("the CI sweep runs it every tick, with only the issues it needs", () => {
    const sweep = parse(
      readFileSync(
        join(import.meta.dir, "..", ".github/workflows/ci-sweep.yml"),
        "utf8",
      ),
    ) as {
      jobs: Record<
        string,
        { steps: { run?: string }[]; permissions: Record<string, string> }
      >;
    };
    const job = Object.values(sweep.jobs).find((each) =>
      each.steps.some((step) => step.run?.includes("bun scripts/main-red.ts")),
    );
    expect(job?.permissions.issues).toBe("write");
    expect(job?.permissions.actions).toMatch(/read|write/);
  });
});

/**
 * Date bomb's runs on main, the jobs of its nightly of 11 December 2026 (48714282861) and the
 * annotations of its two cancelled shards, read once from GitHub's API on 12 December 2026 and trimmed
 * to the fields the script reads (timed-out.fixtures/date-bomb-2026-12-11). Two shards ran their
 * whole 25 minutes; GitHub concluded them, and the run, `cancelled`.
 */
const BOMB = join(
  import.meta.dir,
  "timed-out.fixtures",
  "date-bomb-2026-12-11",
);
const bomb = <T>(...path: string[]) =>
  JSON.parse(readFileSync(join(BOMB, ...path), "utf8")) as T;
const bombRuns = bomb<Run[]>("runs.json");
const bombAnnotations = Object.fromEntries(
  readdirSync(join(BOMB, "annotations")).map((file) => [
    file.replace(/\.json$/, ""),
    bomb<unknown[]>("annotations", file),
  ]),
);
const HUNG = 48714282861;
/** Date bomb's runs on main as GitHub listed them at `at`: each created by then. */
const bombAt = (at: string) =>
  bombRuns.filter((run) => (run.created_at ?? "") <= at);
/** The requests that tell a time limit from a cancel: a run's jobs, a check run's annotations. */
const reads = (calls: string[][]) =>
  calls
    .map((args) => (args[1] ?? "").split("?")[0] as string)
    .filter((path) => /\/(jobs|annotations)$/.test(path));

describe("a scheduled run whose job hit its time limit is red, though GitHub says cancelled", () => {
  // The regression (found 12 Dec 2026): GitHub concluded Date bomb's hung nightly `cancelled`, and
  // main-red passed over it as no verdict, so nothing was heard until the next night's run failed.
  // Before the fix this tick opened nothing.
  test("Date bomb's nightly of 11 Dec goes on the issue, naming its shard; it stays red, read once", () => {
    const world = github(bombAt("2026-12-11T05:01:00Z"), [], bombAnnotations);
    world.jobs[HUNG] = bomb<unknown[]>("jobs", `${HUNG}.json`);
    watch("o/r", world.gh, false, new Date("2026-12-11T05:01:00Z"));
    expect(world.issues).toHaveLength(1);
    const [issue] = world.issues as [Issue];
    expect(issue.body).toContain(
      `**date-bomb.yml** red since 21537cc7c: https://github.com/CopilotKit/OpenBot/actions/runs/${HUNG}`,
    );
    expect(issue.body).toMatch(
      /Timed out: tests \(\+(7|30) days, shard 5 of 5\) hit its time limit \(The job has exceeded the maximum execution time of 25m0s\)/,
    );
    expect(issue.comments.join("\n")).toContain("timed out: tests (+");
    // Its jobs, and one shard's annotations: the first says why.
    expect(reads(world.calls)).toEqual([
      `repos/o/r/actions/runs/${HUNG}/jobs`,
      expect.stringMatching(
        /^repos\/CopilotKit\/OpenBot\/check-runs\/\d+\/annotations$/,
      ),
    ]);

    // Seven hours on, the same runs: still red, said once, and read from the issue, not GitHub.
    const later = github(bombAt("2026-12-11T12:00:00Z"), world.issues);
    watch("o/r", later.gh, false, new Date("2026-12-11T12:00:00Z"));
    expect(issue.state).toBe("open");
    expect(issue.comments).toHaveLength(1);
    expect(reads(later.calls)).toEqual([]);

    // The next night's run failed: still red, not said again, the hung run let go.
    const next = github(bombAt("2026-12-12T05:00:00Z"), world.issues);
    watch("o/r", next.gh, false, new Date("2026-12-12T05:00:00Z"));
    expect(issue.state).toBe("open");
    expect(issue.comments).toHaveLength(1);
    expect(issue.body).toContain("red since 21537cc7c");
    expect(issue.body).not.toContain("Timed out:");
  });

  test("a scheduled run cancelled before any job started, or by hand, is no verdict", () => {
    const green = run("model-compat.yml", "success");
    const neverStarted = run("model-compat.yml", "cancelled");
    const byHand = run("soak.yml", "cancelled");
    const world = github([neverStarted, green, byHand], [], {
      "7": [{ title: "", message: "The operation was canceled." }],
    });
    // As GitHub answers for a run that never started: no jobs.
    world.jobs[neverStarted.id] = [];
    world.jobs[byHand.id] = [
      {
        name: "soak",
        conclusion: "cancelled",
        started_at: "2026-12-11T04:00:00Z",
        completed_at: "2026-12-11T04:10:00Z",
        check_run_url: "https://api.github.com/repos/o/r/check-runs/7",
      },
    ];
    watch("o/r", world.gh);
    expect(world.issues).toHaveLength(0);
  });
});
