/**
 * THE RELEASE FREEZE IS GITHUB'S TO ENFORCE. From a stable release's cut until it is Latest, main
 * here and in the repositories released with it takes only that release's own pull requests.
 *
 * WHY (11 Dec 2026). The freeze was a rule agents were told to remember, and CI-only pull
 * requests merged past it with admin merges during 1.2.16, the biggest cause of breakage that day.
 * Nothing in GitHub said main was frozen, so nothing stopped them.
 *
 * The first part runs scripts/release-freeze.ts's decisions on real pull requests, refs and runs
 * as GitHub's API returns them (release-freeze.fixtures/, read from this repository). The second
 * runs the script against a stand-in for `gh api` that keeps refs, pull requests and runs as GitHub
 * does. The third holds the release workflows to switching the freeze on at the cut and off at
 * Latest.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  decide,
  lifts,
  markerVersion,
  type Pull,
  type Run,
  stale,
  verdict,
} from "./release-freeze";

// The command-line tests start bun and a stand-in gh for each call: a second or two each.
setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
const fixture = <T>(name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "release-freeze.fixtures", name),
      "utf8",
    ),
  ) as T;
const REPO = "CopilotKit/OpenBot";

const releasePr = fixture<Pull>("pull-3467.json"); // Release v1.2.16, from release/publish/v1.2.16
const mainImages = fixture<Pull>("pull-3424.json"); // main-images/v1.2.15, opened by Publish release
const policy = fixture<Pull>("pull-3463.json"); // the release's policy, unlabelled
const ciOnly = fixture<Pull>("pull-3465.json"); // a CI-only change, the kind that broke 1.2.16
// A real pull request from a fork, given a release branch's name and the label: still not ours.
const forkAsRelease = fixture<Pull>("pull-fork.json");
const fork: Pull = {
  ...forkAsRelease,
  head: { ...forkAsRelease.head, ref: "fix/a-typo" },
  labels: [],
};
const mergeBack: Pull = {
  ...mainImages,
  number: 9001,
  head: { ...mainImages.head, ref: "merge-back/v1.2.17", sha: "c".repeat(40) },
};
const labelled = (pull: Pull): Pull => ({
  ...pull,
  labels: [...pull.labels, { name: "release" }],
});
const open = (pull: Pull): Pull => ({ ...pull, state: "open" });

describe("the check's answer", () => {
  test("(1) with no release in progress it passes every pull request, a fork's included", () => {
    for (const pull of [
      releasePr,
      mainImages,
      policy,
      ciOnly,
      fork,
      forkAsRelease,
      mergeBack,
    ])
      expect(verdict(pull, REPO, undefined).pass).toBe(true);
  });

  test("(2) during a release it passes the release PR, merge-back, main-images and a `release`-labelled PR", () => {
    for (const pull of [
      releasePr,
      mainImages,
      mergeBack,
      labelled(policy),
      labelled(ciOnly),
    ])
      expect({
        pull: pull.number,
        pass: verdict(pull, REPO, "v1.2.17").pass,
      }).toEqual({
        pull: pull.number,
        pass: true,
      });
  });

  test("during a release it holds everything else: a CI-only change, the unlabelled, and any fork", () => {
    expect(verdict(ciOnly, REPO, "v1.2.17").pass).toBe(false);
    expect(verdict(policy, REPO, "v1.2.17").pass).toBe(false);
    expect(verdict(fork, REPO, "v1.2.17").pass).toBe(false);
    expect(forkAsRelease.head.ref.startsWith("release/")).toBe(true);
    expect(decide(forkAsRelease, REPO).allowed).toBe(false);
    // GitHub sends `repo: null` for a fork that was deleted.
    expect(
      decide({ ...releasePr, head: { ...releasePr.head, repo: null } }, REPO)
        .allowed,
    ).toBe(false);
  });

  test("the marker is the release-freeze/<version> branch, among refs as GitHub lists them", () => {
    const refs = fixture<{ ref: string }[]>("matching-refs.json");
    expect(markerVersion(refs)).toBeUndefined();
    expect(
      markerVersion([...refs, { ref: "refs/heads/release-freeze/v1.2.17" }]),
    ).toBe("v1.2.17");
  });

  test("it is lifted when its version, or a newer one, is Latest", () => {
    expect(
      lifts(
        "v1.2.17",
        fixture<{ tag_name: string }>("release-latest.json").tag_name,
      ),
    ).toBe(false);
    expect(lifts("v1.2.17", "v1.2.17")).toBe(true);
    expect(lifts("v1.2.17", "v1.3.0")).toBe(true);
    expect(lifts("v1.2.17", "v1.2.9")).toBe(false);
    expect(lifts("v1.2.17", undefined)).toBe(false);
  });

  test("a check that passed before the freeze runs again once it is on, and one held runs again once it is off", () => {
    const [shape] = fixture<{ workflow_runs: Run[] }>(
      "workflow-runs.json",
    ).workflow_runs;
    const run = (pull: Pull, conclusion: string, id: number): Run => ({
      ...(shape as Run),
      id,
      head_sha: pull.head.sha,
      status: "completed",
      conclusion,
    });
    const pulls = [releasePr, ciOnly].map(open);
    const passed = [run(releasePr, "success", 1), run(ciOnly, "success", 2)];
    expect(stale(pulls, passed, REPO, "v1.2.17").map((s) => s.run.id)).toEqual([
      2,
    ]);
    expect(stale(pulls, passed, REPO, undefined)).toEqual([]);
    const held = [run(releasePr, "success", 1), run(ciOnly, "failure", 3)];
    expect(stale(pulls, held, REPO, undefined).map((s) => s.run.id)).toEqual([
      3,
    ]);
    // Only the latest run of a head counts, and a run still going is left alone.
    expect(
      stale(
        pulls,
        [
          ...held,
          { ...run(ciOnly, "success", 4), created_at: "2099-01-01T00:00:00Z" },
        ],
        REPO,
        undefined,
      ),
    ).toEqual([]);
    expect(
      stale(
        pulls,
        [
          {
            ...run(ciOnly, "success", 5),
            status: "in_progress",
            conclusion: null,
          },
        ],
        REPO,
        "v1.2.17",
      ),
    ).toEqual([]);
    // A bot's pull request: its pull_request run waits for approval and never ran, newer than the
    // dispatched run that gave it its check (scripts/bot-pr-checks.ts). The dispatch is re-run.
    expect(
      stale(
        pulls,
        [
          run(ciOnly, "success", 6),
          {
            ...run(ciOnly, "action_required", 7),
            created_at: "2099-01-01T00:00:00Z",
          },
        ],
        REPO,
        "v1.2.17",
      ).map((s) => s.run.id),
    ).toEqual([6]);
  });
});

// ---- scripts/release-freeze.ts against a stand-in for GitHub ----

/** GitHub, as `gh api` sees it, for the calls release-freeze.ts makes. */
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const statePath = process.env.FAKE_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
const method = args[args.indexOf("-X") + 1];
const path = args[args.indexOf("-X") + 2];
const body = args.includes("--input") ? JSON.parse(readFileSync(0, "utf8")) : undefined;
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method, path, body }) + "\\n");
const save = () => writeFileSync(statePath, JSON.stringify(state));
const out = (value) => { process.stdout.write(value === undefined ? "" : JSON.stringify(value)); process.exit(0); };
const err = (status, message) => { process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n"); process.exit(1); };
const m = /^repos\\/([^/]+\\/[^/]+)\\/(.+)$/.exec(path);
if (!m || !state.repos[m[1]]) err(404, "Not Found");
const repo = state.repos[m[1]];
const rest = m[2];
let x;
if (method === "GET" && (x = /^git\\/matching-refs\\/(.+)$/.exec(rest)))
  out(Object.entries(repo.refs).filter(([ref]) => ref.startsWith("refs/" + x[1])).map(([ref, sha]) => ({ ref, object: { sha, type: "commit" } })));
if (method === "GET" && (x = /^git\\/ref\\/(.+)$/.exec(rest))) {
  const sha = repo.refs["refs/" + x[1]];
  if (!sha) err(404, "Not Found");
  out({ ref: "refs/" + x[1], object: { sha, type: "commit" } });
}
if (method === "POST" && rest === "git/refs") {
  if (repo.refs[body.ref]) err(422, "Reference already exists");
  repo.refs[body.ref] = body.sha; save(); out({ ref: body.ref, object: { sha: body.sha } });
}
if (method === "DELETE" && (x = /^git\\/(refs\\/.+)$/.exec(rest))) {
  if (!repo.refs[x[1]]) err(422, "Reference does not exist");
  delete repo.refs[x[1]]; save(); out(undefined);
}
if (method === "GET" && rest.startsWith("pulls?")) {
  const page = Number(/[?&]page=(\\d+)/.exec(rest)?.[1] ?? 1);
  out(repo.pulls.filter((p) => p.state === "open" && p.base.ref === "main").slice((page - 1) * 100, page * 100));
}
if (method === "GET" && (x = /^pulls\\/(\\d+)$/.exec(rest))) {
  const pull = repo.pulls.find((p) => p.number === Number(x[1]));
  if (!pull) err(404, "Not Found");
  out(pull);
}
if (method === "GET" && rest.startsWith("actions/workflows/release-freeze-check.yml/runs?"))
  out({ total_count: repo.runs.length, workflow_runs: repo.runs });
if (method === "POST" && (x = /^actions\\/runs\\/(\\d+)\\/rerun$/.exec(rest))) {
  repo.reruns.push(Number(x[1])); save(); out(undefined);
}
if (method === "GET" && rest === "releases/latest") {
  if (!repo.latest) err(404, "Not Found");
  out({ tag_name: repo.latest });
}
err(404, "Not Found");
`;

type FakeRepo = {
  refs: Record<string, string>;
  pulls: Pull[];
  runs: Run[];
  reruns: number[];
  latest?: string;
};
type FakeState = { repos: Record<string, FakeRepo> };
const MAIN = "d".repeat(40);
const OTHER = "CopilotKit/released-with";

function github() {
  const dir = mkdtempSync(join(tmpdir(), "release-freeze-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  const statePath = join(dir, "state.json");
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const run = (pull: Pull, id: number): Run => ({
    id,
    head_sha: pull.head.sha,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-11T05:00:00Z",
  });
  const otherPin: Pull = {
    ...open(policy),
    number: 7,
    head: {
      ref: "release-1-2-17-pin",
      sha: "a".repeat(40),
      repo: { full_name: OTHER },
    },
    labels: [{ name: "release" }],
  };
  const otherChange: Pull = {
    ...otherPin,
    number: 8,
    head: { ...otherPin.head, ref: "ci/a-change", sha: "b".repeat(40) },
    labels: [],
  };
  const state: FakeState = {
    repos: {
      [REPO]: {
        refs: {
          "refs/heads/main": MAIN,
          ...Object.fromEntries(
            fixture<{ ref: string; object: { sha: string } }[]>(
              "matching-refs.json",
            ).map((r) => [r.ref, r.object.sha]),
          ),
        },
        pulls: [open(releasePr), open(ciOnly), open(policy), fork],
        runs: [run(releasePr, 1), run(ciOnly, 2), run(policy, 3), run(fork, 4)],
        reruns: [],
        latest: "v1.2.16",
      },
      [OTHER]: {
        refs: { "refs/heads/main": "e".repeat(40) },
        pulls: [otherPin, otherChange],
        runs: [run(otherPin, 11), run(otherChange, 12)],
        reruns: [],
      },
    },
  };
  writeFileSync(statePath, JSON.stringify(state));
  const read = () => JSON.parse(readFileSync(statePath, "utf8")) as FakeState;
  const script = (repository: string, ...args: string[]) => {
    const result = spawnSync(
      "bun",
      [join(root, "scripts/release-freeze.ts"), ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_REPOSITORY: repository,
          RELEASE_FREEZE_MARKER_REPOSITORY: repository === REPO ? "" : REPO,
          FAKE_STATE: statePath,
          FAKE_LOG: log,
        },
      },
    );
    return { status: result.status, out: result.stdout + result.stderr };
  };
  return {
    here: (...args: string[]) => script(REPO, ...args),
    there: (...args: string[]) => script(OTHER, ...args),
    state: read,
    edit: (change: (state: FakeState) => void) => {
      const now = read();
      change(now);
      writeFileSync(statePath, JSON.stringify(now));
    },
    writes: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { method: string; path: string })
        .filter((call) => call.method !== "GET"),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("release-freeze.ts on GitHub", () => {
  test("the cut freezes both repositories through one marker, and the checks that passed before run again", () => {
    const gh = github();
    // No release in progress: every check passes, a fork's included.
    for (const pull of [releasePr, ciOnly, policy, fork])
      expect(gh.here("check", String(pull.number)).status).toBe(0);
    expect(gh.there("check", "8").status).toBe(0);

    expect(gh.here("on", "v1.2.17").status).toBe(0);
    const state = gh.state();
    expect(state.repos[REPO]?.refs["refs/heads/release-freeze/v1.2.17"]).toBe(
      MAIN,
    );
    // The CI-only change's and the unlabelled policy's passed checks, and the fork's, run again.
    expect(state.repos[REPO]?.reruns.sort()).toEqual([2, 3, 4]);

    expect(gh.here("check", String(releasePr.number)).status).toBe(0);
    const held = gh.here("check", String(ciOnly.number));
    expect(held.status).toBe(1);
    expect(held.out).toContain("v1.2.17 is being released");
    // The other repository reads this one's marker, with no token of its own here.
    expect(gh.there("check", "7").status).toBe(0);
    expect(gh.there("check", "8").status).toBe(1);
    expect(gh.there("sweep").status).toBe(0);
    expect(gh.state().repos[OTHER]?.reruns).toEqual([12]);
    // And it cannot switch the marker.
    expect(gh.there("off").status).toBe(1);
    gh.done();
  });

  test("labelled `release`, a held pull request passes on its next check", () => {
    const gh = github();
    gh.here("on", "v1.2.17");
    expect(gh.here("check", String(policy.number)).status).toBe(1);
    gh.edit((state) => {
      const repo = state.repos[REPO] as FakeRepo;
      repo.pulls = repo.pulls.map((p) =>
        p.number === policy.number ? labelled(p) : p,
      );
    });
    expect(gh.here("check", String(policy.number)).status).toBe(0);
    gh.done();
  });

  test("Latest: sync lifts the freeze once the version is Latest, not before, and the held checks run again", () => {
    const gh = github();
    gh.here("on", "v1.2.17");
    gh.edit((state) => {
      const repo = state.repos[REPO] as FakeRepo;
      repo.runs = repo.runs.map((r) =>
        r.id === 2 ? { ...r, conclusion: "failure" } : r,
      );
      repo.reruns = [];
    });
    expect(gh.here("sync").status).toBe(0);
    expect(
      gh.state().repos[REPO]?.refs["refs/heads/release-freeze/v1.2.17"],
    ).toBe(MAIN);

    gh.edit((state) => {
      (state.repos[REPO] as FakeRepo).latest = "v1.2.17";
    });
    expect(gh.here("sync").status).toBe(0);
    const after = gh.state().repos[REPO] as FakeRepo;
    expect(
      Object.keys(after.refs).filter((ref) => ref.includes("release-freeze")),
    ).toEqual([]);
    expect(after.reruns).toContain(2);
    expect(gh.here("check", String(ciOnly.number)).status).toBe(0);
    gh.done();
  });

  test("break-glass off, and a dry run and status write nothing", () => {
    const gh = github();
    expect(gh.here("on", "v1.2.17", "--dry-run").status).toBe(0);
    expect(gh.here("status").status).toBe(0);
    expect(gh.writes()).toEqual([]);
    gh.here("on", "v1.2.17");
    expect(gh.here("off").status).toBe(0);
    expect(
      Object.keys(gh.state().repos[REPO]?.refs ?? {}).filter((ref) =>
        ref.includes("release-freeze"),
      ),
    ).toEqual([]);
    const bad = github();
    expect(bad.here("on", "v1.2.17-rc.1").status).toBe(1);
    expect(bad.writes()).toEqual([]);
    bad.done();
    gh.done();
  });
});

// ---- the release workflows switch it ----

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  name?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: Record<
    string,
    {
      inputs?: Record<string, { options?: string[] }>;
      types?: string[];
      branches?: string[];
    } | null
  >;
  jobs: Record<string, Job>;
};
const workflow = (file: string) =>
  Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  ) as Workflow;

function evaluate(
  expression: string,
  inputs: Record<string, unknown>,
): boolean {
  const tree = new Parser(
    new Lexer(expression).lex().tokens,
    ["inputs"],
    [],
  ).parse();
  const value = new Evaluator(
    tree,
    JSON.parse(JSON.stringify({ inputs }), data.reviver) as data.Dictionary,
    new Map(),
  ).evaluate();
  return (value as data.BooleanData).value;
}

describe("the release turns the freeze on at its cut and off at Latest", () => {
  test("Create release PR starts it for a stable release or a final, after the PR is open", () => {
    const create = workflow("release.yml").jobs.create as Job;
    const steps = create.steps ?? [];
    const opened = steps.findIndex(
      (step) => step.name === "Open the release PR",
    );
    const freeze = steps.findIndex((step) =>
      /gh workflow run release-freeze\.yml -R "\$GITHUB_REPOSITORY" --ref main \\\n\s*-f action=on -f version="\$VERSION"/.test(
        step.run ?? "",
      ),
    );
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(freeze).toBeGreaterThan(opened);
    const step = steps[freeze] as Step;
    expect(step.env?.VERSION).toBe(`v$\{{ steps.prepare.outputs.version }}`);
    const runs = (kind: string, dry_run = false) =>
      evaluate(String(step.if), { kind, dry_run });
    expect(runs("stable")).toBe(true);
    expect(runs("final")).toBe(true);
    expect(runs("rc")).toBe(false);
    expect(runs("beta")).toBe(false);
    expect(runs("stable", true)).toBe(false);
    expect(create.permissions?.actions).toBe("write");
  });

  test("making a release Latest starts the sync that lifts it, from both signing runs", () => {
    const script = readFileSync(
      join(root, "scripts/release-make-latest.sh"),
      "utf8",
    );
    const edit = script.indexOf(
      'gh release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --latest',
    );
    const sync = script.indexOf(
      'gh workflow run release-freeze.yml -R "$GITHUB_REPOSITORY" --ref main -f action=sync',
    );
    expect(edit).toBeGreaterThan(0);
    expect(sync).toBeGreaterThan(edit);
    expect(script.slice(edit, sync)).not.toMatch(/^\s*(else|elif|fi)\b/m);
    for (const file of ["desktop-macos-signing.yml", "desktop-signing.yml"]) {
      const jobs = Object.values(workflow(file).jobs).filter((job) =>
        JSON.stringify(job.steps ?? []).includes("publish-signed-"),
      );
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) expect(job.permissions?.actions).toBe("write");
    }
  });

  test("Release freeze can be forced on or off by hand, and keeps itself in step on a schedule", () => {
    const freeze = workflow("release-freeze.yml");
    expect(freeze.on.workflow_dispatch?.inputs?.action?.options).toEqual(
      expect.arrayContaining(["on", "off", "sync"]),
    );
    expect(freeze.on).toHaveProperty("schedule");
    const job = freeze.jobs.freeze as Job;
    expect(job.permissions).toEqual({
      contents: "write",
      actions: "write",
      "pull-requests": "read",
    });
    const run = (job.steps ?? []).map((step) => step.run ?? "").join("\n");
    expect(run).toContain('bun scripts/release-freeze.ts on "$VERSION"');
    expect(run).toContain("bun scripts/release-freeze.ts sync");
  });

  test("the check is the job `release freeze`, on every pull request into main, with a read-only token", () => {
    const check = workflow("release-freeze-check.yml");
    expect(check.on.pull_request?.branches).toEqual(["main"]);
    expect(check.on.pull_request?.types).toEqual(
      expect.arrayContaining([
        "opened",
        "reopened",
        "synchronize",
        "labeled",
        "unlabeled",
      ]),
    );
    const job = check.jobs.check as Job;
    // The check's name is what a ruleset requires.
    expect(job.name).toBe("release freeze");
    expect(job.permissions).toEqual({
      contents: "read",
      "pull-requests": "read",
    });
    expect(
      (job.steps ?? []).map((step) => step.run ?? "").join("\n"),
    ).toContain('bun scripts/release-freeze.ts check "$PULL"');
  });
});
