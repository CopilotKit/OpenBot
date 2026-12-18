#!/usr/bin/env bun
/**
 * Publish release's `classify`: whether a push to main or a release branch is a release, decided
 * from the merged pull request rather than from the commit message, because a commit message is
 * something anybody can write.
 *
 * It was a github-script step until 17 Dec 2026, when GitHub's API timed out connecting once
 * (run 50128164068: "HttpError: Connect Timeout Error", answered as a 500 after 10 s) and github-script's
 * client, which tries nothing again unless told to, failed the run. It now asks through
 * scripts/fetch-retry.ts, like every CI script's request: a timeout, a dropped connection or a 5xx
 * is tried again with full-jitter backoff, a rate limit is waited out as GitHub asks, and anything
 * else (a 404, a 401) fails at once with GitHub's own answer.
 *
 *   bun scripts/release-classify.ts
 *
 * Reads GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, GH_TOKEN and GITHUB_API_URL (the runner's own
 * names), and writes is_release, version, prerelease and final_from_candidate to GITHUB_OUTPUT.
 */
import { appendFileSync } from "node:fs";
import { fetchWithRetry } from "./fetch-retry";

/** The fields of "List pull requests associated with a commit" this reads. */
export type Pull = {
  base: { ref: string };
  head: { ref: string; repo: { full_name: string } | null };
  merged_at: string | null;
  merge_commit_sha: string | null;
  labels: { name: string }[];
};

export type Verdict =
  | { release: false; why: string }
  | {
      release: true;
      version: string;
      prerelease: boolean;
      finalFromCandidate: boolean;
    }
  /** A labelled release PR merged into a branch its version can't be released from. */
  | { release: "refused"; message: string };

/**
 * The decision, from the pull requests GitHub associates with the pushed commit. `branch` is the
 * pushed branch without `refs/heads/`, `repository` is owner/repo.
 */
export function classify(
  pulls: Pull[],
  {
    repository,
    branch,
    sha,
  }: { repository: string; branch: string; sha: string },
): Verdict {
  // The PR must have merged into the branch that was pushed, as this very commit. A PR that merged
  // somewhere else and only shares the commit is not this release.
  const pull = pulls.find(
    (candidate) =>
      candidate.base.ref === branch &&
      candidate.merged_at !== null &&
      candidate.merge_commit_sha === sha,
  );
  // Not a merge commit of a reviewed PR. That is most pushes; it is not an error.
  if (!pull) return { release: false, why: "Not a release commit." };
  // A release branch name is not enough on its own: a fork can open a PR from a branch with any
  // name it likes. The branch must be in this repository and the PR must carry the label, which
  // only somebody with write access can add. The name allows a candidate or beta suffix, written
  // the same way `scripts/release-version.ts` reads it.
  const match =
    /^release\/publish\/(v(\d+)\.(\d+)\.\d+(-(rc|beta)\.[1-9]\d*)?)$/.exec(
      pull.head.ref,
    );
  const trusted =
    match !== null &&
    pull.head.repo?.full_name === repository &&
    pull.labels.some((label) => label.name === "release");
  if (!trusted || !match)
    return { release: false, why: "Not a release commit." };
  const [, version, major, minor, suffix] = match as unknown as [
    string,
    string,
    string,
    string,
    string | undefined,
  ];
  const prerelease = suffix !== undefined;
  // A version belongs to one branch. A stable release merges into main. A candidate or beta merges
  // into the `release/X.Y` branch its own version names, so 0.3.0-rc.2 can only come from
  // `release/0.3`. A stable version on that branch is the final cut from a candidate, which gets
  // the extra check in `verify`. A labelled release PR anywhere else was opened against the wrong
  // branch, and that is a mistake to stop on, not a push to ignore.
  const ownBranch = `release/${major}.${minor}`;
  if (!prerelease && branch === "main")
    return { release: true, version, prerelease, finalFromCandidate: false };
  if (prerelease && branch === ownBranch)
    return { release: true, version, prerelease, finalFromCandidate: false };
  if (!prerelease && branch === ownBranch)
    return { release: true, version, prerelease, finalFromCandidate: true };
  return {
    release: "refused",
    message:
      `${version} was merged into ${branch}, but it can only be released from ` +
      (prerelease ? ownBranch : `main or ${ownBranch}`) +
      ".",
  };
}

/** The pull requests GitHub associates with a commit, through scripts/fetch-retry.ts. */
export async function pullsOf(
  repository: string,
  sha: string,
  env: Record<string, string | undefined> = process.env,
): Promise<Pull[]> {
  const api = (env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/$/,
    "",
  );
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  const response = await fetchWithRetry(
    `${api}/repos/${repository}/commits/${sha}/pulls?per_page=100`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "openbot-release-classify",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    },
  );
  const body = await response.text();
  if (!response.ok)
    throw new Error(
      `GitHub answered HTTP ${response.status} for ${repository}'s pull requests at ${sha}: ${body.slice(0, 500)}`,
    );
  return JSON.parse(body) as Pull[];
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const sha = process.env.GITHUB_SHA ?? "";
  const ref = process.env.GITHUB_REF ?? "";
  const output = process.env.GITHUB_OUTPUT;
  if (!repository || !sha || !ref) {
    console.log(
      "::error::GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_REF must be set.",
    );
    process.exit(1);
  }
  const set = (name: string, value: string) => {
    if (output) appendFileSync(output, `${name}=${value}\n`);
    else console.log(`${name}=${value}`);
  };
  // The branch that was pushed, without its `refs/heads/` prefix.
  const branch = ref.replace(/^refs\/heads\//, "");
  let pulls: Pull[];
  try {
    pulls = await pullsOf(repository, sha);
  } catch (error) {
    console.log(
      `::error::Could not read the pull requests of ${sha}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  const verdict = classify(pulls, { repository, branch, sha });
  if (verdict.release === "refused") {
    console.log(`::error::${verdict.message}`);
    process.exit(1);
  }
  if (verdict.release === false) {
    set("is_release", "false");
    set("version", "");
    set("prerelease", "false");
    set("final_from_candidate", "false");
    console.log(verdict.why);
  } else {
    set("is_release", "true");
    set("version", verdict.version);
    set("prerelease", String(verdict.prerelease));
    set("final_from_candidate", String(verdict.finalFromCandidate));
    console.log(`Releasing ${verdict.version} from ${branch}.`);
  }
}
