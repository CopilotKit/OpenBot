#!/usr/bin/env bun
/**
 * THE RELEASE FREEZE. From the moment a stable release is cut until it is marked Latest, nothing
 * merges to main in this repository, or in the repositories released with it, except that
 * release's own pull requests.
 *
 * The freeze is a marker: the branch `release-freeze/<version>` in this repository, which Create
 * release PR makes at main's tip and the release's becoming Latest deletes. Its being there is the
 * one answer to "is a release in progress", for every repository released with this one (this
 * repository is public, so they read it with no token of their own).
 *
 * Every pull request into main gets the check "release freeze" (.github/workflows/
 * release-freeze-check.yml): it passes while there is no marker, and while there is one only for
 * the release's own pull requests. A ruleset on main that requires that check, with nobody on its
 * bypass list, is what holds an admin merge too.
 *
 * A release's own pull request is one from a branch of the same repository named release/...,
 * merge-back/... or main-images/... (what Create release PR and Publish release open), or one a
 * maintainer labelled `release` (the release's pins in the other repositories, its policy).
 *
 * Usage (GH_TOKEN; GITHUB_REPOSITORY names the repository the command acts on):
 *   bun scripts/release-freeze.ts check <number>  the check, for one pull request: exits 1 when held
 *   bun scripts/release-freeze.ts on <version>    make the marker at main's tip, then sweep
 *   bun scripts/release-freeze.ts off             delete every marker, then sweep
 *   bun scripts/release-freeze.ts sync            off once the marker's version, or a newer one,
 *                                                 is Latest; then sweep
 *   bun scripts/release-freeze.ts sweep           run the check again on each open pull request
 *                                                 whose last result no longer holds
 *   bun scripts/release-freeze.ts status          read only: the marker
 *
 * Env:
 *   RELEASE_FREEZE_MARKER_REPOSITORY  where the marker lives (default GITHUB_REPOSITORY)
 *   RELEASE_FREEZE_MARKER_PREFIX      the marker's branch prefix (default release-freeze/; a dry
 *                                     run uses another, so it never freezes main)
 */
import { spawnSync } from "node:child_process";

export const CHECK_NAME = "release freeze";
export const CHECK_WORKFLOW = "release-freeze-check.yml";
export const RELEASE_LABEL = "release";
/** The branches the release itself opens pull requests from. */
export const RELEASE_HEADS = ["release/", "merge-back/", "main-images/"];
export const MARKER_PREFIX = "release-freeze/";

export type Pull = {
  number: number;
  draft?: boolean;
  state?: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string };
  labels: { name: string }[];
};

export type Decision = { allowed: boolean; reason: string };

/** Whether a pull request is the release's own, and so may merge during the freeze. */
export function decide(pull: Pull, repository: string): Decision {
  if (pull.head.repo?.full_name !== repository)
    return {
      allowed: false,
      reason: `#${pull.number} comes from another repository, and a release's own pull requests come from this one.`,
    };
  const head = RELEASE_HEADS.find((prefix) => pull.head.ref.startsWith(prefix));
  if (head)
    return {
      allowed: true,
      reason: `#${pull.number} is the release's own: it comes from ${pull.head.ref}.`,
    };
  if (pull.labels.some((label) => label.name === RELEASE_LABEL))
    return {
      allowed: true,
      reason: `#${pull.number} is the release's own: it is labelled \`${RELEASE_LABEL}\`.`,
    };
  return {
    allowed: false,
    reason: `#${pull.number} is not part of the release. It can merge once the release is Latest, or once a maintainer labels it \`${RELEASE_LABEL}\` as part of it.`,
  };
}

/** The check's verdict: whether it passes, and the line it says. */
export function verdict(
  pull: Pull,
  repository: string,
  frozenFor: string | undefined,
): { pass: boolean; message: string } {
  if (!frozenFor)
    return {
      pass: true,
      message: "No release is in progress, so main is open.",
    };
  const decision = decide(pull, repository);
  return {
    pass: decision.allowed,
    message: decision.allowed
      ? `${frozenFor} is being released, and this can merge during its freeze. ${decision.reason}`
      : `${frozenFor} is being released, and main takes only its own pull requests until it is Latest. ${decision.reason}`,
  };
}

/** The version the marker branches name, from `git/matching-refs` refs; none, no freeze. */
export function markerVersion(
  refs: { ref: string }[],
  prefix = MARKER_PREFIX,
): string | undefined {
  const versions = refs
    .map((ref) => ref.ref.replace(/^refs\/heads\//, ""))
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))
    .sort();
  return versions.at(-1);
}

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Whether the Latest release is the frozen version or newer, so the freeze is over. */
export function lifts(frozen: string, latest: string | undefined): boolean {
  const a = VERSION.exec(frozen);
  const b = VERSION.exec(latest ?? "");
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(b[i]) - Number(a[i]);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

export type Run = {
  id: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
  created_at: string;
};

/**
 * The runs of the check to start again: an open pull request's latest finished run whose result
 * is not what the check would say now (the freeze went on or off, or a label changed since).
 */
export function stale(
  pulls: Pull[],
  runs: Run[],
  repository: string,
  frozenFor: string | undefined,
): { pull: Pull; run: Run }[] {
  const latest = new Map<string, Run>();
  for (const run of runs) {
    // A run waiting for approval never ran (a pull request GITHUB_TOKEN opened): its check comes
    // from the dispatch beside it.
    if (run.conclusion === "action_required") continue;
    const seen = latest.get(run.head_sha);
    if (!seen || run.created_at > seen.created_at)
      latest.set(run.head_sha, run);
  }
  const out: { pull: Pull; run: Run }[] = [];
  for (const pull of pulls) {
    const run = latest.get(pull.head.sha);
    if (run?.status !== "completed") continue;
    const now = verdict(pull, repository, frozenFor).pass
      ? "success"
      : "failure";
    if (run.conclusion !== now) out.push({ pull, run });
  }
  return out;
}

// ---- GitHub, through `gh api` ----

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");

function fail(message: string): never {
  console.log(`::error::${message}`);
  process.exit(1);
}

function api(path: string, method = "GET", body?: unknown): unknown {
  const call = ["api", "-X", method, path];
  if (body !== undefined) call.push("--input", "-");
  const run = spawnSync("gh", call, {
    encoding: "utf8",
    input: body === undefined ? undefined : JSON.stringify(body),
    // A page of 100 open pull requests is several megabytes.
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.status !== 0) {
    const status = /\(HTTP (\d{3})\)/.exec(run.stderr ?? "")?.[1];
    if (status === "404") return undefined;
    fail(
      `${method} ${path}: ${(run.stderr ?? "").trim() || `gh exited ${run.status}`}`,
    );
  }
  return run.stdout.trim() ? JSON.parse(run.stdout) : null;
}

/** A write, or with --dry-run what it would have been. */
function write(path: string, method: string, body?: unknown) {
  if (dryRun) {
    console.log(
      `Would ${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`,
    );
    return;
  }
  api(path, method, body);
}

const repository = process.env.GITHUB_REPOSITORY ?? "";
const markerRepository =
  process.env.RELEASE_FREEZE_MARKER_REPOSITORY || repository;
const prefix = process.env.RELEASE_FREEZE_MARKER_PREFIX || MARKER_PREFIX;

function markerRefs(): { ref: string }[] {
  return (api(`repos/${markerRepository}/git/matching-refs/heads/${prefix}`) ??
    []) as { ref: string }[];
}

function frozenFor(): string | undefined {
  return markerVersion(markerRefs(), prefix);
}

function openPulls(): Pull[] {
  const pulls: Pull[] = [];
  for (let page = 1; ; page++) {
    const batch = (api(
      `repos/${repository}/pulls?state=open&base=main&per_page=100&page=${page}`,
    ) ?? []) as Pull[];
    pulls.push(...batch);
    if (batch.length < 100) return pulls;
  }
}

/**
 * The check's recent runs, enough pages to reach every open pull request's head. A pull request a
 * workflow opened with GITHUB_TOKEN has no pull_request run that ran: its check comes from a
 * dispatch (scripts/bot-pr-checks.ts), and re-running that run keeps its pull request's number.
 */
function checkRuns(heads: Set<string>): Run[] {
  const runs: Run[] = [];
  for (const event of ["pull_request", "workflow_dispatch"]) {
    const found = new Set<string>();
    for (let page = 1; page <= 10 && found.size < heads.size; page++) {
      const batch = ((
        api(
          `repos/${repository}/actions/workflows/${CHECK_WORKFLOW}/runs?event=${event}&per_page=100&page=${page}`,
        ) as { workflow_runs?: Run[] } | undefined
      )?.workflow_runs ?? []) as Run[];
      for (const run of batch) {
        runs.push(run);
        if (heads.has(run.head_sha)) found.add(run.head_sha);
      }
      if (batch.length < 100) break;
    }
  }
  return runs;
}

function sweep(version: string | undefined) {
  const pulls = openPulls();
  const runs = checkRuns(new Set(pulls.map((pull) => pull.head.sha)));
  const again = stale(pulls, runs, repository, version);
  for (const { pull, run } of again) {
    write(`repos/${repository}/actions/runs/${run.id}/rerun`, "POST");
    console.log(
      `${repository}#${pull.number}: its check said ${run.conclusion}, so it runs again.`,
    );
  }
  console.log(
    `${repository}: ${again.length} of ${pulls.length} open pull requests' checks run again (${version ? `frozen for ${version}` : "not frozen"}).`,
  );
}

function setMarker(version: string) {
  if (markerRepository !== repository)
    fail(`The marker lives in ${markerRepository}; switch it there.`);
  const main = api(`repos/${repository}/git/ref/heads/main`) as
    | { object: { sha: string } }
    | undefined;
  if (!main) fail(`${repository} has no main.`);
  const ref = `refs/heads/${prefix}${version}`;
  const existing = markerRefs().map((marker) => marker.ref);
  if (existing.includes(ref)) console.log(`${ref} is already there.`);
  // At main's tip, so its workflows are main's and the workflow's token may create it.
  else
    write(`repos/${repository}/git/refs`, "POST", {
      ref,
      sha: main.object.sha,
    });
  console.log(`${dryRun ? "Would freeze" : "Froze"} main for ${version}.`);
}

function clearMarkers() {
  if (markerRepository !== repository)
    fail(`The marker lives in ${markerRepository}; switch it there.`);
  for (const marker of markerRefs()) {
    write(`repos/${repository}/git/${marker.ref}`, "DELETE");
    console.log(`${dryRun ? "Would delete" : "Deleted"} ${marker.ref}.`);
  }
}

if (import.meta.main) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository))
    fail("GITHUB_REPOSITORY is not set.");
  const [command, ...rest] = args.filter((arg) => arg !== "--dry-run");
  if (command === "check" && rest.length === 1) {
    // Read now, not from the event: a run started again by the sweep keeps its first payload, and
    // the labels may have changed since.
    const pull = api(`repos/${repository}/pulls/${rest[0]}`) as
      | Pull
      | undefined;
    if (!pull) fail(`${repository}#${rest[0]} does not exist.`);
    const result = verdict(pull, repository, frozenFor());
    if (!result.pass) fail(result.message);
    console.log(result.message);
  } else if (command === "on" && rest.length === 1) {
    const version = rest[0] as string;
    if (!VERSION.test(version))
      fail(`${version} is not a stable version such as v1.2.17.`);
    setMarker(version);
    sweep(dryRun ? version : frozenFor());
  } else if (command === "off" && rest.length === 0) {
    clearMarkers();
    sweep(dryRun ? undefined : frozenFor());
  } else if (command === "sync" && rest.length === 0) {
    const version = frozenFor();
    const latest = (
      api(`repos/${markerRepository}/releases/latest`) as
        | { tag_name: string }
        | undefined
    )?.tag_name;
    if (version && lifts(version, latest) && markerRepository === repository) {
      console.log(`${latest} is Latest, so ${version}'s freeze is over.`);
      clearMarkers();
      sweep(dryRun ? undefined : frozenFor());
    } else {
      console.log(
        version
          ? `Frozen for ${version}; ${latest ?? "no release"} is Latest.`
          : "No release is in progress.",
      );
      sweep(version);
    }
  } else if (command === "sweep" && rest.length === 0) {
    sweep(frozenFor());
  } else if (command === "status" && rest.length === 0) {
    const version = frozenFor();
    console.log(
      version
        ? `Main is frozen for ${version} (${markerRepository}).`
        : `No release is in progress (${markerRepository}).`,
    );
  } else {
    fail(
      "Usage: release-freeze.ts check <number> | on <version> | off | sync | sweep | status [--dry-run]",
    );
  }
}
