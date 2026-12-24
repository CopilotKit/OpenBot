/**
 * Files or updates the one open `runner-image` issue from a runner image smoke run
 * (.github/workflows/runner-image-smoke.yml), for the agents that work the issues.
 *
 * Each leg of the run writes what it found on its runner: the image and version, the tools
 * scripts/check-runner-tools.sh found missing, and the steps that failed. When any leg failed,
 * this comments on the open `runner-image` issue, or opens one when there is none, naming each
 * failing runner, its image version and the missing tools. When every leg passed and an issue is
 * open, it says so there and closes it. One issue, never one per run.
 *
 * Usage: bun scripts/runner-image-issue.ts <directory of leg records>
 * Env: GH_TOKEN, GITHUB_REPOSITORY, and RUN_URL for the run's link.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GH } from "./gh";

export const LABEL = "runner-image";

/** What one leg of the smoke run found on its runner. */
export type LegRecord = {
  runner: string;
  image: string;
  version: string;
  missing: string[];
  failed: string[];
};

export function readRecords(dir: string): LegRecord[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map(
      (file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as LegRecord,
    );
}

const failing = (record: LegRecord) =>
  record.missing.length > 0 || record.failed.length > 0;

export function title(failures: LegRecord[]): string {
  const first = failures[0];
  const what = first.missing.length
    ? `lacks ${first.missing.join(", ")}`
    : `fails ${first.failed.join(", ")}`;
  const more =
    failures.length > 1 ? ` (and ${failures.length - 1} more runners)` : "";
  return `Runner image ${first.image} ${first.version} on ${first.runner} ${what}${more}`;
}

export function failureBody(failures: LegRecord[], runUrl: string): string {
  const rows = failures.map(
    (r) =>
      `| \`${r.runner}\` | ${r.image} ${r.version} | ${r.missing.length ? r.missing.map((t) => `\`${t}\``).join(", ") : "none"} | ${r.failed.join(", ") || "none"} |`,
  );
  return [
    `The runner image smoke run failed: ${runUrl}`,
    "",
    "| Runner | Image | Missing tools | Failed steps |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "A job on these runners that runs a missing tool fails the same way, a release's included.",
    "Fix it the way #3393 fixed unzip: run a tool the image lists",
    "(https://github.com/actions/runner-images), or install it in the job, and keep the job's",
    "scripts/check-runner-tools.sh list whole (scripts/runner-tools.test.ts).",
  ].join("\n");
}

type Gh = (args: string[]) => string;

const realGh: Gh = (args) => {
  const result = Bun.spawnSync([...GH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`gh ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
};

function bodyFile(text: string): string {
  const path = join(tmpdir(), `runner-image-${process.pid}-${Date.now()}.md`);
  writeFileSync(path, text);
  return path;
}

/** What it did: "created", "commented", "closed" or "nothing". */
export function report(
  records: LegRecord[],
  repo: string,
  runUrl: string,
  gh: Gh = realGh,
): "created" | "commented" | "closed" | "nothing" {
  const failures = records.filter(failing);
  const open = JSON.parse(
    gh([
      "issue",
      "list",
      "-R",
      repo,
      "--label",
      LABEL,
      "--state",
      "open",
      "--json",
      "number",
      "--limit",
      "1",
    ]) || "[]",
  ) as { number: number }[];
  const issue = open[0]?.number;

  if (failures.length > 0) {
    const body = bodyFile(failureBody(failures, runUrl));
    if (issue !== undefined) {
      gh(["issue", "comment", String(issue), "-R", repo, "--body-file", body]);
      return "commented";
    }
    gh([
      "label",
      "create",
      LABEL,
      "-R",
      repo,
      "--force",
      "--color",
      "d93f0b",
      "--description",
      "A GitHub runner image lacks a tool our jobs run",
    ]);
    gh([
      "issue",
      "create",
      "-R",
      repo,
      "--title",
      title(failures),
      "--label",
      LABEL,
      "--body-file",
      body,
    ]);
    return "created";
  }
  if (issue !== undefined) {
    const runners = records
      .map((r) => `\`${r.runner}\` (${r.image} ${r.version})`)
      .join(", ");
    gh([
      "issue",
      "close",
      String(issue),
      "-R",
      repo,
      "--comment",
      `The runner image smoke run passed on every runner: ${runUrl}\n\n${runners}`,
    ]);
    return "closed";
  }
  return "nothing";
}

if (import.meta.main) {
  const dir = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (!dir || !repo) {
    console.error(
      "usage: bun scripts/runner-image-issue.ts <records directory> (GITHUB_REPOSITORY set)",
    );
    process.exit(1);
  }
  const records = readRecords(dir);
  if (records.length === 0) {
    console.error(`::error::No leg wrote a record into ${dir}.`);
    process.exit(1);
  }
  console.log(report(records, repo, process.env.RUN_URL ?? ""));
}
