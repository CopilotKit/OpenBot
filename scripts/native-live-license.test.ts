/**
 * THE NATIVE LIVE PROOF READS THE OPERATOR LICENSE ONLY FROM A PROTECTED ENVIRONMENT, ON MAIN, WITH
 * NOTHING UNPINNED RUNNING BESIDE IT.
 *
 * Read from the workflow and the proof script:
 * - the job that reads the license names the native-live-license environment, refuses another ref
 *   in its job-level `if` and in its first step (run here under bash with other refs);
 * - aimock comes from scripts/aimock-install's lockfile (version and sha512 integrity), installed
 *   with --frozen-lockfile --ignore-scripts before the license is written; the proof never runs npx.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Its tests run the workflow's gate step under bash: a process, so the 5-second default is too short.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const text = readFileSync(
  join(root, ".github/workflows/native-live.yml"),
  "utf8",
);
type Step = {
  name?: string;
  run?: string;
  env?: Record<string, string>;
  "working-directory"?: string;
};
type Job = { if?: string; environment?: unknown; steps?: Step[] };
const workflow = Bun.YAML.parse(text) as { jobs?: Record<string, Job> };
const jobs = Object.entries(workflow.jobs ?? {});
const proofScript = readFileSync(
  join(root, "desktop/scripts/native-live-proof.rb"),
  "utf8",
);

const LICENSE = "secrets.OPENBOT_NATIVE_TEST_LICENSE";

describe("the operator license is read only from a protected environment on main", () => {
  const readers = jobs.filter(([, job]) =>
    JSON.stringify(job).includes(LICENSE),
  );

  test("every job that reads the license names native-live-license and is main-only", () => {
    expect(readers.length).toBeGreaterThan(0);
    for (const [name, job] of readers) {
      expect(`${name}: ${String(job.environment)}`).toBe(
        `${name}: native-live-license`,
      );
      expect(`${name}: ${String(job.if ?? "")}`).toContain(
        "github.ref == 'refs/heads/main'",
      );
    }
  });

  test("its first step refuses any ref but main", () => {
    for (const [name, job] of readers) {
      const first = job.steps?.[0];
      expect(`${name}: ${first?.name}`).toBe(
        `${name}: Refuse any ref but main`,
      );
      const run = (ref: string) =>
        Bun.spawnSync(
          [
            "bash",
            "--noprofile",
            "--norc",
            "-eo",
            "pipefail",
            "-c",
            String(first?.run ?? ""),
          ],
          {
            env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GITHUB_REF: ref },
          },
        ).exitCode;
      for (const ref of [
        "refs/heads/other-branch",
        "refs/heads/main-copy",
        "refs/tags/v1",
        "",
      ])
        expect(`${name} ${ref}: ${run(ref)}`).toBe(`${name} ${ref}: 1`);
      expect(`${name}: ${run("refs/heads/main")}`).toBe(`${name}: 0`);
    }
  });
});

describe("nothing unpinned runs beside the license", () => {
  test("the proof never runs npx, and starts aimock from scripts/aimock-install's lock", () => {
    expect(proofScript).not.toMatch(/\bnpx\b/);
    expect(proofScript).toContain("scripts/aimock-install");
    const lock = readFileSync(
      join(root, "scripts/aimock-install/bun.lock"),
      "utf8",
    );
    expect(lock).toMatch(
      /^\s*"@copilotkit\/aimock": \["@copilotkit\/aimock@\d+\.\d+\.\d+", .*"sha512-[A-Za-z0-9+/]+={0,2}"\],$/m,
    );
  });

  test("the workflow installs aimock from that lock, frozen and without scripts, before the license is written", () => {
    for (const [name, job] of jobs.filter(([, job]) =>
      JSON.stringify(job).includes(LICENSE),
    )) {
      const steps = job.steps ?? [];
      const install = steps.findIndex(
        (step) =>
          step["working-directory"] === "scripts/aimock-install" &&
          /bun install --frozen-lockfile --ignore-scripts/.test(step.run ?? ""),
      );
      const license = steps.findIndex((step) =>
        Object.values(step.env ?? {}).includes(`\${{ ${LICENSE} }}`),
      );
      expect(`${name}: ${license}`).not.toBe(`${name}: -1`);
      expect(`${name}: ${install >= 0 && install < license}`).toBe(
        `${name}: true`,
      );
      for (const step of steps) expect(step.run ?? "").not.toMatch(/\bnpx\b/);
    }
  });
});
