/**
 * No CI poll asks GitHub's API more often than once a minute, or loops on it without backing off
 * (scripts/api-polls.ts). The rule runs over every workflow, action and CI script in the repository,
 * and over the shapes it must tell apart: a poll, a backoff, an endless loop, a loop over a list.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { covered, MIN_SECONDS, pollProblems } from "./api-polls";

// The rule lists the repository's files with git.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

describe("GitHub API polls in CI", () => {
  test("no workflow, action or CI script polls GitHub's API more often than every 60 seconds, or without backing off", () => {
    const files = covered(ROOT);
    // The rule reads the files CI runs: the workflows and the scripts.
    expect(files.some((path) => path.startsWith(".github/workflows/"))).toBe(
      true,
    );
    expect(files.some((path) => path.startsWith("scripts/"))).toBe(true);
    expect(
      files.flatMap((path) =>
        pollProblems(path, readFileSync(join(ROOT, path), "utf8")),
      ),
    ).toEqual([]);
  });

  const yml = (body: string) =>
    pollProblems(".github/workflows/x.yml", body.replace(/^\n/, ""));
  const ts = (body: string) =>
    pollProblems("scripts/x.ts", body.replace(/^\n/, ""));

  test("the server check's wait of 20 seconds a read is a poll the rule refuses", () => {
    expect(
      yml(`
        run: |
          while :; do
            sleep 20
            state="$(bash scripts/gh.sh api "repos/$R/actions/runs/$run_id" --jq .status)"
            [ "$state" = completed ] && break
          done
`),
    ).toHaveLength(1);
  });

  test(`a poll every ${MIN_SECONDS} seconds, or one that backs off, is allowed`, () => {
    expect(
      yml(`
          while :; do
            sleep ${MIN_SECONDS}
            state="$(gh run view "$id" --json status --jq .status)"
            [ "$state" = completed ] && break
          done
`),
    ).toEqual([]);
    expect(
      // Timed on purpose: an example the poll guard reads; nothing runs it.
      yml(`
          every=3
          for ((look = 1; look <= 15; look++)); do
            running=$(gh api "repos/$R/actions/runs/$ID/jobs")
            [ -z "$running" ] && break
            sleep "$every"
            every=$((every * 2 > 30 ? 30 : every * 2))
          done
`),
    ).toEqual([]);
  });

  test("an endless loop on gh api with no wait is refused; a loop over a list is not a poll", () => {
    expect(
      yml(`
          until gh api "repos/$R/actions/runs/$ID" --jq .conclusion; do
            echo waiting
          done
`),
    ).toHaveLength(1);
    expect(
      yml(`
          for id in $older; do
            gh api -X POST "repos/$R/actions/runs/$id/cancel"
          done
          while read -r id path; do
            gh api -X POST "repos/$R/actions/runs/$id/force-cancel" --silent
          done <<< "$older"
`),
    ).toEqual([]);
  });

  test("TypeScript: a 15-second read loop is refused, a minute's or a growing wait is allowed", () => {
    expect(
      ts(`
const EVERY_MS = 15_000;
while (Date.now() < until) {
  const runs = gh(["api", "repos/R/actions/runs"]);
  if (done(runs)) break;
  await Bun.sleep(EVERY_MS);
}
`),
    ).toHaveLength(1);
    expect(
      ts(`
const EVERY_MS = 60_000;
while (Date.now() < until) {
  const runs = gh(["api", "repos/R/actions/runs"]);
  if (done(runs)) break;
  await Bun.sleep(EVERY_MS);
}
`),
    ).toEqual([]);
    expect(
      ts(`
let wait = 5_000;
for (;;) {
  const runs = gh(["api", "repos/R/actions/runs"]);
  if (done(runs)) break;
  await Bun.sleep(wait);
  wait = Math.min(wait * 2, 300_000);
}
`),
    ).toEqual([]);
  });

  test("a loop that walks a list's pages is not a poll: it ends with the list", () => {
    expect(
      ts(`
for (;;) {
  const page = JSON.parse(gh(["api", "graphql", "-f", \`after=\${after}\`])).data.pulls;
  nodes.push(...page.nodes);
  if (!page.pageInfo.hasNextPage) break;
  after = page.pageInfo.endCursor;
}
`),
    ).toEqual([]);
  });

  test("a wait set from the environment's default is read as that default", () => {
    const poll = (seconds: number) =>
      yml(`
          poll="\${WAIT_FOR_JOB_POLL:-${seconds}}"
          while :; do
            states="$(bash scripts/gh.sh api "repos/$R/actions/runs/$ID/jobs")"
            [ -n "$states" ] && break
            sleep "$poll"
          done
`);
    expect(poll(30)).toHaveLength(1);
    expect(poll(60)).toEqual([]);
  });

  test("a poll that must ask more often says why on the line before it", () => {
    expect(
      yml(`
          # api poll: a test of the rule itself
          while :; do
            sleep 5
            gh api "repos/$R/actions/runs/$ID"
          done
`),
    ).toEqual([]);
  });
});
