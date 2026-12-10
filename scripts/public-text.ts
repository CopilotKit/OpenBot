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
 * Usage:
 *   bun scripts/public-text.ts             each file over its baseline, and the line; exits 1 on any
 *   bun scripts/public-text.ts baseline    writes the baseline from the tree as it is (only to shrink it)
 *   bun scripts/public-text.ts text        the pull request's title and description (CI's `release note`
 *                                          job), or a merge group's commit message: exits 1 on any
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

export const ROOT = join(import.meta.dir, "..");
export const BASELINE = ".github/public-text-baseline.json";
/** The check's own files: the hashes, and the baseline's paths. */
const SELF = new Set(["scripts/public-text.ts", BASELINE]);

/** Binary as git judges it: a NUL in the first 8000 bytes. A NUL further in is still text. */
const binary = (text: string) => text.slice(0, 8000).includes("\u0000");

/** Every tracked file's count of mentions, text files only, the check's own left out. */
export function count(root = ROOT): Record<string, number> {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  const counts: Record<string, number> = {};
  for (const path of listed.stdout.toString().split("\0").filter(Boolean)) {
    if (SELF.has(path)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue; // a submodule or a path git lists that is not a file here
    }
    if (binary(text)) continue;
    const found = mentions(text).length;
    if (found) counts[path] = found;
  }
  return counts;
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
 * description, read fresh (an edit after CI started counts), or a merge group's commit message from
 * the event. `gh` reads the pull request; nothing of the pull request's code runs for it.
 */
export function pullRequestText(
  event: {
    pull_request?: { number: number };
    merge_group?: { head_commit?: { message?: string } };
  },
  repository: string,
): string {
  if (event.merge_group) return event.merge_group.head_commit?.message ?? "";
  const number = event.pull_request?.number;
  if (!number) return "";
  const read = Bun.spawnSync([
    "gh",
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
    // The pull request's title and description, or the merge group's commit message.
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
    );
    const lines = mentions(
      pullRequestText(event, process.env.GITHUB_REPOSITORY ?? ""),
    );
    if (lines.length) {
      console.log(
        `::error title=Public text::The pull request's title or description names something that is not public (lines ${[...new Set(lines)].join(", ")}). A squash merge makes it the commit message on main: say what the change does instead, and edit the description.`,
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
  process.exit(problems.length ? 1 : 0);
}
