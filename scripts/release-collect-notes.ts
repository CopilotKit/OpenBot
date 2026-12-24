/**
 * The release notes of the pull requests a release ships, read from their descriptions.
 *
 * A release ships every pull request merged since the previous stable release. That release is the
 * highest stable tag below the new version, found by its number and not by ancestry: a final is
 * tagged on its `release/X.Y` branch, which reaches main's history only once its merge back lands
 * (merged back as a squash, before 24 Dec 2026, it never did). The notes start where that tag and
 * this commit's history part (their merge base): the commit the release branch was cut from, or the
 * tag itself once it is merged back. A patch (X.Y.1 and later) is not merged onto its branch: Create
 * release PR adds one commit, "Bring main at <sha> into release/X.Y for vX.Y.Z", whose tree is main's
 * at that commit. So when the previous tag's own line of first parents holds such a commit, the
 * notes start at the main commit it names, which is what that release shipped; otherwise the second
 * patch on a branch would repeat the first patch's notes. Every commit after it along this commit's
 * first parents, which on main are the merge commits of its pull requests and never a pull request's
 * own commits or the release branch's, is matched to the pull request that merged it (the one whose
 * merge commit it is), and that pull request's description is read for its `## Changelog` note
 * (scripts/release-notes.ts).
 *
 * The release system's own pull requests (the release PRs, the merge back after a final, and the
 * one that runs main's images again) carry no note and are skipped. They are told by who opened
 * them and from where, never by anything a person types: opened by one of the release workflows'
 * accounts (RELEASE_AUTHORS in scripts/release-notes.ts: the workflow token's or the CI App's),
 * from a branch of this repository named the way the release workflows name theirs.
 */

import { GH } from "./gh";
import { type Group, parseNote, RELEASE_AUTHORS } from "./release-notes";
import { parseVersion } from "./release-version";

/** A merged pull request, as `GET /repos/{repo}/commits/{sha}/pulls` describes it. */
export type ApiPull = {
  number: number;
  title: string;
  html_url: string;
  body: string | null;
  user: { login: string } | null;
  head: { ref: string; repo: { full_name: string } | null };
  merged_at: string | null;
  merge_commit_sha: string | null;
};

export type CollectDeps = {
  /** Every tag of the repository. */
  tags: () => string[];
  /** Where two commits' histories part. */
  mergeBase: (a: string, b: string) => string;
  /**
   * The commits after `base` up to `head` along first parents, or every one up to `head` when base
   * is undefined.
   */
  commits: (base: string | undefined, head: string) => string[];
  /**
   * The subjects of the commits after `base` up to `head` along first parents, newest first, or of
   * every one up to `head` when base is undefined.
   */
  subjects: (
    base: string | undefined,
    head: string,
  ) => { sha: string; subject: string }[];
  /** The pull requests GitHub associates with a commit. */
  pullsOf: (sha: string) => ApiPull[];
  /** A file's text at a commit, or undefined when it isn't there. */
  show: (ref: string, path: string) => string | undefined;
};

export type Collected = {
  /** The stable release the notes start after, or undefined for the first one. */
  previousTag?: string;
  /**
   * When this version already has a candidate or beta: the first of them, and CHANGELOG.md on the
   * commit it was cut from. A candidate writes its notes under `## Unreleased` on its release
   * branch, so the next candidate or the final reads what was there before the release line began
   * from here, not from its own branch, and collects every note again without counting one twice.
   */
  startedFrom?: { tag: string; changelog?: string };
  /** Pull requests with a note, oldest merge first. */
  notes: { pull: ApiPull; groups: Group[] }[];
  /** Pull requests whose note says none. */
  none: ApiPull[];
  /** Pull requests whose note is missing or can't be read, and why. */
  problems: { pull: ApiPull; problems: string[] }[];
  /** The release system's own pull requests. */
  skipped: ApiPull[];
  /**
   * Pull requests merged before notes moved into descriptions, with no note there: theirs were
   * written under `## Unreleased` in CHANGELOG.md, which the release reads as well.
   */
  before: ApiPull[];
  /** Commits no merged pull request accounts for, such as a direct push. */
  withoutPull: string[];
};

/**
 * The module that reads notes from descriptions. A pull request merged onto a tree without it was
 * merged before notes moved there, and its note, if it needed one, is under `## Unreleased`.
 */
export const NOTES_MODULE = "scripts/release-notes.ts";

const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const compare = (a: number[], b: number[]) => {
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
};

/** The highest stable `vX.Y.Z` tag below `version`, by number. */
export function previousStableTag(
  tags: string[],
  version: string,
): string | undefined {
  const target = parseVersion(version);
  const core = [target.major, target.minor, target.patch];
  let best: { tag: string; parts: number[] } | undefined;
  for (const tag of tags) {
    const match = STABLE_TAG.exec(tag);
    if (!match) continue;
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (compare(parts, core) >= 0) continue;
    if (!best || compare(parts, best.parts) > 0) best = { tag, parts };
  }
  return best?.tag;
}

/** The first candidate or beta of `version` (X.Y.Z), betas before candidates, or undefined. */
export function firstPrerelease(
  tags: string[],
  version: string,
): string | undefined {
  const target = parseVersion(version);
  const core = `${target.major}.${target.minor}.${target.patch}`;
  const pattern = new RegExp(
    `^v${core.replaceAll(".", "\\.")}-(beta|rc)\\.([1-9]\\d*)$`,
  );
  const found = tags
    .map((tag) => ({ tag, match: pattern.exec(tag) }))
    .filter(
      (entry): entry is { tag: string; match: RegExpExecArray } =>
        entry.match !== null,
    )
    .sort(
      (a, b) =>
        (a.match[1] === b.match[1] ? 0 : a.match[1] === "beta" ? -1 : 1) ||
        Number(a.match[2]) - Number(b.match[2]),
    );
  return found[0]?.tag;
}

/** The release workflows' own branches: a release PR, a merge back, main's images again. */
const RELEASE_SYSTEM_BRANCH =
  /^(release\/publish\/v\d+\.\d+\.\d+(-(rc|beta)\.[1-9]\d*)?|merge-back\/v\d+\.\d+\.\d+|main-images\/v\d+\.\d+\.\d+(-(rc|beta)\.[1-9]\d*)?)$/;

/** Whether the release system opened this pull request, by its author and its branch. */
export function isReleaseSystemPull(
  pull: ApiPull,
  repository: string,
): boolean {
  return (
    RELEASE_AUTHORS.includes(pull.user?.login ?? "") &&
    (pull.head.repo?.full_name ?? "").toLowerCase() ===
      repository.toLowerCase() &&
    RELEASE_SYSTEM_BRANCH.test(pull.head.ref)
  );
}

/** The subject Create release PR gives the commit that brings main's tree into a release branch. */
const BROUGHT_FROM_MAIN =
  /^Bring main at ([0-9a-f]{40}) into release\/\d+\.\d+ for v\d+\.\d+\.\d+/;

/**
 * Where the notes after `previousTag` start. That is the merge base of the tag and `head`, unless
 * the tag's release brought main's tree into its branch (a patch): then it is the main commit the
 * newest such commit names, when that commit is in `head`'s history. Once the tag is merged back it
 * is in `head`'s history, the merge base is the tag and nothing lies between them, so the tag's own
 * line of first parents is read instead: it runs down its release branch to the cut and on along
 * main's first parents, where no such commit ever is.
 */
export function notesBase(
  previousTag: string,
  head: string,
  deps: Pick<CollectDeps, "mergeBase" | "subjects">,
): string {
  const base = deps.mergeBase(previousTag, head);
  const between = deps.subjects(base, previousTag);
  const line =
    between.length > 0 ? between : deps.subjects(undefined, previousTag);
  for (const { subject } of line) {
    const brought = BROUGHT_FROM_MAIN.exec(subject)?.[1];
    if (!brought) continue;
    return deps.mergeBase(brought, head) === brought ? brought : base;
  }
  return base;
}

/** The notes of every pull request the release of `version` at `head` ships. */
export function collectNotes(
  version: string,
  head: string,
  repository: string,
  deps: CollectDeps,
): Collected {
  const tags = deps.tags();
  const previousTag = previousStableTag(tags, version);
  const base = previousTag ? notesBase(previousTag, head, deps) : undefined;
  const first = firstPrerelease(tags, version);
  const pulls = new Map<number, ApiPull>();
  const withoutPull: string[] = [];
  for (const sha of deps.commits(base, head)) {
    const merged = deps
      .pullsOf(sha)
      .filter(
        (pull) => pull.merged_at !== null && pull.merge_commit_sha === sha,
      );
    if (merged.length === 0) withoutPull.push(sha);
    for (const pull of merged) pulls.set(pull.number, pull);
  }
  const ordered = [...pulls.values()].sort(
    (a, b) =>
      (a.merged_at ?? "").localeCompare(b.merged_at ?? "") ||
      a.number - b.number,
  );
  const collected: Collected = {
    previousTag,
    startedFrom: first
      ? { tag: first, changelog: deps.show(`${first}^`, "CHANGELOG.md") }
      : undefined,
    notes: [],
    none: [],
    problems: [],
    skipped: [],
    before: [],
    withoutPull,
  };
  for (const pull of ordered) {
    if (isReleaseSystemPull(pull, repository)) {
      collected.skipped.push(pull);
      continue;
    }
    const note = parseNote(pull.body);
    if (note.kind === "notes") {
      collected.notes.push({ pull, groups: note.groups });
    } else if (
      pull.merge_commit_sha &&
      deps.show(`${pull.merge_commit_sha}^`, NOTES_MODULE) === undefined
    ) {
      // Merged onto a tree that did not read notes from descriptions yet.
      collected.before.push(pull);
    } else if (note.kind === "none") {
      collected.none.push(pull);
    } else if (note.kind === "missing") {
      collected.problems.push({
        pull,
        problems: ["Its description has no note under ## Changelog."],
      });
    } else {
      collected.problems.push({ pull, problems: note.problems });
    }
  }
  return collected;
}

function exec(cmd: string[], cwd: string): string {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

/** Git in `root`, and the GitHub API through `gh` (GH_TOKEN). */
export function liveCollectDeps(root: string, repository: string): CollectDeps {
  return {
    tags: () =>
      exec(["git", "tag", "--list"], root).split("\n").filter(Boolean),
    mergeBase: (a, b) => exec(["git", "merge-base", a, b], root).trim(),
    commits: (base, head) =>
      exec(
        ["git", "rev-list", "--first-parent", base ? `${base}..${head}` : head],
        root,
      )
        .split("\n")
        .filter(Boolean),
    subjects: (base, head) =>
      exec(
        [
          "git",
          "log",
          "--first-parent",
          "--format=%H %s",
          base ? `${base}..${head}` : head,
        ],
        root,
      )
        .split("\n")
        .filter(Boolean)
        .map((line) => ({
          sha: line.slice(0, line.indexOf(" ")),
          subject: line.slice(line.indexOf(" ") + 1),
        })),
    show: (ref, path) => {
      const result = Bun.spawnSync(["git", "show", `${ref}:${path}`], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      return result.exitCode === 0 ? result.stdout.toString() : undefined;
    },
    // A commit is the merge commit of one pull request at most, and sits on a handful more.
    pullsOf: (sha) =>
      JSON.parse(
        exec(
          [
            ...GH,
            "api",
            `repos/${repository}/commits/${sha}/pulls?per_page=100`,
          ],
          root,
        ),
      ) as ApiPull[],
  };
}
