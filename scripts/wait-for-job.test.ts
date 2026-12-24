/**
 * wait-for-job.sh against a pretend `gh` that serves this run's jobs as the REST API does, one
 * page per look, and applies `--jq` as gh does (raw strings, one per line).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(15_000);

const script = join(import.meta.dir, "wait-for-job.sh");

const FAKE_GH = `#!/usr/bin/env bash
printf '%s\\n' "gh $*" >> "$FAKE_DIR/calls"
look=$(( $(cat "$FAKE_DIR/looks" 2>/dev/null || echo 0) + 1 ))
echo "$look" > "$FAKE_DIR/looks"
page="$FAKE_DIR/page-$look.json"
[ -f "$page" ] || page="$(ls "$FAKE_DIR"/page-*.json | sort -V | tail -1)"
filter=""
prev=""
for arg in "$@"; do
  if [ "$prev" = --jq ]; then filter="$arg"; fi
  prev="$arg"
done
jq -r "$filter" "$page"
`;

type Job = { name: string; status: string; conclusion: string | null };

async function wait(name: string, pages: Job[][]) {
  const dir = mkdtempSync(join(tmpdir(), "wait-for-job-"));
  try {
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
    for (const [index, jobs] of pages.entries()) {
      writeFileSync(
        join(dir, `page-${index + 1}.json`),
        JSON.stringify({ total_count: jobs.length, jobs }),
      );
    }
    const proc = Bun.spawn(["bash", script, name], {
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        FAKE_DIR: dir,
        GITHUB_REPOSITORY: "CopilotKit/OpenBot",
        GITHUB_RUN_ID: "48900000001",
        GITHUB_RUN_ATTEMPT: "2",
        WAIT_FOR_JOB_POLL: "0",
        WAIT_FOR_JOB_MINUTES: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    const calls = await Bun.file(join(dir, "calls")).text();
    return { out, code, calls: calls.trim().split("\n") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SIGN = "Sign and verify app and NSIS installer";
const others: Job[] = [
  {
    name: "windows / Signing regressions (no Azure access)",
    status: "completed",
    conclusion: "success",
  },
  {
    name: "windows / Sign the installer for the updater",
    status: "in_progress",
    conclusion: null,
  },
];

test("waits while the job is waiting for approval and building, then goes on once it succeeded", async () => {
  const result = await wait(SIGN, [
    [
      ...others,
      { name: `windows / ${SIGN}`, status: "waiting", conclusion: null },
    ],
    [
      ...others,
      { name: `windows / ${SIGN}`, status: "in_progress", conclusion: null },
    ],
    [
      ...others,
      { name: `windows / ${SIGN}`, status: "completed", conclusion: "success" },
    ],
  ]);
  expect(result.code).toBe(0);
  expect(result.calls).toHaveLength(3);
  // This run's own attempt, every page of it.
  expect(result.calls[0]).toContain(
    "api --paginate repos/CopilotKit/OpenBot/actions/runs/48900000001/attempts/2/jobs?per_page=100",
  );
});

test("finds the job by its own name when the workflow is not called by another", async () => {
  const result = await wait(SIGN, [
    [{ name: SIGN, status: "completed", conclusion: "success" }],
  ]);
  expect(result.code).toBe(0);
});

test("fails as soon as the job fails, is cancelled or is skipped", async () => {
  for (const conclusion of ["failure", "cancelled", "skipped"]) {
    const result = await wait(SIGN, [
      [{ name: `windows / ${SIGN}`, status: "in_progress", conclusion: null }],
      [{ name: `windows / ${SIGN}`, status: "completed", conclusion }],
    ]);
    expect({ conclusion, code: result.code }).toEqual({ conclusion, code: 1 });
    expect(result.calls).toHaveLength(2);
  }
});

test("fails when the run has no such job, rather than waiting for one", async () => {
  const result = await wait(SIGN, [others]);
  expect(result.code).toBe(1);
  expect(result.calls).toHaveLength(1);
});
