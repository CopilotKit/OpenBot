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
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { triggersAsGitHub } from "./github-yaml";
import {
  decide,
  lifts,
  lsRemoteRefs,
  markerVersion,
  rateLimitWait,
  type Pull,
  type Run,
  stale,
  verdict,
} from "./release-freeze";
import { type Registry, startRegistry } from "./release-images.fixture";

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
    // dispatched run that gave it its check (by hand). The dispatch is re-run.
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
// As \`gh api -i\` prints a response, on an error too: status line, headers, a blank line, the body.
const head = (status, headers) => "HTTP/2.0 " + status + " X\\n" + Object.entries({ "Content-Type": "application/json; charset=utf-8", ...headers }).map(([k, v]) => k + ": " + v).join("\\n") + "\\n\\n";
const out = (value) => { process.stdout.write(head(200, {}) + (value === undefined ? "" : JSON.stringify(value))); process.exit(0); };
const err = (status, message, headers = {}) => { process.stdout.write(head(status, headers) + JSON.stringify({ message, status: String(status) })); process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n"); process.exit(1); };
// The workflow token's REST quota spent, as GitHub answers it (07:07 on 11 December 2026).
if (state.limited === "primary")
  err(403, "API rate limit exceeded for installation. If you reach out to GitHub Support for help, please include the request ID.", { "X-Ratelimit-Limit": "1000", "X-Ratelimit-Remaining": "0", "X-Ratelimit-Reset": String(Math.floor(Date.now() / 1000) + 3600), "X-Ratelimit-Resource": "core" });
if (state.secondary > 0) {
  state.secondary--; save();
  err(429, "You have exceeded a secondary rate limit.", { "Retry-After": "1" });
}
// GitHub's gateway failing for a moment, as gh prints it.
if (state.blips > 0) {
  state.blips--; save();
  err(502, "HTTP 502: Server Error");
}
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
// "List workflow runs for a workflow", filtered by head_sha as GitHub filters it.
if (method === "GET" && rest.startsWith("actions/workflows/desktop-upgrade.yml/runs?")) {
  const sha = /[?&]head_sha=([0-9a-f]+)/.exec(rest)?.[1];
  const runs = (repo.upgradeRuns ?? []).filter((r) => !sha || r.head_sha === sha);
  out({ total_count: runs.length, workflow_runs: runs });
}
if (method === "POST" && (x = /^actions\\/runs\\/(\\d+)\\/rerun$/.exec(rest))) {
  repo.reruns.push(Number(x[1])); save(); out(undefined);
}
// "Re-run failed jobs from a workflow run": 201 and no body.
if (method === "POST" && (x = /^actions\\/runs\\/(\\d+)\\/rerun-failed-jobs$/.exec(rest))) {
  (repo.failedReruns ??= []).push(Number(x[1])); save(); out(undefined);
}
if (method === "GET" && rest === "releases/latest") {
  if (!repo.latest) err(404, "Not Found");
  out({ tag_name: repo.latest });
}
err(404, "Not Found");
`;

/** \`git ls-remote https://github.com/<owner>/<repo>.git <pattern>\`, as git prints it. */
const FAKE_GIT = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const state = JSON.parse(readFileSync(process.env.FAKE_STATE, "utf8"));
const [command, url, pattern] = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method: "GIT", path: command + " " + url + " " + pattern }) + "\\n");
const m = /^https:\\/\\/github\\.com\\/([^/]+\\/[^/]+)\\.git$/.exec(url ?? "");
if (command !== "ls-remote" || !m || !state.repos[m[1]]) { process.stderr.write("fatal: repository not found\\n"); process.exit(128); }
const tail = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
for (const [ref, sha] of Object.entries(state.repos[m[1]].refs))
  if (pattern.endsWith("*") ? ref.startsWith(tail) : ref === pattern) process.stdout.write(sha + "\\t" + ref + "\\n");
`;

type FakeRepo = {
  refs: Record<string, string>;
  pulls: Pull[];
  runs: Run[];
  reruns: number[];
  latest?: string;
  /** Desktop upgrade's runs, and those whose failed jobs were run again. */
  upgradeRuns?: Run[];
  failedReruns?: number[];
};

// The release's images, as ghcr.io serves them (scripts/release-images.fixture.ts). Nothing is
// published there until a test publishes it.
let registry: Registry;
beforeAll(async () => {
  registry = await startRegistry();
});
afterAll(() => registry.stop());
type FakeState = {
  repos: Record<string, FakeRepo>;
  /** "primary": every REST call is the spent-quota 403. */
  limited?: "primary";
  /** The next calls answered with a secondary rate limit's 429. */
  secondary?: number;
  /** The next calls answered with a 502. */
  blips?: number;
};
const MAIN = "d".repeat(40);
const OTHER = "CopilotKit/released-with";

function github() {
  const dir = mkdtempSync(join(tmpdir(), "release-freeze-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(join(dir, "git"), FAKE_GIT);
  chmodSync(join(dir, "git"), 0o755);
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
  let extra: Record<string, string> = {};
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
          // Timed on purpose: a budget the script counts from the waits it plans, not one it reads off a clock.
          RELEASE_FREEZE_RATE_LIMIT_WAIT: "3",
          // A blip is tried again at once here; the 5 s of a real run are scripts/gh.sh's.
          GH_FIRST_DELAY: "0",
          GITHUB_EVENT_PATH: "",
          RELEASE_IMAGES_REGISTRY: registry.url,
          RELEASE_IMAGES_RETRY_DELAY: "0",
          FAKE_STATE: statePath,
          FAKE_LOG: log,
          ...extra,
        },
      },
    );
    return { status: result.status, out: result.stdout + result.stderr };
  };
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { method: string; path: string });
  return {
    here: (...args: string[]) => script(REPO, ...args),
    there: (...args: string[]) => script(OTHER, ...args),
    /** Runs as a pull request's event would: GITHUB_EVENT_PATH holds that pull request. */
    onEvent: (pull: Pull) => {
      const path = join(dir, `event-${pull.number}.json`);
      writeFileSync(
        path,
        JSON.stringify({ action: "synchronize", pull_request: pull }),
      );
      extra = { GITHUB_EVENT_PATH: path };
    },
    /** The REST calls since the log was last cleared (git reads are not REST). */
    rest: () => calls().filter((call) => call.method !== "GIT"),
    clearLog: () => writeFileSync(log, ""),
    state: read,
    edit: (change: (state: FakeState) => void) => {
      const now = read();
      change(now);
      writeFileSync(statePath, JSON.stringify(now));
    },
    writes: () =>
      calls().filter((call) => call.method !== "GET" && call.method !== "GIT"),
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

// 11 December 2026, 07:07: with no release in progress, the check failed on four pull requests
// with "API rate limit exceeded for installation" (HTTP 403). The workflow token's REST quota is
// 1,000 requests an hour for a repository, and every sweep and check in it spends from the same.
describe("the release PR merges the moment what it publishes is there", () => {
  // 1.2.17 (11 Dec 2026): the release PR's checks were green at 09:48, its images came later, and it
  // waited for a person until 11:10. Its Desktop upgrade went red at 09:46 on
  // `ghcr.io/copilotkit/openbot:v1.2.17: not found` and was run again by hand.
  test("its check, failed waiting for its images, runs again once they are published, and its Desktop upgrade too, each once", () => {
    const gh = github();
    const head = releasePr.head.sha;
    const failed = (id: number, run_attempt = 1): Run => ({
      id,
      head_sha: head,
      status: "completed",
      conclusion: "failure",
      created_at: "2026-12-11T09:46:00Z",
      run_attempt,
    });
    gh.edit((state) => {
      const repo = state.repos[REPO] as FakeRepo;
      repo.runs = repo.runs.map((run) => (run.id === 1 ? failed(1) : run));
      repo.upgradeRuns = [failed(901)];
    });
    // The release PR's check run is id 1; other pull requests' checks are the freeze's business.
    const checkReruns = () =>
      (gh.state().repos[REPO]?.reruns ?? []).filter((id) => id === 1).length;
    const upgradeReruns = () => gh.state().repos[REPO]?.failedReruns ?? [];

    // Not published yet: its check fails at the cut and is not run again; the sweep says why.
    const cut = gh.here("on", "v1.2.16");
    expect(cut.status).toBe(0);
    expect(cut.out).toContain(
      "v1.2.16 is not published yet: ghcr.io/copilotkit/openbot:v1.2.16: not found",
    );
    expect(gh.here("sweep").status).toBe(0);
    expect(checkReruns()).toBe(0);
    expect(upgradeReruns()).toEqual([]);

    // The images, but not yet their signed release files: still nothing.
    registry.publish("v1.2.16", { signed: false });
    gh.here("sweep");
    expect(checkReruns()).toBe(0);

    // Published: its check runs again, and its Desktop upgrade's failed jobs.
    registry.publish("v1.2.16");
    const ready = gh.here("sweep");
    expect(ready.status).toBe(0);
    expect(ready.out).toContain("v1.2.16 is published.");
    expect(checkReruns()).toBe(1);
    expect(upgradeReruns()).toEqual([901]);

    // Failing again with the images there is a failure of its own: never run again for them.
    gh.edit((state) => {
      const repo = state.repos[REPO] as FakeRepo;
      repo.runs = repo.runs.map((run) => (run.id === 1 ? failed(1, 2) : run));
      repo.upgradeRuns = [failed(901, 2)];
    });
    gh.here("sweep");
    expect(checkReruns()).toBe(1);
    expect(upgradeReruns()).toEqual([901]);

    // A check that passed is left alone, published or not.
    gh.edit((state) => {
      const repo = state.repos[REPO] as FakeRepo;
      repo.runs = repo.runs.map((run) =>
        run.id === 1 ? { ...failed(1, 3), conclusion: "success" } : run,
      );
    });
    gh.here("sweep");
    expect(checkReruns()).toBe(1);
    gh.done();
  });

  test("the check waits for them on the release's own pull request only, with the code Publish release pins them with", () => {
    const job = workflow("release-freeze-check.yml").jobs.check as Job;
    const wait = (job.steps ?? []).find((step) =>
      (step.run ?? "").includes("bun scripts/release-images.ts published"),
    ) as Step & { if?: string };
    expect(wait).toBeDefined();
    expect(wait.run).toContain('bash scripts/release-files.sh --check "$tag"');
    const waits = (head_ref: string, head = REPO) =>
      evaluateWith(String(wait.if), {
        github: {
          event_name: "pull_request",
          head_ref,
          // A pull request's run is on its merge ref, never on the branch itself.
          ref_name: "3536/merge",
          repository: REPO,
          event: { pull_request: { head: { repo: { full_name: head } } } },
        },
      });
    expect(waits("release/publish/v1.2.18")).toBe(true);
    expect(waits("release/publish/v1.2.18", "someone/fork")).toBe(false);
    expect(waits("ci/a-change")).toBe(false);
    expect(waits("main-images/v1.2.17")).toBe(false);
    // A check dispatched by hand on a release branch has no head_ref and no pull_request in the
    // event. It waits too.
    const dispatched = (ref_name: string) =>
      evaluateWith(String(wait.if), {
        github: {
          event_name: "workflow_dispatch",
          head_ref: "",
          ref_name,
          repository: REPO,
          event: { inputs: { pull_request: "3536" } },
        },
      });
    expect(dispatched("release/publish/v1.2.18")).toBe(true);
    expect(dispatched("main-images/v1.2.18")).toBe(false);
    // It waits inside the job's time limit, and the sweep takes over after.
    const seconds = Number(/--wait (\d+)/.exec(wait.run ?? "")?.[1]);
    expect(seconds).toBeGreaterThan(0);
    expect(seconds / 60).toBeLessThan(Number(job["timeout-minutes"]));
  });
});

function evaluateWith(expression: string, context: Record<string, unknown>) {
  const tree = new Parser(
    new Lexer(expression).lex().tokens,
    Object.keys(context),
    [{ name: "startsWith", minArgs: 2, maxArgs: 2 }],
  ).parse();
  const value = new Evaluator(
    tree,
    JSON.parse(JSON.stringify(context), data.reviver) as data.Dictionary,
    new Map([
      [
        "startswith",
        {
          call: (...args: data.ExpressionData[]) =>
            new data.BooleanData(
              String(args[0]?.coerceString())
                .toLowerCase()
                .startsWith(String(args[1]?.coerceString()).toLowerCase()),
            ),
        },
      ],
    ]) as never,
  ).evaluate();
  return (value as data.BooleanData).value;
}

describe("GitHub's rate limit is never a held pull request", () => {
  const freeze = (gh: ReturnType<typeof github>) =>
    gh.edit((state) => {
      (state.repos[REPO] as FakeRepo).refs[
        "refs/heads/release-freeze/v1.2.17"
      ] = MAIN;
    });

  test("with no freeze, the check passes with no REST call: the marker is read over git", () => {
    const gh = github();
    gh.edit((state) => {
      state.limited = "primary";
    });
    for (const pull of [releasePr, ciOnly, policy, fork]) {
      const result = gh.here("check", String(pull.number));
      expect(result.status).toBe(0);
      expect(result.out).toContain("No release is in progress");
    }
    expect(gh.there("check", "8").status).toBe(0);
    expect(gh.rest()).toEqual([]);
    gh.done();
  });

  test("on a pull request's event, the check makes no REST call, frozen or not: the release's own passes, any other is held, a label counts", () => {
    const gh = github();
    gh.edit((state) => {
      state.limited = "primary";
    });
    gh.onEvent(open(ciOnly));
    expect(gh.here("check", String(ciOnly.number)).status).toBe(0);
    freeze(gh);
    const held = gh.here("check", String(ciOnly.number));
    expect(held.status).toBe(1);
    expect(held.out).toContain("v1.2.17 is being released");
    expect(held.out).toContain("not part of the release");
    gh.onEvent(open(releasePr));
    expect(gh.here("check", String(releasePr.number)).status).toBe(0);
    gh.onEvent(labelled(open(policy)));
    expect(gh.here("check", String(policy.number)).status).toBe(0);
    gh.onEvent(fork);
    expect(gh.here("check", String(fork.number)).status).toBe(1);
    expect(gh.rest()).toEqual([]);
    gh.done();
  });

  // The schedule runs the sweep all day, so what it costs with nothing to change is held to
  // .github/api-budgets.json, as every sweep's is.
  test("a sweep with nothing to change stays within its request budget", () => {
    const budgets = JSON.parse(
      readFileSync(join(root, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number }>;
    const gh = github();
    expect(gh.here("sweep").status).toBe(0);
    const budget = budgets["release-freeze sweep, nothing to change"]?.rest;
    expect(gh.rest().length).toBeLessThanOrEqual(budget ?? -1);
    gh.done();
  });

  test("a secondary rate limit is waited out as its Retry-After says, then the call is made again", () => {
    const gh = github();
    freeze(gh);
    gh.edit((state) => {
      state.secondary = 1;
    });
    const result = gh.here("check", String(releasePr.number));
    expect(result.status).toBe(0);
    expect(result.out).toContain("calling again in 1 seconds");
    expect(gh.rest()).toHaveLength(2);
    gh.done();
  });

  test("a 5xx is tried again as scripts/gh.sh tries it, and one that does not clear still fails", () => {
    const gh = github();
    freeze(gh);
    gh.edit((state) => {
      state.blips = 2;
    });
    expect(gh.here("check", String(releasePr.number)).status).toBe(0);
    expect(gh.rest()).toHaveLength(3);
    gh.clearLog();
    gh.edit((state) => {
      state.blips = 99;
    });
    const result = gh.here("on", "v1.2.17");
    expect(result.status).toBe(1);
    expect(result.out).toContain("HTTP 502");
    // The first call and its three tries.
    expect(gh.rest()).toHaveLength(4);
    gh.done();
  });

  test("with the quota spent, the sweep and sync warn and end cleanly; switching the freeze fails loudly", () => {
    const gh = github();
    gh.edit((state) => {
      state.limited = "primary";
    });
    const sweep = gh.here("sweep");
    expect(sweep.status).toBe(0);
    expect(sweep.out).toContain("::warning::");
    expect(gh.here("sync").status).toBe(0);
    expect(gh.here("on", "v1.2.17").status).toBe(1);
    gh.done();
  });

  test("the wait follows GitHub's documented headers", () => {
    const now = 1_796_976_000;
    // Primary: quota spent, wait for its reset.
    expect(
      rateLimitWait(
        403,
        { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now + 90) },
        '{"message":"API rate limit exceeded for installation."}',
        0,
        now,
      ),
    ).toBe(90);
    // Secondary: Retry-After when given, as it is, otherwise a minute, doubling, and up to a tenth
    // more at random, so jobs a limit hit together don't call again together.
    expect(rateLimitWait(429, { "retry-after": "30" }, "", 0, now, 1)).toBe(30);
    const secondary = (random: number) =>
      rateLimitWait(
        403,
        { "x-ratelimit-remaining": "4000" },
        '{"message":"You have exceeded a secondary rate limit."}',
        1,
        now,
        random,
      );
    expect(secondary(0)).toBe(120);
    expect(secondary(0.5)).toBe(126);
    // A 403 that is not a rate limit (no permission) is not waited on.
    expect(
      rateLimitWait(
        403,
        { "x-ratelimit-remaining": "4000" },
        '{"message":"Resource not accessible by integration"}',
        0,
        now,
      ),
    ).toBeUndefined();
  });

  test("git's ls-remote lines give the marker's version", () => {
    const out =
      "f46e2c9f276cecc77413fea5f979ea1b43be0212\trefs/heads/release-freeze/v1.2.17\n";
    expect(markerVersion(lsRemoteRefs(out))).toBe("v1.2.17");
    expect(markerVersion(lsRemoteRefs(""))).toBeUndefined();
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
  "timeout-minutes"?: number;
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
      /gh\.sh workflow run release-freeze\.yml -R "\$GITHUB_REPOSITORY" --ref main \\\n\s*-f action=on -f version="\$VERSION"/.test(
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
      'gh.sh" release edit "$RELEASE_TAG" -R "$GITHUB_REPOSITORY" --draft=false --latest\n',
    );
    const sync = script.indexOf(
      'gh.sh" workflow run release-freeze.yml -R "$GITHUB_REPOSITORY" --ref main -f action=sync',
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
    // As GitHub reads the options when it takes a dispatch, not as YAML 1.2 does: an unquoted on
    // and off are true and false to GitHub, which refused `action=on` for 1.2.17.
    const triggers = triggersAsGitHub(
      readFileSync(join(root, ".github/workflows/release-freeze.yml"), "utf8"),
    ) as Workflow["on"];
    expect(triggers.workflow_dispatch?.inputs?.action?.options).toEqual(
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

  // FOUND ON 11 Dec 2026: a pull request's check kept failing after the fix was on main,
  // reruns included, because each run used the pull request's merge ref, and a re-run replays its
  // event's commit. The check reads its rule from main at run time, so a fix on main reaches every
  // open pull request at its next run, and it never checks out or runs the pull request's code.
  test("the check runs main's rule at run time, and never checks out or runs the pull request's code", () => {
    const job = workflow("release-freeze-check.yml").jobs.check as Job;
    const steps = (job.steps ?? []) as (Step & {
      with?: Record<string, unknown>;
      env?: Record<string, unknown>;
    })[];
    const checkouts = steps.filter((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    expect(checkouts.length).toBeGreaterThan(0);
    for (const checkout of checkouts) {
      expect(checkout.with?.ref).toBe("main");
      expect(checkout.with?.repository).toBeUndefined();
      expect(checkout.with?.["persist-credentials"]).toBe(false);
    }
    // No step fetches the pull request's tree another way; what it reads of the pull request is
    // data, through the API.
    const text = JSON.stringify(steps);
    for (const pattern of [
      /gh pr checkout/,
      /git (fetch|checkout|switch|worktree)/,
      /refs\/pull\//,
      /head\.ref\b/,
    ])
      expect(text).not.toMatch(pattern);
    const wait = steps.find((step) =>
      (step.run ?? "").includes("release-images.ts published"),
    );
    expect(wait?.run).toContain("contents/backend-images.env?ref=$HEAD_SHA");
    expect(wait?.run).not.toMatch(/(^|[\s"(])backend-images\.env(\s|$)/);
  });
});
