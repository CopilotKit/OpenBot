/**
 * Every job a schedule or a run by hand starts names any secret it reads that is not set, before
 * any step that reads one, and never prints a value (.github/actions/secrets-preflight).
 *
 * FOUND 11 DECEMBER 2026. Nightlies went red on a secret that was not set, and nothing said so first:
 * one stopped with a line deep in its own script, another's log showed a guard's text and had to be
 * read in full to see the guard had not fired. Nothing said, first thing, which secrets the job reads
 * and which of them were set. Now:
 *
 * - every job with steps in a workflow that runs on a schedule or by hand (`workflow_dispatch`), and
 *   that reads any secret but GITHUB_TOKEN, has the preflight before every step that reads one
 *   (only steps that read no secret, such as a guard that refuses any ref but main, may come
 *   before it);
 * - the preflight lists every secret the job reads, each as required (the job fails at once, naming
 *   it) or optional with the reason the job runs without it (a notice), and lists nothing it does
 *   not read;
 * - its `env` hands it, under each listed name, whether that secret is set and never its value, and
 *   nothing else;
 * - the check itself names what is missing and never prints a value (run here on real inputs).
 *
 * A job that calls a reusable workflow (`uses:` at the job) has no steps: the called file's own jobs
 * are held to this when it runs by hand or on a schedule too.
 *
 * ci-reads: .github/workflows/** .github/actions/secrets-preflight/**
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// Starts processes or a browser (scripts/test-timeouts.ts): its slowest test took 0.1 s, so
// the 15-second floor rather than bun's 5-second default, for a busy runner.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");
/** The check, as the action runs it (its one step's `run`, under bash -eo pipefail). */
const RUN = (
  parse(
    readFileSync(
      join(ROOT, ".github/actions/secrets-preflight/action.yml"),
      "utf8",
    ),
  ) as { runs: { steps: { run: string }[] } }
).runs.steps[0]?.run as string;
const PREFLIGHT = "$/.github/actions/secrets-preflight";
const SECRET = /secrets\.([A-Za-z_][A-Za-z0-9_]*)/g;

type Step = {
  uses?: string;
  with?: { required?: string; optional?: string };
  env?: Record<string, string>;
};
type Job = { steps?: Step[]; uses?: string };
type Workflow = { on?: unknown; jobs?: Record<string, Job> };

/** The `on:` of a workflow, as its trigger names (YAML reads a bare `on` as true). */
function triggers(workflow: Record<string, unknown>): string[] {
  const on = workflow.on ?? workflow.true;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on as string[];
  return on && typeof on === "object" ? Object.keys(on) : [];
}

/** The secrets read in `${{ }}` expressions (a script's own text, `docs/secrets.md`, is not one). */
const names = (text: string) =>
  new Set(
    [...text.matchAll(/\$\{\{[^}]*\}\}/g)]
      .flatMap((expression) => [...expression[0].matchAll(SECRET)])
      .map((match) => match[1] as string)
      .filter((name) => name !== "GITHUB_TOKEN"),
  );

/** What the preflight step lists: required names, and optional `NAME: reason` lines. */
function listed(step: Step) {
  const required = (step.with?.required ?? "").split(/\s+/).filter(Boolean);
  const optional = (step.with?.optional ?? "")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const at = line.indexOf(":");
      return {
        name: (at < 0 ? line : line.slice(0, at)).trim(),
        reason: at < 0 ? "" : line.slice(at + 1).trim(),
      };
    });
  return { required, optional };
}

/** Every problem with the preflights of this tree's workflows, one line each. */
export function problems(directory = WORKFLOWS): string[] {
  const found: string[] = [];
  for (const file of readdirSync(directory).filter((f) => /\.ya?ml$/.test(f))) {
    const workflow = parse(
      readFileSync(join(directory, file), "utf8"),
    ) as Workflow & Record<string, unknown>;
    const on = triggers(workflow);
    if (!on.includes("schedule") && !on.includes("workflow_dispatch")) continue;
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      if (!job.steps) continue;
      // Steps that read no secret (a guard that refuses any ref but main) may come first; the
      // preflight still comes before every step that reads one.
      const at = job.steps.findIndex((step) => step.uses === PREFLIGHT);
      const where = `${file} job ${id}`;
      if (at < 0) {
        const all = names(JSON.stringify(job));
        if (all.size)
          found.push(
            `${where} reads ${[...all].join(", ")} and its first step is not ${PREFLIGHT}`,
          );
        continue;
      }
      const before = names(JSON.stringify(job.steps.slice(0, at)));
      if (before.size)
        found.push(
          `${where} reads ${[...before].join(", ")} before its ${PREFLIGHT} step`,
        );
      const first = job.steps[at] as Step;
      const reads = names(JSON.stringify(job.steps.slice(at + 1)));
      for (const name of before) reads.add(name);
      // Whatever the job reads outside its steps (its env, `if`, matrix) counts too.
      const outside = names(JSON.stringify({ ...job, steps: undefined }));
      for (const name of outside) reads.add(name);
      const { required, optional } = listed(first);
      const both = [...required, ...optional.map((o) => o.name)];
      for (const name of reads)
        if (!both.includes(name))
          found.push(
            `${where} reads ${name}, and its preflight does not list it`,
          );
      for (const name of both)
        if (!reads.has(name))
          found.push(
            `${where}'s preflight lists ${name}, which the job does not read`,
          );
      for (const name of both)
        if (
          first.env?.[name]?.replace(/\s+/g, "") !== `\${{secrets.${name}!=''}}`
        )
          found.push(
            `${where}'s preflight is not handed ${name} as \${{ secrets.${name} != '' }} in its env, whether it is set and never its value`,
          );
      for (const name of Object.keys(first.env ?? {}))
        if (!both.includes(name))
          found.push(
            `${where}'s preflight env holds ${name}, which it does not list`,
          );
      for (const { name, reason } of optional)
        if (!reason)
          found.push(
            `${where}'s optional ${name} says no reason the job runs without it`,
          );
      if (new Set(both).size !== both.length)
        found.push(`${where}'s preflight lists a secret twice`);
    }
  }
  return found.sort();
}

function check(env: Record<string, string>) {
  const result = Bun.spawnSync(["bash", "-eo", "pipefail", "-c", RUN], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

describe("every job a schedule or a run by hand starts checks the secrets it reads, first", () => {
  test("in every workflow here", () => {
    expect(problems()).toEqual([]);
  });

  test("a job that reads a secret its preflight does not list is found", () => {
    const listedNot = problems(
      join(import.meta.dir, "fixtures/secrets-preflight"),
    );
    expect(listedNot).toEqual(
      [
        "read-before.yml job check reads SOME_KEY before its $/.github/actions/secrets-preflight step",
        "unlisted.yml job check reads OTHER_KEY, and its preflight does not list it",
        "unpreflighted.yml job check reads SOME_KEY and its first step is not $/.github/actions/secrets-preflight",
      ].sort(),
    );
  });
});

describe("the check", () => {
  test("passes when every required secret is set", () => {
    const { code, out } = check({
      PREFLIGHT_REQUIRED: "ONE TWO",
      ONE: "true",
      TWO: "true",
    });
    expect(code).toBe(0);
    expect(out).toContain("Secrets checked: 2, every required one set");
  });

  test("fails naming every required secret not set", () => {
    const { code, out } = check({
      PREFLIGHT_REQUIRED: "ONE\nTWO THREE",
      ONE: "false",
      TWO: "true",
    });
    expect(code).toBe(1);
    expect(out).toContain("::error title=Secret not set::ONE is not set");
    expect(out).toContain("::error title=Secret not set::THREE is not set");
    expect(out).not.toContain("TWO is not set");
  });

  test("an optional secret not set is a notice with its reason, and the job goes on", () => {
    const { code, out } = check({
      PREFLIGHT_REQUIRED: "ONE",
      PREFLIGHT_OPTIONAL:
        "XAI_API_KEY: the xAI leg is skipped without it\nTWO: never",
      ONE: "true",
      TWO: "true",
    });
    expect(code).toBe(0);
    expect(out).toContain(
      "::notice title=Optional secret not set::XAI_API_KEY: the xAI leg is skipped without it",
    );
    expect(out).not.toContain("TWO is not set");
  });

  test("a value handed to it by mistake counts as not set, and is never printed", () => {
    const value = "s3cr3t-value-never-printed";
    const { code, out } = check({ PREFLIGHT_REQUIRED: "ONE", ONE: value });
    expect(code).toBe(1);
    expect(out).toContain("::error title=Secret not set::ONE is not set");
    expect(out).not.toContain(value);
  });

  test("refuses a name that is not one, or an optional secret with no reason", () => {
    expect(check({ PREFLIGHT_REQUIRED: "BAD-NAME" }).code).toBe(2);
    expect(check({ PREFLIGHT_OPTIONAL: "XAI_API_KEY" }).code).toBe(2);
    expect(check({ PREFLIGHT_OPTIONAL: "XAI_API_KEY:   " }).code).toBe(2);
  });
});
