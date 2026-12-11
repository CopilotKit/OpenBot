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
 * The release PR itself (release/publish/vX.Y.Z) passes the check only once the images and release
 * files it publishes are there (.github/workflows/release-freeze-check.yml waits for them, through
 * scripts/release-images.ts). The sweep runs that check again, once, when it failed waiting and
 * they have arrived since, and the PR's Desktop upgrade too, so auto-merge merges it with no one
 * watching.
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
import { readFileSync } from "node:fs";
import { GH_TRANSIENT } from "./gh";
import { NotPublished, published } from "./release-images";

export const CHECK_NAME = "release freeze";
export const CHECK_WORKFLOW = "release-freeze-check.yml";
export const UPGRADE_WORKFLOW = "desktop-upgrade.yml";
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
  run_attempt?: number;
};

/**
 * The tag a stable release's own pull request releases, from its branch: release/publish/vX.Y.Z in
 * this repository. Create release PR pins backend-images.env to that same tag
 * (scripts/release-prepare.ts), and the check waits for the images it names before the release may
 * merge (.github/workflows/release-freeze-check.yml).
 */
export function releaseTag(pull: Pull, repository: string): string | undefined {
  if (pull.head.repo?.full_name !== repository) return undefined;
  return /^release\/publish\/(v\d+\.\d+\.\d+)$/.exec(pull.head.ref)?.[1];
}

/**
 * The most times the sweep runs a release PR's check, or its Desktop upgrade, again for its images
 * having arrived: once. A run that fails again with its images there fails for a reason of its own,
 * which a person reads.
 */
export const RUN_AGAIN_FOR_IMAGES = 1;

/**
 * The runs of the check to start again: an open pull request's latest finished run whose result
 * is not what the check would say now (the freeze went on or off, or a label changed since).
 *
 * `published` holds, for each release PR of this repository, whether its images and release files
 * are published now (scripts/release-images.ts): its check passes only then, so one that failed
 * waiting for them runs again once they are, and not before.
 */
export function stale(
  pulls: Pull[],
  runs: Run[],
  repository: string,
  frozenFor: string | undefined,
  published: Map<number, boolean> = new Map(),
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
    const release = published.get(pull.number);
    if (release !== undefined) {
      // Run again only a check that failed, once its images are there, and only once for that.
      if (
        run.conclusion === "failure" &&
        release &&
        verdict(pull, repository, frozenFor).pass &&
        (run.run_attempt ?? 1) <= RUN_AGAIN_FOR_IMAGES
      )
        out.push({ pull, run });
      continue;
    }
    const now = verdict(pull, repository, frozenFor).pass
      ? "success"
      : "failure";
    if (run.conclusion !== now) out.push({ pull, run });
  }
  return out;
}

/**
 * The release PR's Desktop upgrade to run again, once, now its images are there: its latest run at
 * the pull request's head, when it failed on its first attempt (it waited for them, and they came
 * later). `runs` are that workflow's runs for the head.
 */
export function upgradeToRunAgain(runs: Run[]): Run | undefined {
  const latest = [...runs].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  )[0];
  if (
    latest?.status === "completed" &&
    latest.conclusion === "failure" &&
    (latest.run_attempt ?? 1) <= RUN_AGAIN_FOR_IMAGES
  )
    return latest;
  return undefined;
}

/**
 * How long to wait before calling again, when a response is a rate limit (GitHub's REST rate
 * limits, docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api, read 11
 * December 2026): `retry-after` when it is given; `x-ratelimit-reset` when the quota is spent
 * (`x-ratelimit-remaining: 0`); otherwise at least a minute, doubling on each retry. A 403 or 429
 * that is neither is not a rate limit: undefined.
 */
export function rateLimitWait(
  status: number,
  headers: Record<string, string>,
  body: string,
  attempt: number,
  nowSeconds: number,
): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const after = Number(headers["retry-after"]);
  if (headers["retry-after"] !== undefined && Number.isFinite(after))
    return Math.max(after, 1);
  if (headers["x-ratelimit-remaining"] === "0") {
    const reset = Number(headers["x-ratelimit-reset"]);
    if (Number.isFinite(reset)) return Math.max(reset - nowSeconds, 1);
  }
  if (status === 429 || /rate limit/i.test(body)) return 60 * 2 ** attempt;
  return undefined;
}

/** The refs `git ls-remote` printed: one `<sha>\t<ref>` a line. */
export function lsRemoteRefs(out: string): { ref: string }[] {
  return out
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[1])
    .filter((ref): ref is string => Boolean(ref))
    .map((ref) => ({ ref }));
}

// ---- GitHub, through `gh api` and `git` ----

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");

function fail(message: string): never {
  console.log(`::error::${message}`);
  process.exit(1);
}

/** GitHub's REST quota stayed spent past the time this run may wait for it. */
class RateLimited extends Error {}

/** The most seconds a run waits, in all, for a rate limit to clear (less than the job's limit). */
const RATE_LIMIT_WAIT = Number(
  process.env.RELEASE_FREEZE_RATE_LIMIT_WAIT ?? 180,
);
let waited = 0;

function api(path: string, method = "GET", body?: unknown): unknown {
  const call = ["api", "-i", "-X", method, path];
  if (body !== undefined) call.push("--input", "-");
  // Not through scripts/gh.sh: this loop reads GitHub's own rate-limit headers (`gh api -i`), and
  // tries a blip again the way gh.sh does.
  for (let attempt = 0; ; attempt++) {
    // retried: this loop, a rate limit by its headers and a blip as scripts/gh.sh
    const run = spawnSync("gh", call, {
      encoding: "utf8",
      input: body === undefined ? undefined : JSON.stringify(body),
      // A page of 100 open pull requests is several megabytes.
      maxBuffer: 256 * 1024 * 1024,
    });
    // `gh api -i` prints the status line and headers, a blank line, then the body, on an error too.
    const out = run.stdout ?? "";
    const split = /\r?\n\r?\n/.exec(out);
    const head = split ? out.slice(0, split.index) : "";
    const text = split ? out.slice(split.index + split[0].length) : out;
    const status = Number(
      /^HTTP\/[\d.]+ (\d{3})/.exec(head)?.[1] ??
        /\(HTTP (\d{3})\)/.exec(run.stderr ?? "")?.[1] ??
        0,
    );
    if (run.status === 0) return text.trim() ? JSON.parse(text) : null;
    if (status === 404) return undefined;
    const headers = Object.fromEntries(
      head
        .split(/\r?\n/)
        .slice(1)
        .map((line) => /^([^:]+):\s*(.*)$/.exec(line))
        .filter((m): m is RegExpExecArray => Boolean(m))
        .map((m) => [(m[1] as string).toLowerCase(), m[2] as string]),
    );
    const rateLimit = rateLimitWait(
      status,
      headers,
      `${text} ${run.stderr ?? ""}`,
      attempt,
      Math.floor(Date.now() / 1000),
    );
    // A 5xx or a dropped connection: tried again GH_FIRST_DELAY (5), then 10 and 20 seconds later,
    // as scripts/gh.sh does.
    const wait =
      rateLimit ??
      (attempt < 3 && GH_TRANSIENT.test(`HTTP ${status} ${run.stderr ?? ""}`)
        ? Number(process.env.GH_FIRST_DELAY ?? 5) * 2 ** attempt
        : undefined);
    if (wait === undefined)
      fail(
        `${method} ${path}: ${(run.stderr ?? "").trim() || `gh exited ${run.status}`}`,
      );
    if (waited + wait > RATE_LIMIT_WAIT || attempt >= 5)
      throw new RateLimited(
        `${method} ${path}: GitHub's rate limit (HTTP ${status}) has not cleared within ${RATE_LIMIT_WAIT} seconds.`,
      );
    console.log(
      `${method} ${path}: GitHub's rate limit (HTTP ${status}); calling again in ${wait} seconds.`,
    );
    waited += wait;
    Bun.sleepSync(wait * 1000);
  }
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

/**
 * The marker branches, read over git, not the REST API: the marker's repository is public, so
 * this spends none of the token's REST quota (1,000 requests an hour for a repository's workflow
 * token), and the check on a pull request with no freeze makes no REST call at all. Git retries a
 * failed read; only if git keeps failing does it read through the API.
 */
function markerRefs(): { ref: string }[] {
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = spawnSync(
      "git",
      [
        "ls-remote",
        `https://github.com/${markerRepository}.git`,
        `refs/heads/${prefix}*`,
      ],
      // Never a prompt for credentials: the repository is public.
      { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
    );
    if (run.status === 0) return lsRemoteRefs(run.stdout);
    console.log(
      // not a download: the message names the read this loop tries 3 times
      `git ls-remote ${markerRepository}: ${(run.stderr ?? "").trim() || `exited ${run.status}`}`,
    );
    if (attempt < 2) Bun.sleepSync(5000 * (attempt + 1));
  }
  return (api(`repos/${markerRepository}/git/matching-refs/heads/${prefix}`) ??
    []) as { ref: string }[];
}

/**
 * The pull request, from the event that started this run when it is that pull request's (its
 * number, head, base and labels, as GitHub sent them: no REST call). A label change starts a run
 * of its own, so its labels are the ones that run sees, and the sweep starts again the latest run
 * for a head. Only without that payload (run by hand) does it read through the API.
 */
function readPull(number: string): Pull | undefined {
  const path = process.env.GITHUB_EVENT_PATH;
  const event = path
    ? (JSON.parse(readFileSync(path, "utf8")) as { pull_request?: Pull })
    : {};
  if (event.pull_request?.number === Number(number)) return event.pull_request;
  return api(`repos/${repository}/pulls/${number}`) as Pull | undefined;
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
 * dispatch (scripts/bot-pr-checks.ts), and re-running that run keeps its pull request's number. A
 * check that runs on pull_request_target (its workflow file is main's, never the pull request's) is
 * listed too: a run of that event is on the pull request's head, as a pull_request run is.
 */
function checkRuns(heads: Set<string>): Run[] {
  const runs: Run[] = [];
  for (const event of [
    "pull_request",
    "pull_request_target",
    "workflow_dispatch",
  ]) {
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

/**
 * Whether each of this repository's release PRs has its images and release files published now,
 * read from the registry (no REST call). Only in the repository the releases come from.
 */
async function releasesPublished(pulls: Pull[]): Promise<Map<number, boolean>> {
  const out = new Map<number, boolean>();
  if (markerRepository !== repository) return out;
  for (const pull of pulls) {
    const tag = releaseTag(pull, repository);
    if (!tag) continue;
    try {
      await published(tag);
      out.set(pull.number, true);
      console.log(`${repository}#${pull.number}: ${tag} is published.`);
    } catch (error) {
      out.set(pull.number, false);
      const why = error instanceof Error ? error.message : String(error);
      console.log(
        error instanceof NotPublished
          ? `${repository}#${pull.number}: ${tag} is not published yet: ${why}`
          : `::warning::${repository}#${pull.number}: could not read whether ${tag} is published: ${why}`,
      );
    }
  }
  return out;
}

/** The release PR's Desktop upgrade, run again once its images are there (upgradeToRunAgain). */
function upgradeAgain(pull: Pull) {
  const runs = ((
    api(
      `repos/${repository}/actions/workflows/${UPGRADE_WORKFLOW}/runs?event=pull_request&head_sha=${pull.head.sha}&per_page=20`,
    ) as { workflow_runs?: Run[] } | undefined
  )?.workflow_runs ?? []) as Run[];
  const run = upgradeToRunAgain(runs);
  if (!run) return;
  write(`repos/${repository}/actions/runs/${run.id}/rerun-failed-jobs`, "POST");
  console.log(
    `${repository}#${pull.number}: its Desktop upgrade failed before its images were published, so it runs again.`,
  );
}

async function sweep(version: string | undefined) {
  const pulls = openPulls();
  const runs = checkRuns(new Set(pulls.map((pull) => pull.head.sha)));
  const ready = await releasesPublished(pulls);
  const again = stale(pulls, runs, repository, version, ready);
  for (const { pull, run } of again) {
    write(`repos/${repository}/actions/runs/${run.id}/rerun`, "POST");
    console.log(
      `${repository}#${pull.number}: its check said ${run.conclusion}, so it runs again.`,
    );
  }
  for (const pull of pulls) if (ready.get(pull.number)) upgradeAgain(pull);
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
  try {
    await main(command, rest);
  } catch (error) {
    if (!(error instanceof RateLimited)) throw error;
    // GitHub's quota, not the freeze: never a held pull request. The check fails only when it has
    // neither the API nor the event's copy (it says why, and a rerun decides it). Switching the
    // freeze on or off fails loudly, so nobody takes it as done. The sweep and sync run again
    // within 15 minutes.
    if (command === "check")
      fail(
        `${error.message} The freeze is on, and this could not read the pull request to decide; run the check again.`,
      );
    if (command === "on" || command === "off")
      fail(`${error.message} The freeze was not switched; run it again.`);
    console.log(`::warning::${error.message} The next sweep tries again.`);
  }
}

async function main(command: string | undefined, rest: string[]) {
  if (command === "check" && rest.length === 1) {
    // The marker first, over git: with no freeze the check passes with no REST call at all.
    const version = frozenFor();
    if (!version) {
      console.log(verdict({} as Pull, repository, undefined).message);
      return;
    }
    // From the event on a pull request's own run: no REST call there either.
    const pull = readPull(rest[0] as string);
    if (!pull) fail(`${repository}#${rest[0]} does not exist.`);
    const result = verdict(pull, repository, version);
    if (!result.pass) fail(result.message);
    console.log(result.message);
  } else if (command === "on" && rest.length === 1) {
    const version = rest[0] as string;
    if (!VERSION.test(version))
      fail(`${version} is not a stable version such as v1.2.17.`);
    setMarker(version);
    await sweep(dryRun ? version : frozenFor());
  } else if (command === "off" && rest.length === 0) {
    clearMarkers();
    await sweep(dryRun ? undefined : frozenFor());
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
      await sweep(dryRun ? undefined : frozenFor());
    } else {
      console.log(
        version
          ? `Frozen for ${version}; ${latest ?? "no release"} is Latest.`
          : "No release is in progress.",
      );
      await sweep(version);
    }
  } else if (command === "sweep" && rest.length === 0) {
    await sweep(frozenFor());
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
