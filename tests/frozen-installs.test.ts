import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Every `bun install` that CI or an image runs installs from a lockfile.
 *
 * The Mastra Bot had none: its CI step and its Dockerfile ran a plain `bun install` against
 * `"*"` ranges, so every run resolved the registry afresh. CI failed the day a dependency's new
 * release was still reaching npm's CDN (a 404 for a version minutes old), and the Bot's image
 * could ship different code from one build to the next with nothing in the tree changed.
 *
 * `--frozen-lockfile` alone does not hold this. With no `bun.lock` beside the package.json, Bun
 * resolves freshly and exits 0, so the lockfile's presence is checked too: in the directory a CI
 * step installs in, and as a COPY ahead of the install in a Dockerfile.
 */

const root = join(import.meta.dir, "..");

type Step = { run?: string; "working-directory"?: string };
type Workflow = {
  jobs?: Record<
    string,
    { steps?: Step[]; strategy?: { matrix?: Record<string, unknown> } }
  >;
};

/** A step's directory, once per value its job's matrix gives `${{ matrix.<key> }}`. */
function expandMatrix(
  dir: string,
  matrix: Record<string, unknown> = {},
): string[] {
  const key = dir.match(/\$\{\{\s*matrix\.(\w+)\s*\}\}/)?.[1];
  if (!key) return [dir];
  const values = matrix[key];
  if (!Array.isArray(values)) return [dir];
  return values.map((value) => dir.replace(/\$\{\{[^}]*\}\}/, String(value)));
}

function workflowInstalls() {
  const dir = join(root, ".github/workflows");
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .flatMap((name) => {
      const workflow = Bun.YAML.parse(
        readFileSync(join(dir, name), "utf8"),
      ) as Workflow;
      return Object.entries(workflow.jobs ?? {}).flatMap(
        ([job, { steps, strategy }]) =>
          (steps ?? []).flatMap((step) =>
            (step.run ?? "")
              .split("\n")
              .filter((line) => /\bbun install\b/.test(line))
              .flatMap((line) =>
                expandMatrix(
                  line.match(/\bcd\s+(\S+)\s*&&/)?.[1] ??
                    step["working-directory"] ??
                    ".",
                  strategy?.matrix,
                ).map((cwd) => ({
                  where: `${name} ${job} (${cwd}): ${line.trim()}`,
                  line,
                  cwd,
                })),
              ),
          ),
      );
    });
}

function dockerfiles(dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return dockerfiles(path);
    return /^Dockerfile/.test(entry.name) ? [path] : [];
  });
}

function dockerInstalls() {
  return dockerfiles().flatMap((path) => {
    const lines = readFileSync(path, "utf8").split("\n");
    return lines.flatMap((line, index) => {
      if (!/^RUN\b.*\bbun install\b/.test(line)) return [];
      const dir = line.match(/\bcd\s+(\S+)\s*&&/)?.[1];
      const lock = dir ? `${dir}/bun.lock` : "bun.lock";
      return [
        {
          where: `${path.slice(root.length + 1)}:${index + 1}: ${line.trim()}`,
          line,
          copiesLock: lines
            .slice(0, index)
            .some((before) => /^COPY\b/.test(before) && before.includes(lock)),
        },
      ];
    });
  });
}

describe("bun installs come from a lockfile", () => {
  test("CI finds installs to check", () => {
    // A parser that matched nothing would pass every assertion below.
    expect(workflowInstalls().length).toBeGreaterThan(5);
    // The Bot built with Bun: agent-mastra.
    expect(dockerInstalls().length).toBeGreaterThanOrEqual(1);
  });

  test("every CI install is frozen, in a directory with a bun.lock", () => {
    const loose = workflowInstalls().filter(
      ({ line, cwd }) =>
        !line.includes("--frozen-lockfile") ||
        !existsSync(join(root, cwd, "bun.lock")),
    );
    expect(loose.map(({ where }) => where)).toEqual([]);
  });

  test("every Dockerfile install is frozen, after a COPY of its bun.lock", () => {
    const loose = dockerInstalls().filter(
      ({ line, copiesLock }) =>
        !line.includes("--frozen-lockfile") || !copiesLock,
    );
    expect(loose.map(({ where }) => where)).toEqual([]);
  });
});

// --- Every bun install through setup-bun's bun -------------------------------------------------

/**
 * setup-bun puts a `bun` on the PATH whose installs run again when a package arrives broken
 * (.github/actions/setup-bun/bun-with-retry.sh; a broken tarball turned main red on 1 Jan 2027). A step
 * gets it by writing plain `bun install`, in bash, after setup-bun. This finds the installs that don't.
 */
function installsPastRetry(files: string[], read: (file: string) => string) {
  type Run = { uses?: string; run?: string; shell?: string };
  type Defaults = { run?: { shell?: string } };
  type Job = { steps?: Run[]; defaults?: Defaults; "runs-on"?: unknown };
  type Doc = {
    jobs?: Record<string, Job>;
    defaults?: Defaults;
    runs?: { steps?: Run[] };
  };
  const yaml = files.filter((file) =>
    /^\.github\/(workflows|actions)\/.+\.ya?ml$/.test(file),
  );
  const docs = new Map(
    yaml.map((file) => [file, Bun.YAML.parse(read(file)) as Doc]),
  );
  // setup-bun, bun.sh run by an action another repository calls, or an action that has either.
  const sets = (step: Run, seen: string[] = []): boolean => {
    if (/setup-bun$/.test(step.uses ?? "")) return true;
    if (/"\$BUN_SH" install/.test(step.run ?? "")) return true;
    const action = step.uses?.match(/\.github\/actions\/[\w-]+$/)?.[0];
    if (!action || seen.includes(action)) return false;
    const steps = docs.get(`${action}/action.yml`)?.runs?.steps ?? [];
    return steps.some((each) => sets(each, [...seen, action]));
  };
  const install = /\bbun(\.exe)?["']?\s+(install|i|ci|add)\s/;
  const found: string[] = [];
  for (const [file, doc] of docs) {
    const groups: [string, Job][] = doc?.runs
      ? [["", { steps: doc.runs.steps }]]
      : Object.entries(doc?.jobs ?? {});
    for (const [name, job] of groups) {
      const steps = job.steps ?? [];
      const first = steps.findIndex((step) => sets(step));
      steps.forEach((step, index) => {
        const shell =
          step.shell ??
          job.defaults?.run?.shell ??
          doc.defaults?.run?.shell ??
          (/windows/.test(JSON.stringify(job["runs-on"] ?? ""))
            ? "pwsh"
            : "bash");
        for (const raw of (step.run ?? "").split("\n")) {
          const line = `${raw} `;
          if (/^\s*#|^\s*echo\s/.test(line) || !install.test(line)) continue;
          const why = [
            // An action without setup-bun of its own runs in a job that has it.
            (first < 0 ? !doc?.runs : first > index) &&
              'add "uses: $/.github/actions/setup-bun" before it',
            /[\w}"']\/bun(\.exe)?["']?\s+(install|i|ci|add)\s/.test(line) &&
              'write plain "bun install", not a path to bun',
            !/^bash\b/.test(shell) && `run it with "shell: bash", not ${shell}`,
          ].filter(Boolean);
          if (why.length)
            found.push(
              `${[file, name].filter(Boolean).join(" ")}: a broken download would fail this install at once; ${why.join("; ")}: ${raw.trim()}`,
            );
        }
      });
    }
  }
  return found;
}

test("every bun install in CI runs again when a package arrives broken", () => {
  const files = Bun.spawnSync(["git", "ls-files", ".github"], { cwd: root })
    .stdout.toString()
    .split("\n")
    .filter(Boolean);
  const found = installsPastRetry(files, (file) =>
    readFileSync(join(root, file), "utf8"),
  )
    // Windows signing's own installs, in PowerShell, which has no retry: a change to a signing job
    // is made on its own.
    .filter(
      (each) =>
        !/^\.github\/workflows\/(desktop-signing\.yml sign|desktop-shell-updates\.yml signed-artifacts): /.test(
          each,
        ),
    );
  expect(found, `\n${found.join("\n")}\n`).toEqual([]);
});

test("a new install that goes past the retry is named, with what to use", () => {
  const job = (...steps: string[]) =>
    `on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map((step) => `      - ${step}\n`).join("")}`;
  const found = (text: string) =>
    installsPastRetry([".github/workflows/w.yml"], () => text);
  const setup = "uses: $/.github/actions/setup-bun";
  expect(found(job(setup, "run: bun install --frozen-lockfile"))).toEqual([]);
  for (const [steps, use] of [
    [["run: bun install --frozen-lockfile"], "actions/setup-bun"],
    [["run: cd app && bun ci", setup], "actions/setup-bun"],
    [[setup, "run: $RUNNER_TEMP/x/bun install"], "plain"],
    [[setup, "run: bun add left-pad\n        shell: pwsh"], "shell: bash"],
  ] as const) {
    const named = found(job(...steps));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain(use);
  }
});

/**
 * In CI the first `bun` on the PATH is a script, not Bun. Copied, mounted, hashed or packed in place
 * of Bun it does nothing, as a Mac test found (1 Jan 2027). These look the file up and may hand it on.
 */
const LOOKS_UP_BUN = String.raw`\$\(\s*(command -v|which|type -P) bun\b|\.join\("bun"\)|\bwhich\(\s*["']bun["']`;

/** They only run what they find, which the script is fine for. */
const ONLY_RUNS_IT = [
  "agent-claude-sdk/tests/test_compaction_point_in_query.py",
  "shared/aimock.py",
  "tests/aimock_recorded.py",
];

test("nothing takes the first bun on the PATH for Bun's own executable", () => {
  const pattern = new RegExp(LOOKS_UP_BUN);
  for (const line of [
    '--volume "$(command -v bun):/usr/local/bin/bun:ro"',
    'cp "$(which bun)" app/bin/bun',
    '.map(|dir| dir.join("bun"))',
    'copyFileSync(Bun.which("bun"), out)',
  ])
    expect(line).toMatch(pattern);
  const search = Bun.spawnSync(
    [
      "git",
      "grep",
      "-nIP",
      LOOKS_UP_BUN,
      "--",
      ":!tests/frozen-installs.test.ts",
      ...ONLY_RUNS_IT.map((file) => `:!${file}`),
    ],
    { cwd: root },
  );
  // 1 is "nothing found"; anything else is a search that did not run.
  expect(search.exitCode, `${search.stderr}`).toBeLessThan(2);
  const found = search.stdout.toString();
  expect(
    found,
    `\nAsk Bun where it is instead, "bun -p process.execPath" (in Rust tests, test_support::real_bun):\n${found}`,
  ).toBe("");
});
