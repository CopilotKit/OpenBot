#!/usr/bin/env bun
/**
 * The refs a release publishes, created the moment its release PR merges, and a pull request's
 * wait for them.
 *
 * A workflow's GITHUB_TOKEN cannot create a ref whose commit's `.github/workflows` differ from the
 * default branch's: GitHub answers 403 "Resource not accessible by integration" to the REST API and
 * "refusing to allow a GitHub App to create or update workflow" to a push, whatever `contents: write`
 * says. A release commit's workflows match main's only until the next pull request that changes
 * one merges. v1.2.15's tag was created at the end of its publish, by then main had moved seven
 * workflow-changing commits past it, and the tag was refused. Every earlier release and candidate
 * was tagged while its workflows still matched main's, which is the only reason they worked.
 *
 * So the refs are made first, by `release refs` in publish-release.yml, while the release commit
 * is still main's tip, and CI's `verify` on a pull request holds one that changes a workflow until
 * they exist.
 *
 *   bun scripts/release-refs.ts create <sha> <ref>...
 *     Each ref, at <sha>, through the API. One that already names <sha> is left as it is, so a
 *     re-run is safe; one that names another commit is an error. A 403 is explained: the two
 *     workflow trees, and how a person creates the ref instead.
 *
 *   bun scripts/release-refs.ts freeze <base-sha> <head-sha>
 *     For a pull request's run: <base-sha> is main's current tip and <head-sha> the run's merge
 *     commit. When <base-sha> is a release PR's merge and <head-sha> changes `.github/workflows`,
 *     wait until that release's tag exists. Anything else passes at once.
 *
 * GITHUB_REPOSITORY names the repository. Everything else goes through `gh api`, by way of
 * scripts/gh.sh. With RELEASE_REFS_GIT=1 (CI's `verify`), `freeze` reads <base-sha>'s title over
 * git, one shallow fetch from origin, so a pull request's common path spends no API request; it
 * falls back to the API when git cannot.
 */
import { spawnSync } from "node:child_process";
import { GH } from "./gh";

type Answer =
  | { ok: true; body: string }
  | { ok: false; status: number | null; message: string };

function api(args: string[], token?: string): Answer {
  const [bash, ...gh] = GH as [string, ...string[]];
  const run = spawnSync(bash, [...gh, "api", ...args], {
    encoding: "utf8",
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
  });
  if (run.status === 0) return { ok: true, body: run.stdout };
  const status = /\(HTTP (\d{3})\)/.exec(run.stderr ?? "");
  return {
    ok: false,
    status: status ? Number(status[1]) : null,
    message: (run.stderr ?? "").trim() || `gh exited ${run.status}`,
  };
}

function fail(message: string): never {
  console.log(`::error::${message}`);
  process.exit(1);
}

const repository = process.env.GITHUB_REPOSITORY ?? "";

/** The tree `.github/workflows` has at a commit or branch, or "none". */
function workflowsTree(ref: string): string {
  const answer = api([`repos/${repository}/contents/.github?ref=${ref}`]);
  if (!answer.ok) {
    if (answer.status === 404) return "none";
    fail(`Could not read .github at ${ref}: ${answer.message}`);
  }
  const entries = JSON.parse(answer.body) as { name: string; sha: string }[];
  return entries.find((entry) => entry.name === "workflows")?.sha ?? "none";
}

function defaultBranch(): string {
  const answer = api([`repos/${repository}`]);
  if (!answer.ok) fail(`Could not read ${repository}: ${answer.message}`);
  return (JSON.parse(answer.body) as { default_branch: string }).default_branch;
}

/** The commit a ref names, or undefined when there is no such ref. */
function refTarget(ref: string): string | undefined {
  const answer = api([
    `repos/${repository}/git/ref/${ref.replace(/^refs\//, "")}`,
  ]);
  if (answer.ok)
    return (JSON.parse(answer.body) as { object: { sha: string } }).object.sha;
  if (answer.status === 404) return undefined;
  fail(`Could not read ${ref}: ${answer.message}`);
}

function create(sha: string, refs: string[]) {
  for (const ref of refs) {
    const target = refTarget(ref);
    if (target === sha) {
      console.log(`${ref} already names ${sha}.`);
      continue;
    }
    if (target !== undefined)
      fail(
        `${ref} already names ${target}, not ${sha}. A version is published from one commit.`,
      );
    const post = [
      "-X",
      "POST",
      `repos/${repository}/git/refs`,
      "-f",
      `ref=${ref}`,
      "-f",
      `sha=${sha}`,
    ];
    const answer = api(post);
    if (answer.ok) {
      console.log(`Created ${ref} at ${sha}.`);
      continue;
    }
    // A release is published from its release branch while main stays open, so main's workflows
    // may have moved on since the branch was cut. The CI App's token, which holds the workflows
    // permission, may still create the ref (RELEASE_REFS_WORKFLOWS_TOKEN, publish-release.yml's
    // `release refs`).
    const workflowsToken = process.env.RELEASE_REFS_WORKFLOWS_TOKEN;
    if (answer.status === 403 && workflowsToken) {
      const again = api(post, workflowsToken);
      if (again.ok) {
        console.log(
          `Created ${ref} at ${sha} with the CI App's token: this run's token was refused, as main's .github/workflows have moved on since the release branch was cut.`,
        );
        continue;
      }
      fail(`Could not create ${ref} with the CI App's token: ${again.message}`);
    }
    if (answer.status === 403) {
      const branch = defaultBranch();
      const theirs = workflowsTree(branch);
      const ours = workflowsTree(sha);
      fail(
        `GitHub refused to create ${ref} at ${sha} with this run's token (HTTP 403). ` +
          `A GITHUB_TOKEN cannot create a ref whose commit's .github/workflows differ from ` +
          `${branch}'s: ${branch} has ${theirs}, ${sha} has ${ours}. ` +
          (theirs === ours
            ? "They match, so the refusal is something else: read the message below. "
            : `${branch} has moved past the release with a workflow change. `) +
          `To finish the release, create it with your own credentials ` +
          `(git push origin ${sha}:${ref}) and re-run the failed jobs. ${answer.message}`,
      );
    }
    fail(`Could not create ${ref}: ${answer.message}`);
  }
}

const VERSION = String.raw`v\d+\.\d+\.\d+(?:-(?:rc|beta)\.[1-9]\d*)?`;
/**
 * A release PR's commit, by its title: GitHub's for a merge commit, which names the PR's branch (the
 * only way to merge since 24 Dec 2026), or the PR's own title, which a squash took.
 */
const RELEASE_TITLES = [
  new RegExp(
    `^Merge pull request #(?<number>\\d+) from [^/]+/release/publish/(?<version>${VERSION})$`,
  ),
  new RegExp(`^Release (?<version>${VERSION}) \\(#(?<number>\\d+)\\)$`),
];

/** A commit's title over git (a shallow fetch of that commit), or undefined. */
function gitTitle(sha: string): string | undefined {
  if (process.env.RELEASE_REFS_GIT !== "1" || !/^[0-9a-f]{40}$/.test(sha))
    return undefined;
  const git = (args: string[]) =>
    spawnSync("git", args, { encoding: "utf8", timeout: 60_000 });
  if (git(["cat-file", "-e", `${sha}^{commit}`]).status !== 0)
    git([
      // not a download: optional, with a limit of a minute; a commit out of reach is read from the API instead
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      "origin",
      sha,
    ]);
  const log = git(["log", "-1", "--format=%s", sha]);
  return log.status === 0 ? log.stdout.trim() : undefined;
}

async function freeze(base: string, head: string) {
  let title = gitTitle(base);
  if (title === undefined) {
    const commit = api([`repos/${repository}/commits/${base}`]);
    if (!commit.ok) fail(`Could not read ${base}: ${commit.message}`);
    title = (
      JSON.parse(commit.body) as { commit: { message: string } }
    ).commit.message.split("\n")[0];
  }
  const release = RELEASE_TITLES.map((form) => form.exec(title ?? "")).find(
    Boolean,
  )?.groups;
  if (!release) {
    console.log("This merge is not behind a release.");
    return;
  }
  const { version, number } = release;
  // A title is something anybody can write; the release is the PR from its own branch, with the
  // label only a maintainer can add, as publish-release.yml's `classify` decides it.
  const pull = api([`repos/${repository}/pulls/${number}`]);
  if (!pull.ok) fail(`Could not read #${number}: ${pull.message}`);
  const pr = JSON.parse(pull.body) as {
    head: { ref: string; repo: { full_name: string } | null };
    labels: { name: string }[];
  };
  if (
    pr.head.ref !== `release/publish/${version}` ||
    pr.head.repo?.full_name !== repository ||
    !pr.labels.some((label) => label.name === "release")
  ) {
    console.log(`#${number} is not a release PR.`);
    return;
  }
  if (workflowsTree(base) === workflowsTree(head)) {
    console.log(
      `Behind ${version}, but this merge changes no workflow, so its refs can be created after it.`,
    );
    return;
  }
  const waitSeconds = Number(process.env.RELEASE_REFS_WAIT_SECONDS ?? "600");
  const pollSeconds = Number(process.env.RELEASE_REFS_POLL_SECONDS ?? "15");
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    const target = refTarget(`refs/tags/${version}`);
    if (target === base) {
      console.log(`${version} is tagged, so this workflow change can merge.`);
      return;
    }
    if (target !== undefined)
      fail(`${version} names ${target}, not the release commit ${base}.`);
    if (Date.now() >= deadline)
      fail(
        `${version} merged at ${base} and is not tagged yet. This merge changes .github/workflows, ` +
          `and once it lands GitHub refuses the release's refs to the workflow's token, so it waits ` +
          `for Publish release's \`release refs\` job. Re-run this check once ${version} is tagged.`,
      );
    console.log(
      `Waiting for ${version}'s tag before a workflow change merges past it.`,
    );
    await Bun.sleep(pollSeconds * 1000);
  }
}

if (import.meta.main) {
  if (!repository) fail("GITHUB_REPOSITORY is not set.");
  const [command, ...rest] = process.argv.slice(2);
  if (command === "create" && rest.length >= 2) {
    const [sha, ...refs] = rest;
    if (!/^[0-9a-f]{40}$/.test(sha ?? ""))
      fail(`${sha} is not a full commit SHA.`);
    for (const ref of refs)
      if (!/^refs\/(tags|heads)\/\S+$/.test(ref))
        fail(`${ref} is not a full ref name.`);
    create(sha as string, refs);
  } else if (command === "freeze" && rest.length === 2) {
    await freeze(rest[0] as string, rest[1] as string);
  } else {
    fail(
      "Usage: release-refs.ts create <sha> <ref>... | release-refs.ts freeze <base-sha> <head-sha>",
    );
  }
}
