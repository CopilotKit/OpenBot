/**
 * No workflow or action decides anything from the event's draft flag
 * (`github.event.pull_request.draft`). Each reads the pull request's draft state now
 * (scripts/ci-changes.ts, liveDraft), as a `draft` output of the job its jobs need.
 *
 * The event's flag is the state when the event fired. A pull request opened as a draft and marked
 * ready while its run is in progress keeps that run (scripts/workflow-concurrency.test.ts, "marking a
 * draft ready keeps the run in progress"), and a job of that run gated on the event's flag would
 * skip the work a ready pull request owes. Desktop upgrade gated its upgrade on the event's flag
 * after CI and Desktop had moved to the live state; this holds every workflow and composite action,
 * so a new job cannot bring it back.
 *
 * It reads every value in each file's parsed YAML (comments are not values), not only `if:`: a step's
 * `env`, a reusable workflow's `with` and a `run` script gate on it as surely.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const EVENT_DRAFT = /github\.event\.pull_request\.draft\b/;

function yamlFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return yamlFiles(path);
    return /\.ya?ml$/.test(name) ? [path] : [];
  });
}

/** Where in a parsed document a string value names the event's draft flag. */
function eventDraftReads(value: unknown, at = ""): string[] {
  if (typeof value === "string") return EVENT_DRAFT.test(value) ? [at] : [];
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      eventDraftReads(item, `${at}[${index}]`),
    );
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([key, item]) =>
      eventDraftReads(item, at ? `${at}.${key}` : key),
    );
  return [];
}

test("the rule finds the event's draft flag wherever a value reads it, and nothing in a comment", () => {
  const read = Bun.YAML.parse(`
# !github.event.pull_request.draft in a comment is not a read
jobs:
  upgrade:
    if: \${{ !cancelled() && !github.event.pull_request.draft }}
  live:
    if: needs.draft.outputs.draft != 'true'
    steps:
      - env:
          DRAFT: \${{ github.event.pull_request.draft }}
`);
  expect(eventDraftReads(read)).toEqual([
    "jobs.upgrade.if",
    "jobs.live.steps[0].env.DRAFT",
  ]);
});

test("only job admission, event evidence and the required draft hold read the event draft flag", () => {
  const admission = new Set([
    ".github/workflows/ci.yml: jobs.verify.steps[1].if",
    ".github/workflows/desktop.yml: jobs.changes.if",
    ".github/workflows/desktop-upgrade.yml: jobs.draft.if",
    ".github/workflows/desktop-signing.yml: jobs.checks.if",
    ".github/workflows/model-lock.yml: jobs.changed.if",
    ".github/workflows/desktop-macos-signing.yml: jobs.checks.if",
    ...["ci", "desktop", "desktop-upgrade", "guards"].map(
      (name) => `.github/workflows/${name}.yml: jobs.activity.name`,
    ),
    ".github/workflows/guards.yml: jobs.guards.steps[14].name",
    ".github/actions/stop-on-failure/action.yml: runs.steps[1].env.EVENT_KIND",
  ]);
  const found = [
    ...yamlFiles(join(root, ".github/workflows")),
    ...yamlFiles(join(root, ".github/actions")),
  ].flatMap((path) =>
    eventDraftReads(Bun.YAML.parse(readFileSync(path, "utf8")))
      .filter((at) => !admission.has(`${relative(root, path)}: ${at}`))
      .map(
        (at) =>
          `${relative(root, path)}: ${at} reads github.event.pull_request.draft; read the draft state now instead (a \`draft\` output from \`bun scripts/ci-changes.ts draft\`, gated as needs.<job>.outputs.draft != 'true').`,
      ),
  );
  expect(found).toEqual([]);
});
