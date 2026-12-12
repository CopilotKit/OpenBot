/**
 * The `release note` check of a pull request (ci.yml), part of `verify`.
 *
 * CHANGELOG.md belongs to the release. A pull request carries its note in its description, under
 * `## Changelog` (scripts/release-notes.ts), and preparing a release writes the notes of every pull
 * request it ships into CHANGELOG.md. So this check fails a pull request that:
 *
 * - changes CHANGELOG.md, unless it is one of the release's own pull requests, opened by the release
 *   workflows (the workflow token or the CI App) from one of their branches (releaseSystemPullRequest): who
 *   opened it and from where, never anything a person types;
 * - has no note: nothing under `## Changelog`, or lines that are not under a bold heading. `none`
 *   is a note, for a change nobody running OpenBot would notice;
 * - deprecates part of the API without saying so in its note: each element api/openapi.yaml newly
 *   marks deprecated is named in backticks with its sunset, as CHANGELOG.md's Deprecated list
 *   names it, so the release that ships it announces it (shared/api-deprecations.ts).
 *
 * The description is read when the check runs, not from the event, so re-running it after editing
 * the description reads the new one; .github/workflows/release-note.yml runs it again on every edit.
 *
 * Usage, in Actions: `bun scripts/release-note-check.ts`. Env: GITHUB_EVENT_PATH, GITHUB_REPOSITORY
 * and GH_TOKEN.
 */

import { appendFileSync, readFileSync } from "node:fs";
import {
  type DeprecatedElement,
  type DeprecationTable,
  deprecationsIn,
  missingFromChangelog,
} from "../shared/api-deprecations";
import { GH } from "./gh";
import {
  NOTE_HEADING,
  noteSection,
  parseNote,
  RELEASE_AUTHORS,
} from "./release-notes";

/** The workflow token's account, one of the accounts the release workflows open pull requests as. */
export const RELEASE_AUTHOR = "github-actions[bot]";

/** Every account the release workflows open their pull requests as (scripts/release-notes.ts). */
export { RELEASE_AUTHORS };

/** The branches the release workflows open their pull requests from. */
const RELEASE_BRANCHES = [
  // Create release PR (release.yml).
  /^release\/publish\/v\d+\.\d+\.\d+(-(rc|beta)\.[1-9]\d*)?$/,
  // A final's way back to main, and main's images after a stable release (publish-release.yml).
  /^merge-back\/v\d+\.\d+\.\d+$/,
  /^main-images\/v\d+\.\d+\.\d+$/,
];

export type PullRequestFacts = {
  author: string;
  authorType: string;
  headRef: string;
  headRepository: string;
  repository: string;
  body: string | null;
  files: string[];
};

/** One of the release's own pull requests: opened by its workflows, from one of their branches. */
export function releaseSystemPullRequest(pr: PullRequestFacts): boolean {
  return (
    RELEASE_AUTHORS.includes(pr.author) &&
    pr.authorType === "Bot" &&
    pr.headRepository.toLowerCase() === pr.repository.toLowerCase() &&
    RELEASE_BRANCHES.some((branch) => branch.test(pr.headRef))
  );
}

/** The elements `head` marks deprecated that `base` did not, each with its sunset. */
export function addedDeprecations(
  base: unknown,
  head: unknown,
): DeprecatedElement[] {
  const known = new Set(
    deprecationsIn(base).operations.flatMap((operation) =>
      operation.elements.map((element) => `${element.key} ${element.sunset}`),
    ),
  );
  return deprecationsIn(head).operations.flatMap((operation) =>
    operation.elements.filter(
      (element) => !known.has(`${element.key} ${element.sunset}`),
    ),
  );
}

/** Why the pull request fails the check; empty when it passes. */
export function releaseNoteProblems(
  pr: PullRequestFacts,
  deprecated: DeprecatedElement[] = [],
): string[] {
  if (releaseSystemPullRequest(pr)) return [];
  const problems: string[] = [];
  if (pr.files.includes("CHANGELOG.md")) {
    problems.push(
      `CHANGELOG.md is written by the release, from the notes in pull requests' descriptions. Take CHANGELOG.md out of this pull request and put its lines in the description, under ${NOTE_HEADING}.`,
    );
  }
  const note = parseNote(pr.body);
  if (note.kind === "missing") {
    problems.push(
      `The description has no release note. Under a ${NOTE_HEADING} heading, write what a deployment does differently, grouped under a bold heading such as **API.**, or write none when nobody running OpenBot would notice.`,
    );
  } else if (note.kind === "invalid") {
    problems.push(
      ...note.problems.map((problem) => `The release note: ${problem}`),
    );
  }
  if (deprecated.length > 0) {
    const text = note.kind === "notes" ? (noteSection(pr.body) ?? "") : "";
    const table: DeprecationTable = {
      operations: [
        { method: "", path: "", overlaps: [], elements: deprecated },
      ],
    };
    for (const element of missingFromChangelog(table, text)) {
      problems.push(
        `api/openapi.yaml deprecates ${element.key}. Name it in the release note, in backticks with its sunset, under **Before upgrading.**: - \`${element.key}\`: what to use instead. Sunset ${element.sunset}.`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Running it in Actions.

function gh(args: string[]): string {
  const result = Bun.spawnSync([...GH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`gh ${args.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

function specAt(repository: string, sha: string): unknown {
  const text = gh([
    "api",
    "-H",
    "Accept: application/vnd.github.raw",
    `repos/${repository}/contents/api/openapi.yaml?ref=${sha}`,
  ]);
  return Bun.YAML.parse(text);
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const event = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
  ) as { pull_request?: { number: number } };
  const number = event.pull_request?.number;
  if (!number) {
    console.log("Not a pull request: nothing to check.");
    process.exit(0);
  }
  // Read now, not from the event, so a re-run after an edit reads the edited description.
  const pull = JSON.parse(
    gh(["api", `repos/${repository}/pulls/${number}`]),
  ) as {
    body: string | null;
    user: { login: string; type: string };
    head: { ref: string; sha: string; repo?: { full_name?: string } | null };
    base: { sha: string };
  };
  const files = gh([
    "api",
    "--paginate",
    `repos/${repository}/pulls/${number}/files?per_page=100`,
    "--jq",
    ".[].filename",
  ])
    .split("\n")
    .filter(Boolean);
  const pr: PullRequestFacts = {
    author: pull.user.login,
    authorType: pull.user.type,
    headRef: pull.head.ref,
    headRepository: pull.head.repo?.full_name ?? "",
    repository,
    body: pull.body,
    files,
  };
  const deprecated =
    files.includes("api/openapi.yaml") && !releaseSystemPullRequest(pr)
      ? addedDeprecations(
          specAt(repository, pull.base.sha),
          specAt(repository, pull.head.sha),
        )
      : [];
  const problems = releaseNoteProblems(pr, deprecated);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (problems.length === 0) {
    const line = releaseSystemPullRequest(pr)
      ? "The release's own pull request: it writes CHANGELOG.md, and carries no note of its own."
      : `The release note under ${NOTE_HEADING} is there, and CHANGELOG.md is left to the release.`;
    console.log(line);
    if (summary) appendFileSync(summary, `### Release note\n\n${line}\n`);
    process.exit(0);
  }
  for (const problem of problems) console.log(`::error::${problem}`);
  if (summary) {
    appendFileSync(
      summary,
      `### Release note\n\n${problems.map((problem) => `- ${problem}`).join("\n")}\n\nEdit the description and this check runs again.\n`,
    );
  }
  process.exit(1);
}
