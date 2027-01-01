/**
 * THE CI-OF-CI SET, DERIVED, NEVER HAND-PICKED. Every test file anywhere in the repository (tests/,
 * scripts/, e2e/, server/, the agent folders...) that reads anything CI runs on: a workflow, an
 * action, the budgets, the shared CI config under .github/, or a scripts/ci-* script. It reads one
 * itself, or through a module it imports (a helper that loads the workflows), at any depth.
 *
 * A hand-picked list missed a test that pins a workflow's runners, and main went red on a CI-only
 * change that had passed the list (10 December 2026).
 *
 *   bun scripts/ci-of-ci.ts          lists what `run` runs, one path per line: the set, and every
 *                                    test in tests/ or scripts/ that scans the repository
 *   bun scripts/ci-of-ci.ts run      runs those, each file from its own package (its bunfig), then
 *                                    format, lint and types of the files changed against
 *                                    origin/main (CI_OF_CI_BASE), and, where the repository checks
 *                                    them, the pull request's title and description: an admin merge
 *                                    skips CI's own jobs
 *

 * Run it before any CI-only merge (CONTRIBUTING.md). tests/ci-of-ci.test.ts holds the derivation to a
 * test that reads a workflow only through a helper.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { exitWritten } from "./exit-written";
import { GH } from "./gh";
import { staleTools } from "./installed-tools";

/** What makes a file read CI: a path under .github/, or a CI script. */
const READS_CI =
  /\.github[/\\]|["'`]\.github["'`]|scripts\/ci-[\w-]+|ci-budgets\.json|shared-ci\.json/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|js|mjs)$/;
const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
  ".turbo",
]);

/** The submodules' folders: another repository's tests, run by its own CI. */
function submodules(root: string): Set<string> {
  const file = join(root, ".gitmodules");
  if (!existsSync(file)) return new Set();
  return new Set(
    [...readFileSync(file, "utf8").matchAll(/^\s*path\s*=\s*(.+)$/gm)].map(
      (m) => (m[1] as string).trim(),
    ),
  );
}

function walk(root: string, at: string, skip: Set<string>, out: string[]) {
  for (const name of readdirSync(at)) {
    if (SKIP.has(name)) continue;
    const path = join(at, name);
    if (skip.has(relative(root, path))) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) walk(root, path, skip, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
}

const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

function resolveImport(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    join(base, "index.ts"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

/** A file's code without its comments: a comment that names a workflow reads nothing. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Whether a file reads CI itself or through what it imports, at any depth. */
function readsCi(file: string, seen = new Map<string, boolean>()): boolean {
  const known = seen.get(file);
  if (known !== undefined) return known;
  seen.set(file, false); // a cycle reads nothing more
  const text = code(readFileSync(file, "utf8"));
  let found = READS_CI.test(text);
  if (!found)
    for (const m of text.matchAll(IMPORT)) {
      const target = resolveImport(file, (m[1] ?? m[2] ?? m[3]) as string);
      // Test helpers and scripts, not the product's own source: product code that names .github is
      // not how a test reads CI, and following it would pull in every test of the product.
      if (target && !/[/\\]src[/\\]/.test(target) && readsCi(target, seen)) {
        found = true;
        break;
      }
    }
  seen.set(file, found);
  return found;
}

/** Every test file under `root` that reads CI, as paths relative to it, sorted. */
export function ciOfCi(root: string): string[] {
  const files: string[] = [];
  walk(root, root, submodules(root), files);
  const seen = new Map<string, boolean>();
  return files
    .filter((file) => readsCi(file, seen))
    .map((file) => relative(root, file))
    .sort();
}

/**
 * What makes a test a repository-wide scanner: it walks the tree (git ls-files, a directory read, a
 * glob). A public-text check reads every tracked file, not .github/, so the CI-of-CI set alone missed
 * it, and a CI-only change merged text it refuses (11 December 2026).
 */
const WALKS_TREE =
  /["'`]ls-files["'`]|\bls-files\b|\breaddirSync\(|\bBun\.Glob\b|\bnew Glob\(|\bglobSync\(/;

/** Every test in tests/ or scripts/ that scans the repository, as paths relative to root, sorted. */
export function scanners(root: string): string[] {
  const files: string[] = [];
  walk(root, root, submodules(root), files);
  return files
    .map((file) => relative(root, file))
    .filter((file) => /^(tests|scripts)[/\\]/.test(file))
    .filter((file) =>
      WALKS_TREE.test(code(readFileSync(join(root, file), "utf8"))),
    )
    .sort();
}

/** What `run` runs: the CI-of-CI set and the repository-wide scanners. */
export function runSet(root: string): string[] {
  return [...new Set([...ciOfCi(root), ...scanners(root)])].sort();
}

/**
 * The pull request's own title and description, which a squash merge makes the commit message on
 * main, checked the way CI's `release note` job checks them, where the repository has that check
 * (scripts/public-text.ts `text`): its own code, given the pull request as CI's event gives it.
 */
export function pullRequestTextCheck(
  root: string,
  pull: { number: number; repository: string } | undefined,
): Check | undefined {
  const script = join(root, "scripts", "public-text.ts");
  if (!existsSync(script)) return undefined;
  if (!pull)
    return {
      name: "pull request text",
      ok: true,
      output: "",
      notes: ["not checked here: no pull request for this branch yet"],
    };
  // The event outside the tree: a check writes nothing in it.
  const folder = mkdtempSync(join(tmpdir(), "ci-of-ci-event-"));
  const event = join(folder, "event.json");
  writeFileSync(
    event,
    JSON.stringify({ pull_request: { number: pull.number } }),
  );
  try {
    const run = spawn(["bun", script, "text"], root, {
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: pull.repository,
    });
    return {
      name: "pull request text",
      ok: run.code === 0,
      output: run.output.trim(),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** This branch's pull request, as `gh` finds it, or none. */
function currentPullRequest(
  root: string,
): { number: number; repository: string } | undefined {
  const view = Bun.spawnSync([...GH, "pr", "view", "--json", "number,url"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (view.exitCode !== 0) return undefined;
  const { number, url } = JSON.parse(view.stdout.toString()) as {
    number: number;
    url: string;
  };
  const repository = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1];
  return repository ? { number, repository } : undefined;
}

/** The nearest folder above a file with a package.json: where its tests run from. */
function packageOf(root: string, file: string): string {
  let at = dirname(join(root, file));
  while (at.startsWith(root) && !existsSync(join(at, "package.json")))
    at = dirname(at);
  return at.startsWith(root) ? at : root;
}

// --- Format, lint and types of what changed --------------------------------------------------------
//
// A CI-only merge at head skips CI's own format, lint and type jobs, so `run` does them too, on the
// files changed against the base: #1577 merged a test file biome then failed on main (10 December).

export type Check = {
  name: string;
  ok: boolean;
  output: string;
  /** What this machine could not check (a package not installed here), and how to make it. */
  notes?: string[];
};

const TOOLS = join(import.meta.dir, "..", "node_modules", ".bin");
/** The packages behind TOOLS that `run` runs: they must be the versions this checkout pins. */
const TOOL_PACKAGES = ["@biomejs/biome", "@typescript/native"];

/**
 * A path a tool reported, as the repository-relative path `changes` lists. A tool may print it
 * relative, absolute, or resolved through symlinks: Biome's GitHub reporter prints absolute paths
 * since 2.5.14, resolved, so on a Mac a checkout under /var/folders/... (a link to /private/var)
 * came back as /private/var/..., matched no changed file, and its warning was dropped. Both sides
 * are resolved first.
 */
function inRoot(root: string, reported: string): string {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  // A relative path is relative to the tool's working folder, which the system holds resolved: from
  // a link, `..` is the real folder's parent, not the link's (tsc names files that way).
  const cwd = real(root);
  return relative(cwd, real(resolve(cwd, reported)));
}
const BIOME_FILES = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|jsonc|css)$/;
const TS_FILES = /\.(ts|tsx|mts|cts)$/;
/** The config the type check writes beside a project for the run, and removes after it. */
const TYPE_CONFIG = "tsconfig.ci-of-ci.json";

function git(root: string, args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}

/** The files changed against where this branch left `base`, committed or not, and their new lines. */
export function changes(root: string, base: string) {
  const from = git(root, ["merge-base", base, "HEAD"]).trim();
  const lines = new Map<string, Set<number>>();
  let file: string | undefined;
  for (const line of git(root, [
    "diff",
    "-U0",
    "--no-color",
    "--diff-filter=ACMR",
    from,
  ]).split("\n")) {
    const target = /^\+\+\+ b\/(.+)$/.exec(line);
    if (target) {
      file = target[1] as string;
      lines.set(file, new Set());
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) lines.get(file)?.add(n);
    }
  }
  for (const untracked of git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ])
    .split("\n")
    .filter(Boolean)
    // The type check's own config, left behind by a run stopped part way, is not the change's.
    .filter((f) => basename(f) !== TYPE_CONFIG)) {
    const count = readFileSync(join(root, untracked), "utf8").split(
      "\n",
    ).length;
    lines.set(
      untracked,
      new Set(Array.from({ length: count }, (_, i) => i + 1)),
    );
  }
  const files = [...lines.keys()]
    .filter((f) => existsSync(join(root, f)))
    .sort();
  return { files, lines };
}

function spawn(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const run = Bun.spawnSync(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  return {
    code: run.exitCode,
    output: `${run.stdout.toString()}${run.stderr.toString()}`,
  };
}

/** Whether any line from `from` to `to` is one the change wrote. */
const touches = (
  written: Set<number> | undefined,
  from: number,
  to: number,
) => {
  for (let n = from; n <= Math.max(from, to); n++)
    if (written?.has(n)) return true;
  return false;
};

/**
 * Format and lint, as the repository's own `format:check` and `lint` do, on the changed files, and
 * judged, like the types, only on the lines the change wrote: a file's older warnings or formatting
 * do not fail a change that touched another of its lines (a comment sweep across many files did).
 */
function biome(root: string, changed: ReturnType<typeof changes>): Check {
  const targets = changed.files.filter((f) => BIOME_FILES.test(f));
  if (!targets.length)
    return {
      name: "format and lint",
      ok: true,
      output: "no file biome reads changed",
    };
  const problems: string[] = [];
  // Lint, one diagnostic per line with its range (the GitHub reporter's annotations). An info is a
  // notice, and fails like the rest: `bun run lint` fails on it too (scripts/biome-lint.ts).
  const lint = spawn(
    [
      join(TOOLS, "biome"),
      "lint",
      "--reporter=github",
      "--error-on-warnings",
      "--no-errors-on-unmatched",
      "--files-ignore-unknown=true",
      ...targets,
    ],
    root,
  );
  let annotated = false;
  for (const line of lint.output.split("\n")) {
    const at =
      /^::(?:error|warning|notice) title=([^,]*),file=([^,]+),line=(\d+),endLine=(\d+)[^:]*::(.*)$/.exec(
        line,
      );
    if (!at) continue;
    annotated = true;
    const file = inRoot(root, at[2] as string);
    if (touches(changed.lines.get(file), Number(at[3]), Number(at[4])))
      problems.push(`${file}:${at[3]} ${at[1]}: ${at[5]}`);
  }
  if (lint.code !== 0 && !annotated)
    problems.push(
      `biome lint stopped without a diagnostic:\n${lint.output.slice(-2000)}`,
    );
  // Format: what the formatter would rewrite, as line ranges of the file as it is.
  for (const file of targets) {
    const text = readFileSync(join(root, file), "utf8");
    const formatted = Bun.spawnSync(
      [join(TOOLS, "biome"), "format", `--stdin-file-path=${file}`],
      {
        cwd: root,
        stdin: new TextEncoder().encode(text),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const out = formatted.stdout.toString();
    if (formatted.exitCode !== 0 || !out || out === text) continue;
    const written = changed.lines.get(file);
    const before = text.split("\n");
    const after = out.split("\n");
    // The lines the formatter keeps, matched from each end; what lies between is what it rewrites.
    let start = 0;
    while (
      start < before.length &&
      start < after.length &&
      before[start] === after[start]
    )
      start++;
    let end = 0;
    while (
      end < before.length - start &&
      end < after.length - start &&
      before[before.length - 1 - end] === after[after.length - 1 - end]
    )
      end++;
    // Narrow the rewritten span to the lines that differ in it, one by one where they line up.
    const span = before.slice(start, before.length - end);
    const differing = span
      .map((line, i) => ({ line, n: start + i + 1 }))
      .filter(({ line }) => !after.includes(line))
      .map(({ n }) => n);
    const lines = differing.length ? differing : [start + 1];
    const mine = lines.filter((n) => written?.has(n));
    if (mine.length)
      problems.push(
        `${file}: lines ${mine.join(", ")} are not formatted (bunx biome format --write ${file})`,
      );
  }
  return {
    name: "format and lint",
    ok: problems.length === 0,
    output: problems.join("\n"),
  };
}

/** A package a type error says is missing, when the change's package lists it but it is not installed here. */
function notInstalled(
  root: string,
  file: string,
  line: string,
): string | undefined {
  const m =
    /error TS(?:2307|2688): Cannot find (?:module|type definition file for) '([^']+)'/.exec(
      line,
    );
  const name = m ? packageName(m[1] as string) : undefined;
  if (!name) return undefined;
  const pkg = file ? packageOf(root, file) : root;
  const listed = new Set([
    ...declared(manifest(pkg)),
    ...declared(manifest(root)),
  ]);
  const typesName = name.startsWith("@types/") ? name : `@types/${name}`;
  if (!listed.has(name) && !listed.has(typesName)) return undefined;
  const installed = [pkg, root].some(
    (dir) =>
      existsSync(join(dir, "node_modules", name)) ||
      existsSync(join(dir, "node_modules", typesName)),
  );
  return installed
    ? undefined
    : `${name} (bun install${pkg === root ? "" : ` in ${relative(root, pkg)}`})`;
}

/** The nearest folder at or above a file, inside root, with a tsconfig.json; root if none. */
function projectOf(root: string, file: string): string {
  let at = dirname(join(root, file));
  while (
    at.startsWith(root) &&
    at !== root &&
    !existsSync(join(at, "tsconfig.json"))
  )
    at = dirname(at);
  return at.startsWith(root) ? at : root;
}

/**
 * Types of the changed TypeScript, each project's files under that project's own tsconfig.json
 * (a config of its own beside it, holding only those files, so the check stays in memory), or under
 * strict defaults where no project holds them. An error fails it only on a line the change wrote,
 * so a file's older debt does not block a change to it; an error with no file (a broken config, a
 * missing type package) always fails: a checker that did not run must not pass.
 */
function types(root: string, changed: ReturnType<typeof changes>): Check {
  const groups = new Map<string, string[]>();
  for (const file of changed.files.filter((f) => TS_FILES.test(f))) {
    const project = projectOf(root, file);
    groups.set(project, [...(groups.get(project) ?? []), file]);
  }
  if (!groups.size)
    return { name: "types", ok: true, output: "no TypeScript changed" };
  const problems: string[] = [];
  const skipped = new Set<string>();
  for (const [project, files] of groups) {
    const own = join(project, "tsconfig.json");
    const config = join(project, TYPE_CONFIG);
    const options = {
      noEmit: true,
      composite: false,
      incremental: false,
      declaration: false,
      skipLibCheck: true,
    };
    const defaults = {
      target: "ESNext",
      module: "Preserve",
      moduleResolution: "bundler",
      strict: true,
      allowImportingTsExtensions: true,
      resolveJsonModule: true,
      esModuleInterop: true,
      lib: ["ESNext", "DOM"],
      ...(existsSync(join(root, "node_modules", "@types", "bun"))
        ? { types: ["bun"] }
        : {}),
    };
    writeFileSync(
      config,
      JSON.stringify({
        ...(existsSync(own) ? { extends: own } : {}),
        compilerOptions: { ...(existsSync(own) ? {} : defaults), ...options },
        files: files.map((f) => join(root, f)),
        include: [],
      }),
    );
    try {
      const run = spawn(
        [join(TOOLS, "tsc"), "--pretty", "false", "-p", config],
        root,
        {
          NODE_OPTIONS: "--max-old-space-size=6144",
        },
      );
      for (const line of run.output.split("\n")) {
        const at = /^(\S[^(]*)\((\d+),\d+\): error TS\d+/.exec(line);
        const file = at ? inRoot(root, at[1] as string) : "";
        if (!at && !/error TS\d+/.test(line)) continue;
        if (at && !changed.lines.get(file)?.has(Number(at[2]))) continue;
        // A package the change's package lists but this machine has not installed is not a defect
        // of the change: say what to install, and do not fail on it.
        const missing = notInstalled(
          root,
          file || relative(root, join(project, "x.ts")),
          line,
        );
        if (missing) skipped.add(missing);
        else problems.push(line);
      }
      if (run.code !== 0 && !/error TS\d+/.test(run.output))
        problems.push(
          `tsc stopped without a diagnostic (${relative(root, project) || "."}):\n${run.output.slice(-2000)}`,
        );
    } finally {
      rmSync(config, { force: true });
    }
  }
  return {
    name: "types",
    ok: problems.length === 0,
    output: problems.join("\n"),
    notes: [...skipped].map((what) => `not checked here: install ${what}`),
  };
}

// --- Each touched package, as its own CI job sees it ------------------------------------------------
//
// A package with a package.json of its own (e2e/, app/, desktop/...) is installed and type-checked by
// itself in CI. Here the root's node_modules sits above it, and answers an import the package never
// declared: #1583 imported @actions/expressions in e2e/, passed every check on this Mac, and turned
// main's `e2e (types and stub)` red (TS2307), since e2e installs alone. So `run` holds every changed
// file's imports to its own package's dependencies, and runs each touched package's own typecheck.

type Manifest = {
  name?: string;
  workspaces?: string[] | { packages?: string[] };
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

const manifest = (dir: string): Manifest =>
  existsSync(join(dir, "package.json"))
    ? (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest)
    : {};

const declared = (m: Manifest) =>
  new Set([
    ...Object.keys(m.dependencies ?? {}),
    ...Object.keys(m.devDependencies ?? {}),
    ...Object.keys(m.peerDependencies ?? {}),
    ...Object.keys(m.optionalDependencies ?? {}),
  ]);

/** The root's workspace folders (globs with `*` segments), as paths relative to the root. */
function workspaces(root: string): string[] {
  const w = manifest(root).workspaces;
  const globs = Array.isArray(w) ? w : (w?.packages ?? []);
  const found: string[] = [];
  for (const glob of globs) {
    let dirs = [""];
    for (const part of glob.split("/")) {
      dirs = dirs.flatMap((dir) =>
        part === "*"
          ? existsSync(join(root, dir))
            ? readdirSync(join(root, dir))
                .filter((name) =>
                  statSync(join(root, dir, name), {
                    throwIfNoEntry: false,
                  })?.isDirectory(),
                )
                .map((name) => join(dir, name))
            : []
          : [join(dir, part)],
      );
    }
    found.push(
      ...dirs.filter((dir) => existsSync(join(root, dir, "package.json"))),
    );
  }
  return found;
}

const BUILTIN = new Set(
  (require("node:module") as { builtinModules: string[] }).builtinModules,
);
// A static import or export starts its line: one written inside a string (a test's fixture source) is
// not this file's.
/**
 * A file's text with every template literal emptied: a test's fixture source written in one, with
 * imports at the start of its lines (app/tests/artifacts-kit.test.ts's pages), is not this file's.
 */
function withoutTemplates(text: string): string {
  return text.replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``");
}

const SPECIFIER =
  /^\s*(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gm;

/** The package a bare specifier names, or undefined for a relative, built-in or aliased one. */
function packageName(spec: string): string | undefined {
  if (/^[./]/.test(spec) || /^(node|bun):/.test(spec) || spec === "bun")
    return undefined;
  if (/^[@~#$]\//.test(spec) || spec.startsWith("#") || spec.startsWith("~"))
    return undefined;
  const name = spec.startsWith("@")
    ? spec.split("/").slice(0, 2).join("/")
    : (spec.split("/")[0] as string);
  return BUILTIN.has(name) ? undefined : name;
}

/** The path aliases (compilerOptions.paths) of the tsconfig nearest a file, and what it extends. */
function aliases(root: string, file: string): string[] {
  const found: string[] = [];
  let config: string | undefined = join(projectOf(root, file), "tsconfig.json");
  for (let depth = 0; config && existsSync(config) && depth < 5; depth++) {
    // JSON with comments and trailing commas, as TypeScript reads it.
    const json = Bun.JSONC.parse(readFileSync(config, "utf8")) as {
      extends?: string;
      compilerOptions?: { paths?: object };
    };
    found.push(
      ...Object.keys(json.compilerOptions?.paths ?? {}).map((key) =>
        key.replace(/\*$/, ""),
      ),
    );
    config =
      typeof json.extends === "string" && json.extends.startsWith(".")
        ? resolve(dirname(config), json.extends)
        : undefined;
  }
  return found;
}

/**
 * Every bare import in a changed file is a dependency of its own package: its package.json, and
 * for the root and the root's workspaces (installed together) the root's and the workspaces' names.
 */
function dependencies(root: string, files: string[]): Check {
  const members = new Set(workspaces(root).map((dir) => join(root, dir)));
  const together = new Set([
    ...declared(manifest(root)),
    ...[...members].map((dir) => manifest(dir).name ?? ""),
  ]);
  const problems: string[] = [];
  for (const file of files.filter((f) =>
    /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(f),
  )) {
    const pkg = packageOf(root, file);
    const own = manifest(pkg);
    const allowed = new Set([...declared(own), own.name ?? ""]);
    if (pkg === root || members.has(pkg))
      for (const n of together) allowed.add(n);
    const alias = aliases(root, file);
    for (const m of withoutTemplates(
      code(readFileSync(join(root, file), "utf8")),
    ).matchAll(SPECIFIER)) {
      const spec = (m[1] ?? m[2] ?? m[3] ?? m[4]) as string;
      const name = packageName(spec);
      if (
        !name ||
        allowed.has(name) ||
        alias.some((a) => a && spec.startsWith(a))
      )
        continue;
      problems.push(
        `${file}: imports ${name}, which ${relative(root, join(pkg, "package.json"))} does not list (the package installs on its own in CI)`,
      );
    }
  }
  return {
    name: "dependencies",
    ok: problems.length === 0,
    output: [...new Set(problems)].join("\n"),
  };
}

/** Each touched package's own `typecheck` script, run in the package, as its CI job runs it. */
function packageTypechecks(root: string, files: string[]): Check[] {
  const packages = new Set(
    files.map((file) => packageOf(root, file)).filter((pkg) => pkg !== root),
  );
  const results: Check[] = [];
  for (const pkg of [...packages].sort()) {
    if (!manifest(pkg).scripts?.typecheck) continue;
    const run = spawn(["bun", "run", "typecheck"], pkg, {
      NODE_OPTIONS: "--max-old-space-size=6144",
    });
    results.push({
      name: `typecheck (${relative(root, pkg)})`,
      ok: run.code === 0,
      output: run.output.slice(-4000),
    });
  }
  return results;
}

/** Format, lint, dependencies and types of what changed against `base`. */
export function checks(given: string, base: string): Check[] {
  // The tools name files by their real path (biome 2.6 absolute, through /var -> /private/var on a
  // Mac), so the root must be the real path too, or no diagnostic matches a changed file.
  const root = realpathSync(given);
  // A checkout with older tools than it pins checks something other than what CI checks.
  const stale = staleTools(join(import.meta.dir, ".."), TOOL_PACKAGES);
  if (stale.length)
    return [
      {
        name: "tools",
        ok: false,
        output: `node_modules holds other versions than package.json pins:\n${stale.join("\n")}`,
      },
    ];
  const changed = changes(root, base);
  return [
    biome(root, changed),
    dependencies(root, changed.files),
    types(root, changed),
    ...packageTypechecks(root, changed.files),
  ];
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const set = runSet(root);
  if (process.argv[2] !== "run") {
    process.stdout.write(`${set.join("\n")}\n`);
  } else {
    const groups = new Map<string, string[]>();
    for (const file of set) {
      const pkg = packageOf(root, file);
      groups.set(pkg, [
        ...(groups.get(pkg) ?? []),
        relative(pkg, join(root, file)),
      ]);
    }
    let failed = false;
    for (const [pkg, files] of groups) {
      process.stderr.write(
        `\n== ${relative(root, pkg) || "."}: ${files.length} file(s)\n`,
      );
      const run = Bun.spawnSync(
        ["bun", "test", ...files.map((f) => `./${f}`)],
        {
          cwd: pkg,
          stdout: "inherit",
          stderr: "inherit",
        },
      );
      if (run.exitCode !== 0) failed = true;
    }
    const base = process.env.CI_OF_CI_BASE || "origin/main";
    const text = pullRequestTextCheck(root, currentPullRequest(root));
    for (const check of [...checks(root, base), ...(text ? [text] : [])]) {
      process.stderr.write(
        `\n== ${check.name} (changed against ${base}): ${check.ok ? "passed" : "FAILED"}\n`,
      );
      if (!check.ok) {
        process.stderr.write(`${check.output}\n`);
        failed = true;
      }
      for (const note of check.notes ?? []) process.stderr.write(`${note}\n`);
    }
    await exitWritten(failed ? 1 : 0);
  }
}
