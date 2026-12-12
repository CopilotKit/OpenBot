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
 *
 * And none of them reads a failed command's exit status on a line `set -e` never reaches.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

// Each test starts processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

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

/**
 * The lines of a script that read `$?` where `errexit` has already ended the script on the failure
 * they mean to read. Under `set -e` (and every bash `run:` is `bash -e`), a bare command that fails
 * ends the script there, so `status=$?` on the next line only ever reads 0: the Date bomb's Rust
 * proof failed every leg that way, on the very exit (101) it went on to check for. Bash leaves
 * errexit off for a command in an `if` test or on the left of `||` / `&&`
 * (https://www.gnu.org/software/bash/manual/bash.html#The-Set-Builtin, `-e`), so a status is read
 * on the same line (`cmd && status=0 || status=$?`), in the branch of the `if` that tested it, or
 * after `set +e`. Inside a command substitution bash turns errexit off unless `inherit_errexit` is
 * set, and a `$?` inside a single-quoted program (perl -e '...') is not the shell's.
 */
function skippedStatusReads(text: string, errexit: boolean): string[] {
  const found: string[] = [];
  let on = errexit;
  let inherit = false;
  let substitution = 0;
  let quoted = false;
  let previous = "";
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    let code = lines[i] ?? "";
    while (code.endsWith("\\") && i + 1 < lines.length) {
      i++;
      code = `${code.slice(0, -1)} ${lines[i]}`;
    }
    const line = code.trim();
    // A single quote opened on an earlier line and still open: the text of another program.
    const wasQuoted = quoted;
    if (!wasQuoted && (!line || line.startsWith("#"))) continue;
    const quotes = line
      .replace(/"(\\.|[^"\\])*"/g, "")
      .replace(/\s#.*$/, "")
      .match(/'/g);
    if ((quotes ?? []).length % 2) quoted = !quoted;
    if (wasQuoted) continue;
    if (line.startsWith(")")) substitution = Math.max(0, substitution - 1);
    if (/^set\s+(-[A-Za-z]*e[A-Za-z]*|-o\s+errexit)\b/.test(line)) on = true;
    if (/^set\s+(\+[A-Za-z]*e[A-Za-z]*|\+o\s+errexit)\b/.test(line)) on = false;
    if (/^shopt\s+-s\s+.*\binherit_errexit\b/.test(line)) inherit = true;
    const read = line.search(/\$\{?\?/);
    if (on && read >= 0 && (substitution === 0 || inherit)) {
      const before = line.slice(0, read);
      const safe =
        before.includes("||") ||
        /^(if|elif|while|until|trap)\b/.test(line) ||
        /(^|[\s;])(then|else|do)$/.test(previous);
      if (!safe) found.push(`${start + 1}: ${line}`);
    }
    if (line.endsWith("$(")) substitution++;
    previous = line;
  }
  return found;
}

describe("a script reads a failed command's exit status only where errexit lets it", () => {
  test("the rule catches the shape that broke, and leaves the forms that work alone", () => {
    // The Date bomb's Rust proof as it was (.github/actions/date-bomb, before --expect-exit).
    const broke = [
      "set -uo pipefail",
      'rust "$DAYS"',
      "status=$?",
      'if [ "$status" -ne 101 ]; then exit 1; fi',
    ].join("\n");
    expect(skippedStatusReads(broke, true)).toEqual(["3: status=$?"]);
    for (const works of [
      // stop-run.yml, supersede.yml
      '"$@" >"$out" 2>"$err" && status=0 || status=$?',
      // model-lifecycle.yml, model-lock.yml
      "set +e\nbun scripts/model-lifecycle.ts\ncode=$?",
      // scripts/processes.sh
      'if pids="$(pgrep -f x)"; then\n  :\nelse\n  status=$?\nfi',
      'bash retry.sh docker pull -q "$image" >/dev/null || exit $?',
      "trap 'echo $?' EXIT",
      // desktop/scripts/verify-mac-arch.sh: perl's own $?, and a read inside $( ).
      'answer="$(\n  {\n    perl -e \'\n      waitpid $pid, 0;\n      exit($? >> 8);\n    \' "$helper"\n    echo "$?" >status\n  } | head -n 1\n)" || true',
    ])
      expect(skippedStatusReads(works, true), works).toEqual([]);
    // A script without errexit reads `$?` anywhere (scripts/retry.sh, scripts/gh.sh).
    expect(
      skippedStatusReads('set -uo pipefail\n"$@"\nstatus=$?', false),
    ).toEqual([]);
    expect(
      skippedStatusReads('set -euo pipefail\n"$@"\nstatus=$?', false),
    ).toEqual(["3: status=$?"]);
  });

  test("bash itself ends the step before a bare read, and reaches the read the rule allows", () => {
    // As the runner runs a `shell: bash` step: bash --noprofile --norc -eo pipefail {0}.
    const step = (body: string) =>
      Bun.spawnSync(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", body],
        { stdout: "pipe", stderr: "pipe" },
      );
    const fails = "set -uo pipefail\nproof() { return 101; }\n";
    const bare = step(`${fails}proof\nstatus=$?\necho "read $status"`);
    expect(bare.exitCode).toBe(101);
    expect(bare.stdout.toString()).toBe("");
    const guarded = step(
      `${fails}proof && status=0 || status=$?\necho "read $status"`,
    );
    expect(guarded.exitCode).toBe(0);
    expect(guarded.stdout.toString().trim()).toBe("read 101");
  });

  test("no bash run: in a workflow or action, and no errexit script, reads a status errexit skipped", () => {
    const yamls = files([
      ".github/workflows/*.{yml,yaml}",
      ".github/actions/**/action.{yml,yaml}",
    ]);
    const runs = yamls.flatMap((file) =>
      bashRuns(file, readFileSync(join(ROOT, file), "utf8")),
    );
    expect(runs.length).toBeGreaterThan(100);
    const found = runs.flatMap(({ where, run }) =>
      skippedStatusReads(asBash(run), true).map((line) => `${where}:${line}`),
    );
    const scripts = Bun.spawnSync(["git", "ls-files", "--", "*.sh"], {
      cwd: ROOT,
    })
      .stdout.toString()
      .split("\n")
      .filter(Boolean);
    expect(scripts.length).toBeGreaterThan(10);
    for (const file of scripts)
      for (const line of skippedStatusReads(
        readFileSync(join(ROOT, file), "utf8"),
        false,
      ))
        found.push(`${file}:${line}`);
    expect(
      found,
      "read the status on the command's own line (`cmd && status=0 || status=$?`), or let a tool give the verdict in its exit (date-bomb.ts run --expect-exit)",
    ).toEqual([]);
  });
});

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
