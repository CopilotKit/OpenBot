/**
 * A scheduled run on main that failed, or failed to start, is on one `main-red` issue the same day,
 * and comes off it when green (scripts/main-red.ts, run each tick by ci-sweep.yml).
 *
 * The script runs against a stand-in for `gh` that answers the two REST paths it reads as GitHub
 * does (open issues by label; every workflow's runs, newest first, filtered by branch, event and
 * status; a run's jobs) and keeps the issue as GitHub would.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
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

function github(runs: Partial<Run>[], issues: Issue[] = []) {
  const calls: string[][] = [];
  const jobs: Record<string, { name: string; conclusion: string }[]> = {};
  const gh: Gh = (args, input) => {
    calls.push(args);
    if (args[0] === "api") {
      const url = new URL(args[1] as string, "https://api.github.com/");
      if (url.pathname.endsWith("/issues"))
        return JSON.stringify(issues.filter((issue) => issue.state === "open"));
      if (url.pathname.endsWith("/actions/runs")) {
        const page = Number(url.searchParams.get("page") ?? 1);
        const size = Number(url.searchParams.get("per_page") ?? 30);
        return JSON.stringify({
          workflow_runs: runs
            .filter(
              (run) =>
                run.event === url.searchParams.get("event") &&
                run.status === url.searchParams.get("status"),
            )
            .slice((page - 1) * size, page * size),
        });
      }
      const id = /\/runs\/(\d+)\/jobs$/.exec(url.pathname)?.[1];
      if (id) return JSON.stringify({ jobs: jobs[id] ?? [] });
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
    const failed = run("model-compat.yml", "failure");
    const unstarted = run("security-floor.yml", "startup_failure");
    const world = github([
      failed,
      unstarted,
      run("model-compat.yml", "success"),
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
      "api repos/o/r/actions/runs?branch=main&event=schedule&status=completed&created=%3E%3D2026-12-10T18%3A00%3A00Z&per_page=100&page=1",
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
