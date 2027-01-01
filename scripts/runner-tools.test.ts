import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// Every Windows job starts by checking that the runner image has the tools it runs
// (scripts/check-runner-tools.sh), and this keeps that list whole.
//
// GitHub replaces its runner images every week or so. win25-vs2026/20261207.335 had no unzip in
// bash, and the Desktop build failed half an hour in, at "Fetch Tauri's bundling tools", with
// "unzip: command not found" (OpenBot pull request #3391). Nothing had said the build needed unzip.
// Here, each Windows job's steps, and the scripts they call, are read for the tools they run, and
// a tool missing from the job's check fails this test, so the next image to drop one fails a job
// at its first step, by name.

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");
const GUARD = "scripts/check-runner-tools.sh";

// Tools a Windows image could lack or drop. Shell builtins and Bash's own core utilities are left
// out; anything a job adds by itself (setup-bun's bun, setup-go's go) is not the image's.
const WATCHED = [
  "7z",
  "awk",
  "az",
  "cargo",
  "curl",
  "cut",
  "cygpath",
  "gh",
  "git",
  "grep",
  "gzip",
  "jq",
  "make",
  "minisign",
  "mktemp",
  "node",
  "npm",
  "openssl",
  "perl",
  "python",
  "python3",
  "rsync",
  "rustc",
  "rustup",
  "sed",
  "sha256sum",
  "shasum",
  "tar",
  "uname",
  "unzip",
  "wget",
  "xxd",
  "xz",
  "zip",
  "zstd",
];

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  shell?: string;
  "working-directory"?: string;
};
type Job = {
  name?: string;
  "runs-on"?: string;
  strategy?: { matrix?: unknown };
  steps?: Step[];
};

const workflows = readdirSync(WORKFLOWS).filter((file) =>
  /\.ya?ml$/.test(file),
);
const jobsOf = (file: string) =>
  (
    Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as {
      jobs?: Record<string, Job>;
    }
  ).jobs ?? {};

/** A job that runs on Windows, by its runner or by a matrix that names one. */
export function runsOnWindows(job: Job): boolean {
  return /windows/i.test(
    `${job["runs-on"] ?? ""} ${JSON.stringify(job.strategy?.matrix ?? "")}`,
  );
}

/** A step a Windows leg skips: its `if` picks platforms by name, and Windows is not one of them. */
export function skippedOnWindows(step: Step): boolean {
  const picked = [...(step.if ?? "").matchAll(/==\s*'([^']*)'/g)].map(
    (m) => m[1],
  );
  const platforms = picked.filter((value) =>
    /^(windows|macos|linux|ubuntu)/i.test(value),
  );
  return (
    platforms.length > 0 && !platforms.some((value) => /^windows/i.test(value))
  );
}

const escapeRegExp = (tool: string) =>
  tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The watched tools a shell or PowerShell script runs: each word in command position, at the start
 * of a line or after `;`, `&`, `|`, `(`, `$(`, a backquote, `then`, `do`, `else` or `!`. Comments
 * are not read, nor a line that ends `# not on Windows`, which is how a script marks the branch
 * another platform takes.
 */
export function shellTools(text: string): Set<string> {
  const found = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || /#\s*not on Windows\b/.test(line)) continue;
    for (const tool of WATCHED) {
      const position = new RegExp(
        `(?:^|[;&|(\`{]|\\$\\(|\\b(?:then|do|else|exec|xargs)\\s|!\\s)\\s*${escapeRegExp(tool)}(?:\\.exe)?(?=[\\s;|&)]|$)`,
      );
      if (position.test(line)) found.add(tool);
    }
  }
  return found;
}

/** The watched tools a TypeScript script spawns: an argv array that starts with the tool's name. */
export function spawnedTools(text: string): Set<string> {
  const found = new Set<string>();
  for (const tool of WATCHED) {
    if (
      new RegExp(`\\[\\s*["'\`]${escapeRegExp(tool)}["'\`]\\s*[,\\]]`).test(
        text,
      )
    )
      found.add(tool);
  }
  return found;
}

/** A shell or PowerShell script without its comment lines, which name scripts it does not run. */
const uncommented = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");

/** Repository paths of the scripts a piece of text names, resolved from each of `bases`. */
function scriptsNamed(text: string, bases: string[]): string[] {
  const paths: string[] = [];
  for (const match of text.matchAll(/[\w./-]*[\w-]+\.(?:sh|ts|ps1)\b/g)) {
    for (const base of bases) {
      const path = normalize(join(base, match[0]));
      if (!path.startsWith("..") && existsSync(join(ROOT, path))) {
        paths.push(path);
        break;
      }
    }
  }
  return paths;
}

/** The watched tools a job's Windows steps run, with the scripts they reach that run each one. */
export function toolsRun(job: Job): Map<string, string[]> {
  const where = new Map<string, string[]>();
  const add = (tools: Set<string>, origin: string) => {
    for (const tool of tools)
      where.set(tool, [...(where.get(tool) ?? []), origin]);
  };
  const read = new Set<string>();
  const follow = (path: string) => {
    if (read.has(path) || path === GUARD || path.endsWith(".test.ts")) return;
    read.add(path);
    const text = readFileSync(join(ROOT, path), "utf8");
    if (path.endsWith(".ts")) {
      add(spawnedTools(text), path);
      return;
    }
    add(shellTools(text), path);
    for (const next of scriptsNamed(uncommented(text), [dirname(path), "."]))
      follow(next);
  };
  for (const step of job.steps ?? []) {
    if (!step.run || skippedOnWindows(step)) continue;
    const label = `step "${step.name ?? step.run.split("\n")[0]}"`;
    if (step.run.includes(GUARD)) continue;
    add(shellTools(step.run), label);
    const base = step["working-directory"] ?? ".";
    for (const path of scriptsNamed(uncommented(step.run), [base, "."]))
      follow(path);
  }
  return where;
}

/** The tools a job's runner check names, and where in the job it runs. */
export function guardOf(
  job: Job,
): { tools: string[]; index: number } | undefined {
  const steps = job.steps ?? [];
  const index = steps.findIndex((step) => step.run?.includes(GUARD));
  if (index < 0) return undefined;
  const line = steps[index].run!.split("\n").find((l) => l.includes(GUARD))!;
  const tools = line
    .slice(line.indexOf(GUARD) + GUARD.length)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return { tools, index };
}

const windowsJobs = workflows.flatMap((file) =>
  Object.entries(jobsOf(file))
    .filter(([, job]) => job.steps && runsOnWindows(job))
    .map(([id, job]) => ({ id: `${file} ${id}`, job })),
);

describe("Windows jobs check the runner image for the tools they run", () => {
  test("there are Windows jobs to check", () => {
    expect(windowsJobs.map((j) => j.id)).toContain("desktop-build.yml app");
  });

  for (const { id, job } of windowsJobs) {
    test(`${id} checks every tool it runs, first`, () => {
      const guard = guardOf(job);
      expect(guard, `${id} has no step that runs ${GUARD}`).toBeDefined();
      const steps = job.steps ?? [];
      // First thing after the checkout that brings the script: the last one, when a job checks out
      // again after a first try that failed (scripts/ci-downloads.test.ts).
      const checkout = steps.findLastIndex(
        (step, index) =>
          index < guard!.index && !!step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkout, `${id} has no checkout before it`).toBeGreaterThan(-1);
      expect(
        guard!.index,
        `${id}: the runner check must follow the checkout`,
      ).toBe(checkout + 1);
      const step = steps[guard!.index];
      expect(step.shell).toBe("bash");
      if (
        /macos|linux|ubuntu/i.test(JSON.stringify(job.strategy?.matrix ?? ""))
      ) {
        expect(step.if).toBe("runner.os == 'Windows'");
      }
      // Not the steps before it, which clear a failed checkout: the script isn't there yet.
      const after = { ...job, steps: steps.slice(guard!.index) };
      const missing = [...toolsRun(after)]
        .filter(([tool]) => !guard!.tools.includes(tool))
        .map(
          ([tool, origins]) => `${tool} (${[...new Set(origins)].join(", ")})`,
        );
      expect(
        missing,
        `${id} runs tools its runner check does not name`,
      ).toEqual([]);
    });
  }
});

// The daily smoke run checks every Windows runner for what any Windows job needs, so an image that
// drops one is found there before a release runs into it.
test("the runner image smoke run checks every tool a Windows job checks", () => {
  const smoke = guardOf(jobsOf("runner-image-smoke.yml").smoke);
  expect(smoke).toBeDefined();
  const needed = new Set(
    windowsJobs
      .filter(({ id }) => !id.startsWith("runner-image-smoke.yml"))
      .flatMap(({ job }) => guardOf(job)?.tools ?? []),
  );
  expect([...needed].filter((tool) => !smoke!.tools.includes(tool))).toEqual(
    [],
  );
});

describe("how tools are found", () => {
  test("a command in any position, not a word in an argument or a file name", () => {
    expect([...shellTools('unzip -q "$zip" -d "$dir"')]).toEqual(["unzip"]);
    expect(
      [...shellTools('got="$(sha256sum "$out" | cut -d" " -f1)"')].sort(),
    ).toEqual(["cut", "sha256sum"]);
    expect([...shellTools("if ! jq -e '.cli' x.json; then")]).toEqual(["jq"]);
    expect([...shellTools("& 7z e $installer '-oout'")]).toEqual(["7z"]);
    expect([
      ...shellTools('release_asset x nsis-3.11.zip "$work/nsis-3.11.zip"'),
    ]).toEqual([]);
    expect([...shellTools('echo "::error::tar failed"')]).toEqual([]);
    expect([...shellTools("# unzip it first")]).toEqual([]);
    expect([
      ...shellTools('  shasum -a 256 "$1" # not on Windows: macOS'),
    ]).toEqual([]);
    expect([...spawnedTools('run(["tar", "-xzf", archive])')]).toEqual(["tar"]);
    expect([...spawnedTools('const name = "tar.gz"')]).toEqual([]);
  });

  test("the steps another platform runs are not read for Windows", () => {
    expect(
      skippedOnWindows({
        if: "matrix.platform == 'linux' && inputs.channel != 'release'",
      }),
    ).toBe(true);
    expect(skippedOnWindows({ if: "matrix.platform == 'macos'" })).toBe(true);
    expect(
      skippedOnWindows({
        if: "matrix.platform == 'windows' || matrix.platform == 'linux'",
      }),
    ).toBe(false);
    expect(skippedOnWindows({ if: "inputs.channel != 'release'" })).toBe(false);
  });
});
