/**
 * A file of this repository at a release tag or a commit, read from git: never over
 * raw.githubusercontent.com.
 *
 * On 10 Dec 2026 a CI job read a release's api/openapi.yaml with `curl --retry 3` from
 * raw.githubusercontent.com, the connection failed (curl's exit 7, which --retry alone does not
 * retry), and a main branch went red on a file that was in git all along. A checkout with the tag or
 * commit reads it with no network; a shallow CI checkout fetches just those tags or commits (one
 * `git fetch --depth 1`, retried), then reads them from git. scripts/ci-downloads.test.ts refuses a
 * raw.githubusercontent.com read of this repository anywhere in CI.
 *
 * Usage: bun scripts/git-file.ts <tag or commit> <path> <file to write>
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

/** `limit`: seconds before the command is stopped, and reported as failed (exit 124). */
export type GitRun = (
  args: string[],
  limit?: number,
) => {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export function gitIn(directory: string): GitRun {
  return (args, limit) => {
    const done = Bun.spawnSync(["git", "-C", directory, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      ...(limit === undefined ? {} : { timeout: limit * 1000 }),
    });
    const stopped = done.exitCode === null;
    return {
      exitCode: stopped ? 124 : done.exitCode,
      stdout: done.stdout.toString(),
      stderr: stopped
        ? `${done.stderr.toString()}stopped after ${limit} s with no answer`
        : done.stderr.toString(),
    };
  };
}

function has(git: GitRun, ref: string): boolean {
  return (
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).exitCode === 0
  );
}

function refspec(ref: string): string {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const tag = ref.replace(/^refs\/tags\//, "");
  return `+refs/tags/${tag}:refs/tags/${tag}`;
}

/**
 * Makes each tag or commit readable: those the checkout already has cost nothing; the rest come in
 * one fetch, shallow where the checkout is shallow (so a full clone stays full), tried up to five
 * times, each after a random wait up to 2, 4, 8 and 16 seconds (full jitter), so the jobs a GitHub
 * blip failed together don't fetch again together. Throws when a ref still cannot be read.
 *
 * Each try is stopped after `limit` seconds (60): a stalled connection otherwise fails only after
 * curl's 300 s, and the step's own limit ends the job before a second try (main's "API spec", 19 Dec
 * 2026: one try stalled 5 minutes, then the step was cancelled). A healthy fetch of one tag or commit
 * takes seconds, as curl's stall cut-off for CI's downloads assumes (.github/actions/cached-tool).
 */
export function fetchRefs(
  refs: string[],
  git: GitRun = gitIn(ROOT),
  wait: (seconds: number) => void = (seconds) => Bun.sleepSync(seconds * 1000),
  random: () => number = Math.random,
  limit = 60,
): void {
  const missing = [...new Set(refs)].filter((ref) => !has(git, ref));
  if (missing.length === 0) return;
  const shallow =
    git(["rev-parse", "--is-shallow-repository"]).stdout.trim() === "true";
  const args = [
    // retried: up to five tries below, each with its limit, with full jitter
    "fetch",
    "--no-tags",
    ...(shallow ? ["--depth", "1"] : []),
    "origin",
    ...missing.map(refspec),
  ];
  const tries = 5;
  let last = "";
  for (let attempt = 1; attempt <= tries; attempt++) {
    const done = git(args, limit);
    if (done.exitCode === 0) break;
    last = done.stderr.trim();
    if (attempt < tries) {
      console.error(
        `git ${args.join(" ")} failed (try ${attempt} of ${tries}): ${last}`,
      );
      wait(2 ** attempt * random());
    }
  }
  const still = missing.filter((ref) => !has(git, ref));
  if (still.length > 0)
    throw new Error(
      `No ${still.join(", ")} to read after ${tries} fetches: ${last}`,
    );
}

/** The file's text at the ref, fetching the ref first when needed; undefined when it has no such file. */
export function fileAt(
  ref: string,
  path: string,
  git: GitRun = gitIn(ROOT),
): string | undefined {
  fetchRefs([ref], git);
  return readFileAt(ref, path, git);
}

/**
 * The file's text at a ref the checkout already holds, or undefined when it has no such file. Git
 * only, never the network, for tests: a ref that is not there is an error saying to fetch it in a
 * CI step before the tests (`fetchRefs`, retried).
 */
export function readFileAt(
  ref: string,
  path: string,
  git: GitRun = gitIn(ROOT),
): string | undefined {
  if (!has(git, ref))
    throw new Error(
      // not a download: the message names the fetch a person runs
      `${ref} is not in this checkout. A test reads git only: fetch it in a CI step before the tests (fetchRefs in scripts/git-file.ts, retried), or locally with \`git fetch origin ${ref}\`.`,
    );
  const shown = git(["show", `${ref}:${path}`]);
  if (shown.exitCode === 0) return shown.stdout;
  if (/does not exist|exists on disk, but not in/.test(shown.stderr))
    return undefined;
  throw new Error(`git show ${ref}:${path}: ${shown.stderr.trim()}`);
}

if (import.meta.main) {
  const [ref, path, out] = process.argv.slice(2);
  if (!ref || !path || !out) {
    console.error(
      "Usage: bun scripts/git-file.ts <tag or commit> <path> <file to write>",
    );
    process.exit(2);
  }
  const text = fileAt(ref, path);
  if (text === undefined) {
    console.error(`::error::${ref} has no ${path}.`);
    process.exit(1);
  }
  writeFileSync(out, text);
  console.log(`${out}: ${ref}:${path}, read from git.`);
}
