/**
 * Every shell script and every inline `run:` CI hands to bash parses as bash.
 *
 * A check that only reads a script's text never runs it, so a quote bash cannot close reaches CI
 * and fails every job that calls it at its first step. An apostrophe inside `"${VAR:?...}"` once
 * took down every real-browser job of a pull request that way. `bash -n` reads a script as bash
 * would without running it
 * (https://www.gnu.org/software/bash/manual/bash.html#The-Set-Builtin, `-n`).
 *
 * A `run:` is bash unless its step, its job, or its workflow names another shell, or its job runs on
 * Windows, whose default is PowerShell (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#defaultsrunshell).
 * Its `${{ }}` expressions are filled in by Actions before bash sees the text, so each is read as a
 * plain word here.
 */
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (2,500 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

type Step = { run?: string; shell?: string; name?: string };
type Job = {
  "runs-on"?: unknown;
  defaults?: { run?: { shell?: string } };
  steps?: Step[];
};
type Workflow = {
  defaults?: { run?: { shell?: string } };
  jobs?: Record<string, Job>;
  runs?: { steps?: Step[] };
};

function files(patterns: string[]): string[] {
  const found = new Set<string>();
  for (const pattern of patterns)
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: true }))
      if (!file.includes("node_modules/")) found.add(file);
  return [...found].sort();
}

/** What `bash -n` says about a script's text: empty when it parses. */
function parseError(text: string): string {
  const run = Bun.spawnSync(["bash", "-n"], {
    stdin: Buffer.from(text),
    stderr: "pipe",
  });
  return run.exitCode === 0 ? "" : run.stderr.toString().trim();
}

/** A `run:` as bash reads it once Actions has filled in its expressions. */
function asBash(run: string): string {
  return run.replace(/\$\{\{[\s\S]*?\}\}/g, "EXPR");
}

/** Each inline `run:` in a workflow or action that bash runs, as `file › job › step`. */
function bashRuns(
  file: string,
  text: string,
): { where: string; run: string }[] {
  const doc = parse(text) as Workflow | null;
  if (!doc) return [];
  const out: { where: string; run: string }[] = [];
  const add = (
    where: string,
    steps: Step[] | undefined,
    shell: string | undefined,
  ) => {
    for (const [index, step] of (steps ?? []).entries()) {
      if (typeof step?.run !== "string") continue;
      const own = step.shell ?? shell ?? "bash";
      if (!/^bash\b/.test(own)) continue;
      out.push({
        where: `${where} › ${step.name ?? `step ${index + 1}`}`,
        run: step.run,
      });
    }
  };
  for (const [name, job] of Object.entries(doc.jobs ?? {})) {
    const windows = JSON.stringify(job["runs-on"] ?? "")
      .toLowerCase()
      .includes("windows");
    const shell =
      job.defaults?.run?.shell ??
      doc.defaults?.run?.shell ??
      (windows ? "pwsh" : undefined);
    add(`${file} › ${name}`, job.steps, shell);
  }
  add(file, doc.runs?.steps, undefined);
  return out;
}

describe("what CI hands to bash parses", () => {
  test("every shell script under .github/ and scripts/", () => {
    const scripts = files([".github/**/*.sh", "scripts/**/*.sh"]);
    expect(scripts.length).toBeGreaterThan(10);
    const broken = scripts.flatMap((file) => {
      const error = parseError(readFileSync(join(ROOT, file), "utf8"));
      return error ? [`${file}: ${error}`] : [];
    });
    expect(broken).toEqual([]);
  });

  test("every inline run: in a workflow or action that bash runs", () => {
    const yamls = files([
      ".github/workflows/*.{yml,yaml}",
      ".github/actions/**/action.{yml,yaml}",
    ]);
    const runs = yamls.flatMap((file) =>
      bashRuns(file, readFileSync(join(ROOT, file), "utf8")),
    );
    expect(runs.length).toBeGreaterThan(100);
    const broken = runs.flatMap(({ where, run }) => {
      const error = parseError(asBash(run));
      return error ? [`${where}: ${error}`] : [];
    });
    expect(broken).toEqual([]);
  });

  test("a quote bash cannot close is caught, in a script and in a run:", () => {
    // The shape that broke: an apostrophe inside "${VAR:?...}".
    const broken = `: "$${"{"}IMAGE:?names Playwright's image}"\necho ok\n`;
    expect(parseError(broken)).toContain("unexpected EOF");
    const dir = mkdtempSync(join(tmpdir(), "shell-parse-"));
    const workflow = join(dir, "w.yml");
    writeFileSync(
      workflow,
      [
        "jobs:",
        "  linux:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - name: broken",
        "        run: |",
        `          ${broken.split("\n")[0]}`,
        "      - name: expression",
        `        run: echo $${"{{"} github.sha }}`,
        "  windows:",
        "    runs-on: windows-latest",
        "    steps:",
        "      - run: Write-Host 'it''s PowerShell'",
        "      - shell: bash",
        "        run: echo bash on windows",
      ].join("\n"),
    );
    const runs = bashRuns("w.yml", readFileSync(workflow, "utf8"));
    expect(runs.map((r) => r.where)).toEqual([
      "w.yml › linux › broken",
      "w.yml › linux › expression",
      "w.yml › windows › step 2",
    ]);
    expect(parseError(asBash(runs[0]?.run ?? ""))).toContain("unexpected EOF");
    expect(parseError(asBash(runs[1]?.run ?? ""))).toBe("");
  });
});
