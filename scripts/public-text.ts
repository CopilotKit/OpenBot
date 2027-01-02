#!/usr/bin/env bun
/**
 * PUBLIC TEXT. This repository is public, so its text names nothing that is not: no repository and
 * no source path that is not public. Every tracked file is read; each name or path that does not
 * belong here counts against the file. The names are kept only as SHA-256 hashes, so the check
 * itself repeats none of them.
 *
 * What counts:
 * - a word with hyphens (`a-b`), lowercased, whose hash is listed;
 * - a path's first two segments (`a/b`), lowercased, wherever a path starts, whose hash is listed.
 *
 * The few mentions that cannot go are listed per file in .github/public-text-baseline.json, each
 * with its count and why: a file may only go down from there, and every other file holds none. A change that adds one fails scripts/public-text.test.ts; say what
 * the code does instead (the server, its API, the published image).
 *
 * RUN NUMBERS. Nor does its text carry the number of a test deploy or a test run of the closed back
 * end: a staging build ("build 358"), an end-to-end run ("E2E 360"), a release candidate ("candidate
 * 237", "rc 239") or a build's stamp. They say nothing a reader here can use. Say what was seen
 * instead ("Seen in real use: ..."). Dates, versions ("1.5", "1.5.0-rc.2") and "E2E" alone are fine.
 * No file holds one, and neither does the message of a commit not yet on any remote branch, so a
 * branch is checked before it is pushed and pushed history is never in question.
 *
 * Usage:
 *   bun scripts/public-text.ts             each file over its baseline, each run number in the tree
 *                                          and in new commits' messages, and the line; exits 1 on any
 *   bun scripts/public-text.ts baseline    writes the baseline from the tree as it is (only to shrink it)
 *   bun scripts/public-text.ts text        the pull request's title and description (CI's `release note`
 *                                          job): exits 1 on any
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GH } from "./gh";

/** Names and paths that are not public, as SHA-256 hashes of their lowercased text. */
export const NOT_PUBLIC = new Set([
  "acba7f1f196772ce2b51cd9135a4bccbca9734d35bd1b2d0cb504b34953d54cb",
  "4098b7351535c3a81384933bfa7915a5cc622267603e6f9f2c3458146f81a2c4",
  "510d0f1aa4542c7c0e4245a9b3529a3f9c129157bda5e5f6a686e45a6f4c9394",
  "983f599384b2d549fe16e1d70aee43221439dd00b41f0a0090598e973395ebf0",
  "743306eca66c16d8977a1ac54d4a4627d560a641a906272850cd338f1fffb282",
  "77097e20d800c32462dfb990a7375ea2d3cada7c5914296e63610299515223e4",
  "3eda54905bc981760a1be8122e8b0c0ac7b4fa3bca7954cdee2046096ac849ac",
  "5a26eef6ab8802db6a26015667d16484f445a6534a1ad8257a7a91dc8ccd2f01",
  "b3da6e40e716f8620905d370ec0205f14ec840c39f55f2ae527cad72d3a3e392",
  "f132e1b3b47a1f251fee0076b9722fca17e5eba7c0f94f788dca52f08a40113c",
  "dc7aa7c89bf185ab37cf35df7a72a3b678e3baa0b404add8c5a8a7df5b2e93af",
  "5394b4051171b5d4519dc5b6d68a0eb1d055cf76535e80323c400c545c16cb6f",
  "5e5cb5e51cf836403d637686ea66d2f6ae43d8a8dc2cda54e3a6547ea38513ed",
  "5533a9d0ec85f1404cf481e6326034933e98a36cdd6ae313268e65ca2c0b03a4",
  "4e1becb55721bfcd9524236520fb2ef8ea49b9c954878ac54a87523dfedd3be7",
]);

const sha = (text: string) =>
  createHash("sha256").update(text.toLowerCase()).digest("hex");

const WORD = /(?<![\w-])[a-z0-9]+(?:-[a-z0-9]+)+(?![\w-])/gi;
const PATH = /(?<![\w./-])([\w.-]+\/[\w.-]+)/g;

/** The lines of a text with a name or path that is not public, by line number (from 1). */
export function mentions(text: string): number[] {
  const lines: number[] = [];
  text.split("\n").forEach((line, index) => {
    const tokens = [
      ...[...line.matchAll(WORD)].map((m) => m[0]),
      ...[...line.matchAll(PATH)].map((m) => m[1] as string),
    ];
    for (const token of tokens)
      if (NOT_PUBLIC.has(sha(token))) lines.push(index + 1);
  });
  return lines;
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\b";
/**
 * A run's or a build's number, never a date's, a version's, a count's or a size's: "358", "36x",
 * "#3632", never "2026-12-07", "1.5", "3,352", "12 Dec".
 */
const number = (least: number) =>
  `#?(?!\\d{4}-\\d{2})\\d{${least},4}x?\\b(?![.,:/]\\d)(?!\\s+${MONTH})`;
const RUN_NUMBERS = [
  // A staging build: "build 358", "BUILD 305", "builds 332 to 340", "build 36x".
  new RegExp(`\\bbuilds?\\s+${number(2)}`, "i"),
  // An end-to-end run: "E2E 360", "staging E2E 309-310".
  new RegExp(`\\be2e\\b[\\s,(]*${number(2)}`, "i"),
  // Staging by its number: "staging 361", "staging (1.5, 244)", "staging (#3632".
  new RegExp(`\\bstaging\\b[\\s,(]*(?:1\\.\\d+[\\s,]+)?${number(2)}`, "i"),
  // A release candidate: "candidate 237", "Candidate 2 on staging", "rc 239".
  new RegExp(`\\bcandidates?\\s+${number(1)}`, "i"),
  new RegExp(`\\brc\\s+${number(2)}`, "i"),
  // A build's stamp: "staging-20261205-79", "candidate-20261213-123".
  /\b(?:staging|candidate)-\d{8}-\d+\b/i,
];

/** The lines of a text with a staging build's or a test run's number in them, by line number (from 1). */
export function runNumbers(text: string): number[] {
  const lines: number[] = [];
  text.split("\n").forEach((line, index) => {
    if (RUN_NUMBERS.some((pattern) => pattern.test(line)))
      lines.push(index + 1);
  });
  return lines;
}

export const ROOT = join(import.meta.dir, "..");
export const BASELINE = ".github/public-text-baseline.json";
/** The check's own files: the hashes, and the baseline's paths. */
const SELF = new Set(["scripts/public-text.ts", BASELINE]);
/**
 * Files the run-number check leaves to others: its own test, whose examples must carry one, and the
 * changelog, which the release writes from pull requests' descriptions (checked by `text`).
 */
const NUMBERS_SELF = new Set([
  ...SELF,
  "scripts/public-text.test.ts",
  "CHANGELOG.md",
]);

/** Binary as git judges it: a NUL in the first 8000 bytes. A NUL further in is still text. */
const binary = (text: string) => text.slice(0, 8000).includes("\u0000");

/** Every tracked text file and its text, those in `skip` left out. */
function* trackedText(
  root: string,
  skip: Set<string>,
): Generator<[string, string]> {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  for (const path of listed.stdout.toString().split("\0").filter(Boolean)) {
    if (skip.has(path)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue; // a submodule or a path git lists that is not a file here
    }
    if (!binary(text)) yield [path, text];
  }
}

/** Every tracked file's count of mentions, text files only, the check's own left out. */
export function count(root = ROOT): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [path, text] of trackedText(root, SELF)) {
    const found = mentions(text).length;
    if (found) counts[path] = found;
  }
  return counts;
}

/** Every tracked file with a run number, and its lines: `path:line`. None is allowed. */
export function numbered(root = ROOT): string[] {
  const found: string[] = [];
  for (const [path, text] of trackedText(root, NUMBERS_SELF))
    for (const line of runNumbers(text)) found.push(`${path}:${line}`);
  return found;
}

/**
 * The commits on HEAD not yet on any remote branch, each with what is wrong with its message: a run
 * number, or a name that is not public. A pushed commit is never listed, so nothing here asks for
 * pushed history to be rewritten; reword a listed one (`git commit --amend`, or a rebase) before
 * pushing.
 */
export function newCommitMessages(root = ROOT): string[] {
  const log = Bun.spawnSync(
    ["git", "log", "--format=%H%x00%B%x01", "HEAD", "--not", "--remotes"],
    { cwd: root },
  );
  if (log.exitCode !== 0) return []; // no commits yet
  const found: string[] = [];
  for (const entry of log.stdout.toString().split("\u0001")) {
    const [sha, message] = entry.trim().split("\u0000") as [string, string?];
    if (!sha || message === undefined) continue;
    const why = [
      ...(runNumbers(message).length ? ["a run number"] : []),
      ...(mentions(message).length ? ["a name that is not public"] : []),
    ];
    if (why.length) found.push(`${sha.slice(0, 12)}: ${why.join(" and ")}`);
  }
  return found;
}

/** A file allowed its mentions, how many, and why they cannot go. */
export type Allowed = { count: number; why: string };
export type Baseline = { $comment: string; files: Record<string, Allowed> };

export function readBaseline(root = ROOT): Baseline {
  return JSON.parse(readFileSync(join(root, BASELINE), "utf8")) as Baseline;
}

/** Each file over its baseline: `path: now (allowed)`. */
export function over(
  counts: Record<string, number>,
  baseline: Baseline,
): string[] {
  const allowed = (path: string) => baseline.files[path]?.count ?? 0;
  return Object.entries(counts)
    .filter(([path, n]) => n > allowed(path))
    .map(([path, n]) => `${path}: ${n} (allowed ${allowed(path)})`)
    .sort();
}

/**
 * A pull request's own text, which a squash merge makes the commit message on main: its title and
 * description, read fresh (an edit after CI started counts). `gh` reads the pull request; nothing of
 * the pull request's code runs for it.
 */
export function pullRequestText(
  event: { pull_request?: { number: number } },
  repository: string,
): string {
  const number = event.pull_request?.number;
  if (!number) return "";
  const read = Bun.spawnSync([
    ...GH,
    "api",
    `repos/${repository}/pulls/${number}`,
    "--jq",
    '"\\(.title)\\n\\n\\(.body // "")"',
  ]);
  if (read.exitCode !== 0)
    throw new Error(
      `Could not read pull request ${number}: ${read.stderr.toString().trim()}`,
    );
  return read.stdout.toString();
}

if (import.meta.main) {
  if (process.argv[2] === "text") {
    // The pull request's title and description.
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
    );
    const text = pullRequestText(event, process.env.GITHUB_REPOSITORY ?? "");
    const lines = mentions(text);
    if (lines.length) {
      console.log(
        `::error title=Public text::The pull request's title or description names something that is not public (lines ${[...new Set(lines)].join(", ")}). A squash merge makes it the commit message on main: say what the change does instead, and edit the description.`,
      );
      process.exit(1);
    }
    const numbers = runNumbers(text);
    if (numbers.length) {
      console.log(
        `::error title=Public text::The pull request's title or description carries a staging build's or a test run's number (lines ${numbers.join(", ")}). Say in words what was seen instead, and edit the description.`,
      );
      process.exit(1);
    }
    console.log(
      "The pull request's title and description name nothing that is not public.",
    );
    process.exit(0);
  }
  const counts = count();
  if (process.argv[2] === "baseline") {
    const previous = readBaseline();
    // Only ever shrinks: a file never gets more than it had, and a file not listed is not added.
    const files = Object.fromEntries(
      Object.entries(counts)
        .filter(([path]) => path in previous.files)
        .map(([path, n]) => [
          path,
          {
            ...previous.files[path],
            count: Math.min(n, previous.files[path]?.count ?? 0),
          },
        ])
        .sort(([a], [b]) => (a as string).localeCompare(b as string)),
    );
    writeFileSync(
      join(ROOT, BASELINE),
      `${JSON.stringify({ $comment: previous.$comment, files }, null, 2)}\n`,
    );
    process.exit(0);
  }
  const problems = over(counts, readBaseline());
  for (const problem of problems) {
    const path = problem.slice(0, problem.indexOf(":"));
    const lines = mentions(readFileSync(join(ROOT, path), "utf8"));
    console.log(
      `::error file=${path},line=${lines[0]}::Names something that is not public (lines ${lines.join(", ")}): say what the code does instead.`,
    );
  }
  const inTree = numbered();
  for (const place of inTree) {
    const [path, line] = place.split(":") as [string, string];
    console.log(
      `::error file=${path},line=${line}::Carries a staging build's or a test run's number: say what was seen instead ("Seen in real use: ...").`,
    );
  }
  const commits = newCommitMessages();
  for (const commit of commits)
    console.log(
      `::error title=Commit message::${commit}. Reword the commit before pushing: say what changed and why, in words.`,
    );
  process.exit(problems.length || inTree.length || commits.length ? 1 : 0);
}
