/**
 * Which test files a change can affect: a pull request's fast path (scripts/ci-changes.ts,
 * narrowPullRequest). Nothing here names this repository's paths: it reads the root package.json's
 * workspaces, each directory's tsconfig.json paths and the pages' module scripts, so any Bun and
 * TypeScript repository can use it as it is.
 *
 * The core is the selection `bun test --changed` makes: every test file's transitive imports, and a
 * changed file selects each test that reaches it. `testsReachingByImports` is that core alone, so
 * the caller can run Bun's own `--changed` for it and name the rest. Bun's graph cannot see what a
 * test reaches any other way, so these are added, each read from the test's own text:
 *
 * - A workspace package (`@openbot/shared/...`), resolved by its package.json's `exports` as it is
 *   once installed. `bun test --changed` marks packages external and never enters them.
 * - A file a test or a module names by a static path: a quoted path (`"x.fixture.tsx"`, which a
 *   browser test bundles with Bun.build), a `join(...)` or `resolve(...)` of string literals
 *   (`join(ROOT, "app", "src", "styles.css")`), or `${import.meta.dir}/...`. Found beside the file,
 *   above it or from the root. A directory named that way (two levels or more) is read whole: any
 *   file under it reaches the test, as a test that reads every workflow or every source file does.
 * - What a test declares it reads, for a path no static reading can tell: a comment line
 *   `// ci-reads: <glob>, <glob>` (globs from the repository root), or `// ci-reads: none` for one
 *   that reads only files it wrote itself. `undeclaredComputedReads` finds the reads that need one,
 *   and scripts/ci-fast-path.test.ts fails on a test that has such a read and no declaration.
 * - A test that lists a folder (`readdirSync`, a glob, `git ls-files`), itself or through a helper it
 *   imports, and declares nothing. Which folder is known only as it runs, so it may read any change:
 *   `folderReaders` names these, and the caller runs them whatever changed. A `ci-reads` line in the
 *   file that does the listing, the test or the helper, narrows it to the changes its globs match.
 *
 * Read from the checkout only: no install, no network. A file that cannot be read or parsed is left
 * out, so the changes that reach only through it select nothing, and the caller then runs every job
 * whole (a change to a module that reaches no test but the app loads is never narrowed).
 */

import { readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/** The extensions a module specifier may leave off, in the order Bun tries them. */
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"];

const MODULE = /\.(?:[cm]?[jt]sx?)$/;

/** A quoted relative path: a file with an extension, or a directory with a slash in it. */
const LITERAL =
  /["'`]((?:\.{1,2}\/)*[\w@-][\w@.-]*(?:\/[\w@.-]+)*(?:\.\w+|\/[\w@-][\w@.-]*))["'`]/g;

/** `join(...)` or `resolve(...)` whose arguments include string literals. */
const JOIN = /(?<![.\w$])(?:join|resolve)\(([^()]*)\)/g;

/** `${import.meta.dir}/rest`, `${import.meta.dirname}/rest` or `${__dirname}/rest`. */
const BESIDE = /`\$\{(?:import\.meta\.dir(?:name)?|__dirname)\}\/([^`$]+)`/g;

/** A listing of a directory: what makes a named directory one the file reads whole. */
// ci-reads: none (this names the listings it looks for, and makes none)
const LISTS =
  /\b(?:readdirSync|readdir|opendirSync|opendir|globSync|Glob)\s*\(|\bls-files\b|\bls-tree\b/;

/** Code under test, whose own listings are not a test's: a module under a `src/` folder. */
const PRODUCT = /(?:^|\/)src\//;

/** The declaration of what a test reads that no static reading can tell, in either comment style. */
const DECLARED = /^\s*(?:\/\/|\*)\s*ci-reads:\s*(.+)$/gm;

/** A read, a listing or a spawn given a path built at run time from something other than its dir. */
const COMPUTED_READ =
  /\b(?:readFileSync|readFile|Bun\.file|readdirSync|readdir|existsSync|statSync|Bun\.spawn|Bun\.spawnSync|spawnSync|execSync)\s*\(\s*(?:`(?!\$\{(?:import\.meta\.dir(?:name)?|__dirname)\}\/[^`$]*`)[^`]*\$\{[^`]*`|[A-Za-z_$][\w$.]*\s*\+\s*["'`])/g;

type Workspace = { name: string; dir: string; exports?: unknown };

/** The module graph of every test file, read from `root`. Paths are repository-relative. */
export type TestGraph = {
  /** The test files that reach `path` by an import or any of the additions above. */
  testsReaching: (path: string) => string[];
  /** The test files that reach `path` by imports alone, as `bun test --changed` selects them. */
  testsReachingByImports: (path: string) => string[];
  /** Whether an app's own entry (a page's module script) imports `path`, directly or not. */
  reachesEntry: (path: string) => boolean;
  /**
   * The test files that list a folder, themselves or through a helper they import, where the file
   * that lists declares nothing (`ci-reads`): any change may be one they read.
   */
  folderReaders: string[];
};

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The module scripts the pages load (`<script type="module" src>`), where their builds start. A path
 * beginning with `/` is from the page's Vite root: the page's own directory or the nearest one above
 * it that has the file.
 */
export function entryModules(
  root: string,
  pages: string[],
  read: (path: string) => string | undefined,
): string[] {
  const entries: string[] = [];
  for (const page of pages) {
    const html = read(page);
    if (!html) continue;
    for (const [, src] of html.matchAll(
      /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/g,
    )) {
      if (!src || /^[a-z]+:/i.test(src)) continue;
      let dir = dirname(page);
      for (;;) {
        const candidate = normalize(
          src.startsWith("/")
            ? join(dir, src.slice(1))
            : join(dirname(page), src),
        );
        if (isFile(join(root, candidate))) {
          entries.push(candidate);
          break;
        }
        if (!src.startsWith("/") || dir === "." || dir === "") break;
        dir = dirname(dir);
      }
    }
  }
  return entries;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * A tsconfig.json, read as TypeScript reads it: JSON with comments and trailing commas. Read as
 * plain JSON, a comment in one made it unreadable, its `@/*` alias resolved nothing, and a change
 * to the app narrowed to a fraction of the tests it reaches.
 */
export function readTsconfig(
  path: string,
): Record<string, unknown> | undefined {
  try {
    return Bun.JSONC.parse(readFileSync(path, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
}

/** The workspaces the root package.json declares, by package name. */
function workspaces(root: string): Workspace[] {
  const pkg = readJson(join(root, "package.json"));
  const dirs = Array.isArray(pkg?.workspaces)
    ? (pkg.workspaces as string[])
    : [];
  return dirs.flatMap((dir) => {
    const manifest = readJson(join(root, dir, "package.json"));
    return typeof manifest?.name === "string"
      ? [{ name: manifest.name, dir, exports: manifest.exports }]
      : [];
  });
}

/** `@/*`-style aliases from the nearest tsconfig.json that declares paths, by directory. */
function aliasesFor(root: string) {
  const cache = new Map<string, [string, string][]>();
  const find = (dir: string): [string, string][] => {
    const hit = cache.get(dir);
    if (hit) return hit;
    let found: [string, string][] = [];
    const config = readTsconfig(join(root, dir, "tsconfig.json"));
    const options = config?.compilerOptions as
      | { paths?: Record<string, string[]>; baseUrl?: string }
      | undefined;
    if (options?.paths) {
      const base = join(dir, options.baseUrl ?? ".");
      found = Object.entries(options.paths).flatMap(([key, targets]) =>
        targets[0] ? [[key, join(base, targets[0])] as [string, string]] : [],
      );
    } else if (dir !== "." && dir !== "") {
      found = find(dirname(dir) === dir ? "." : dirname(dir));
    }
    cache.set(dir, found);
    return found;
  };
  return find;
}

/** Where an import resolves, and whether only a workspace package's resolution found it. */
export type Resolved = { path: string; workspace: boolean };

/** The repository file a specifier written in `from` names, or undefined (a package, or missing). */
export function resolver(root: string) {
  const packages = workspaces(root);
  const aliases = aliasesFor(root);
  const candidates = (path: string) => [
    path,
    ...EXTENSIONS.map((extension) => `${path}${extension}`),
    // TypeScript's ESM style: `./x.js` naming x.ts.
    ...(path.endsWith(".js")
      ? [path.replace(/\.js$/, ".ts"), path.replace(/\.js$/, ".tsx")]
      : []),
    ...EXTENSIONS.map((extension) => join(path, `index${extension}`)),
  ];
  const first = (path: string) =>
    candidates(normalize(path)).find(
      (candidate) =>
        !candidate.startsWith("..") && isFile(join(root, candidate)),
    );
  const found = (path: string | undefined, workspace = false) =>
    path ? { path, workspace } : undefined;
  return (specifier: string, from: string): Resolved | undefined => {
    const dir = dirname(from);
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      return found(first(join(dir, specifier)));
    }
    for (const [key, target] of aliases(dir)) {
      if (key.endsWith("*") && specifier.startsWith(key.slice(0, -1))) {
        return found(
          first(target.replace("*", specifier.slice(key.length - 1))),
        );
      }
      if (key === specifier) return found(first(target));
    }
    const workspace = packages.find(
      (pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`),
    );
    if (!workspace) return undefined;
    const sub = `.${specifier.slice(workspace.name.length)}`;
    const exports =
      workspace.exports && typeof workspace.exports === "object"
        ? (workspace.exports as Record<string, unknown>)
        : undefined;
    if (exports) {
      for (const [key, value] of Object.entries(exports)) {
        if (typeof value !== "string") continue;
        if (key === sub) return found(first(join(workspace.dir, value)), true);
        if (key.endsWith("*") && sub.startsWith(key.slice(0, -1))) {
          return found(
            first(
              join(
                workspace.dir,
                value.replace("*", sub.slice(key.length - 1)),
              ),
            ),
            true,
          );
        }
      }
    }
    return found(first(join(workspace.dir, sub === "." ? "index" : sub)), true);
  };
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
  js: new Bun.Transpiler({ loader: "js" }),
  jsx: new Bun.Transpiler({ loader: "jsx" }),
};

/** The transpiler a module is read with, by its extension. */
const loaderOf = (path: string): keyof typeof transpilers =>
  path.endsWith(".tsx")
    ? "tsx"
    : path.endsWith(".jsx")
      ? "jsx"
      : /\.[cm]?js$/.test(path)
        ? "js"
        : "ts";

/**
 * A module's code without its comments, as the transpiler emits it (strings, template literals and
 * calls kept; types and comments gone). A file that does not parse as its kind is read as written.
 */
export function codeOf(text: string, loader: keyof typeof transpilers): string {
  try {
    return transpilers[loader].transformSync(text);
  } catch {
    return text;
  }
}

/** What one file reaches: the modules it imports, and what it names, reads or declares. */
export type Dependencies = {
  /** Modules imported as `bun test --changed` resolves them (relative, tsconfig paths). */
  imports: string[];
  /** Files reached any other way: workspace packages, static paths, declared files. */
  added: string[];
  /** Directories read whole. */
  directories: string[];
  /** Declared globs, from the repository root. */
  globs: string[];
  /** Whether it lists a folder and declares nothing of what it reads. */
  listsUndeclared: boolean;
};

/** The file or directory a static path written in `from` names, beside it, above it or from root. */
function locate(
  root: string,
  from: string,
  path: string,
  besideOnly = false,
): { path: string; directory: boolean } | undefined {
  const dirs: string[] = [];
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    dirs.push(dir);
    if (besideOnly || dir === "." || dir === "" || dir === "/") break;
  }
  if (!besideOnly) dirs.push(".");
  for (const dir of dirs) {
    const candidate = normalize(join(dir, path));
    if (candidate.startsWith("..") || candidate === ".") continue;
    if (isFile(join(root, candidate)))
      return { path: candidate, directory: false };
    if (candidate.includes("/") && isDirectory(join(root, candidate))) {
      return { path: candidate.replace(/\/$/, ""), directory: true };
    }
  }
  return undefined;
}

/** What a file imports, names, reads or declares, as repository paths. */
export function dependenciesOf(
  path: string,
  text: string,
  resolve: (specifier: string, from: string) => Resolved | undefined,
  root: string,
): Dependencies {
  const loader = loaderOf(path);
  const imports = new Set<string>();
  const added = new Set<string>();
  const directories = new Set<string>();
  const globs: string[] = [];
  try {
    for (const { path: specifier } of transpilers[loader].scanImports(text)) {
      const resolved = resolve(specifier, path);
      if (resolved) (resolved.workspace ? added : imports).add(resolved.path);
    }
  } catch {
    // Not parseable as its kind: its static paths below still count.
  }
  // The static paths are read from the code alone, as the transpiler emits it: a comment that names
  // a file (`main.tsx` imports this first; see app/tests/x.test.ts) reads nothing. Read from the
  // raw text, one doc comment in app/src/lib/trusted-types.ts that names main.tsx made every module
  // the app loads reach 940 of the suite's 1,685 files, and every app change ran the whole suite.
  const code = codeOf(text, loader);
  const name = (literal: string, besideOnly = false) => {
    const found = locate(root, path, literal, besideOnly);
    if (!found) return;
    if (found.directory) directories.add(found.path);
    else added.add(found.path);
  };
  for (const [, literal] of code.matchAll(LITERAL)) {
    if (literal) name(literal);
  }
  for (const [, args] of code.matchAll(JOIN)) {
    const parts = [...(args ?? "").matchAll(/["'`]([^"'`$]*)["'`]/g)].map(
      (match) => match[1] ?? "",
    );
    if (
      parts.length === 0 ||
      parts.some((part) => part === "" || part === "/") ||
      !parts.some((part) => /\w/.test(part))
    )
      continue;
    name(
      parts.join("/"),
      /^\s*(?:import\.meta\.dir(?:name)?|__dirname)\s*,/.test(args ?? ""),
    );
  }
  for (const [, rest] of code.matchAll(BESIDE)) {
    if (rest) name(rest, true);
  }
  let declared = false;
  for (const [, list] of text.matchAll(DECLARED)) {
    declared = true;
    // `none`, with any reason after it: only files the test writes itself.
    if (!list || /^none\b/.test(list.trim())) continue;
    // Globs apart by commas or spaces, then why in parentheses.
    for (const glob of list.replace(/\(.*$/, "").split(/[\s,]+/)) {
      if (glob) globs.push(glob);
    }
  }
  imports.delete(path);
  added.delete(path);
  for (const file of imports) added.delete(file);
  // A directory is read whole only by a file that lists one; any other names it to build a path.
  const lists = LISTS.test(code);
  return {
    imports: [...imports],
    added: [...added],
    directories: lists
      ? [...directories].filter(
          (dir) =>
            dir.includes("/") && !dir.split("/").includes("node_modules"),
        )
      : [],
    globs,
    listsUndeclared: lists && !declared,
  };
}

/**
 * The reads, listings and spawns in a test's text that are given a path built at run time from
 * something other than its own directory, when the test declares nothing (`// ci-reads:`). Static
 * reading cannot tell what such a read reaches, so a test with one has to say.
 */
export function undeclaredComputedReads(text: string): string[] {
  if (text.search(DECLARED) >= 0) return [];
  return [...text.matchAll(COMPUTED_READ)].map((match) =>
    match[0].replace(/\s+/g, " "),
  );
}

/**
 * The test harness: what the runner loads before any test file and what runs the tests, with every
 * repository module each of them imports. A change to one reaches every test, however the test is
 * imported, which neither this graph nor `bun test --changed` sees (Bun's graph starts at the test
 * files, never at a preload). The entries are every preload a `bunfig.toml` in `bunfigs` names, the
 * scripts the root package.json's test scripts run (`test`, `pretest`, `test:ci`, and the scripts
 * they `bun run`), and `entries`, the scripts that select and run the tests in CI.
 */
export function testHarness(
  root: string,
  bunfigs: string[],
  entries: string[] = [],
  read: (path: string) => string | undefined = (path) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      return undefined;
    }
  },
): Set<string> {
  const start = new Set(entries);
  for (const bunfig of bunfigs) {
    const text = read(bunfig);
    if (!text) continue;
    let preload: unknown;
    try {
      preload = (Bun.TOML.parse(text) as { test?: { preload?: unknown } }).test
        ?.preload;
    } catch {
      continue;
    }
    for (const path of Array.isArray(preload) ? preload : [preload]) {
      if (typeof path === "string")
        start.add(normalize(join(dirname(bunfig), path)));
    }
  }
  const scripts = (readJson(join(root, "package.json"))?.scripts ??
    {}) as Record<string, string>;
  const fromCommand = (command: string, seen: Set<string>) => {
    for (const [, path] of command.matchAll(
      /(?:^|\s)((?:\.\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[cm]?[jt]sx?)(?=\s|$)/g,
    )) {
      if (path && isFile(join(root, path))) start.add(normalize(path));
    }
    for (const [, name] of command.matchAll(/\bbun run ([\w:.-]+)/g)) {
      const next = name ? scripts[name] : undefined;
      if (name && next && !seen.has(name)) {
        seen.add(name);
        fromCommand(next, seen);
      }
    }
  };
  for (const [name, command] of Object.entries(scripts)) {
    if (/^(?:pre|post)?test(?::|$)/.test(name))
      fromCommand(command, new Set([name]));
  }
  const resolve = resolver(root);
  const harness = new Set<string>();
  const queue = [...start];
  while (queue.length > 0) {
    const path = queue.pop() as string;
    if (harness.has(path)) continue;
    harness.add(path);
    if (!MODULE.test(path) || path.split("/").includes("node_modules"))
      continue;
    const text = read(path);
    if (text === undefined) continue;
    // What it imports, a workspace package's modules included, runs before or around every test;
    // what it only names (a path in a string) is no module it loads.
    try {
      for (const { path: specifier } of transpilers[loaderOf(path)].scanImports(
        text,
      )) {
        const resolved = resolve(specifier, path);
        if (resolved) queue.push(resolved.path);
      }
    } catch {
      // Not parseable as its kind: it imports nothing this can tell.
    }
  }
  return harness;
}

/**
 * The graph of every test in `tests` (and every page entry in `entries`), walking each one's
 * imports and what it names through the repository. `read` is a file's text, or undefined.
 */
export function buildTestGraph(
  root: string,
  tests: string[],
  read: (path: string) => string | undefined = (path) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      return undefined;
    }
  },
  entries: string[] = [],
): TestGraph {
  const resolve = resolver(root);
  const testSet = new Set(tests);
  /** Every edge, and the import edges alone, from a file to the files that reach it. */
  const reachedBy = new Map<string, Set<string>>();
  const importedBy = new Map<string, Set<string>>();
  const directoryReaders = new Map<string, Set<string>>();
  const globReaders: [Bun.Glob, string][] = [];
  const listers: string[] = [];
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(value);
  };
  const visited = new Set<string>();
  const queue = [...tests, ...entries];
  while (queue.length > 0) {
    const path = queue.pop() as string;
    if (visited.has(path)) continue;
    visited.add(path);
    if (!MODULE.test(path) || path.split("/").includes("node_modules"))
      continue;
    const text = read(path);
    if (text === undefined) continue;
    const found = dependenciesOf(path, text, resolve, root);
    for (const dependency of found.imports) {
      add(reachedBy, dependency, path);
      add(importedBy, dependency, path);
      queue.push(dependency);
    }
    for (const dependency of found.added) {
      add(reachedBy, dependency, path);
      queue.push(dependency);
    }
    // A directory only a test reads itself: a helper that lists one does so for some callers, and
    // taking its every importer for a reader would select most of the suite.
    if (testSet.has(path)) {
      for (const directory of found.directories) {
        add(directoryReaders, directory, path);
      }
    }
    for (const glob of found.globs)
      globReaders.push([new Bun.Glob(glob), path]);
    if (found.listsUndeclared && (testSet.has(path) || !PRODUCT.test(path)))
      listers.push(path);
  }
  const entrySet = new Set(entries);
  /** `path`, and every file that reaches it, directly or not, by these edges. */
  const upstream = (path: string, importsOnly: boolean) => {
    const seen = new Set<string>([path]);
    if (!importsOnly) {
      for (
        let dir = dirname(path);
        dir !== "." && dir !== "";
        dir = dirname(dir)
      ) {
        for (const reader of directoryReaders.get(dir) ?? []) seen.add(reader);
      }
      for (const [glob, reader] of globReaders) {
        if (glob.match(path)) seen.add(reader);
      }
    }
    const stack = [...seen];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      // A test is where a selection ends. A file that names a test's path reads that test's text
      // (a guard over the tests, a script that runs one), so it is reached when the test itself
      // changes, never because something the test reads did: before, a guard naming a test that
      // reads app/src whole was selected by every change under app/src, and so was everything
      // importing that guard. A test another file imports is still followed through the import.
      const edges =
        importsOnly || (current !== path && testSet.has(current))
          ? importedBy
          : reachedBy;
      for (const importer of edges.get(current) ?? []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        stack.push(importer);
      }
    }
    return seen;
  };
  const testsOf = (files: Set<string>) =>
    [...files].filter((file) => testSet.has(file)).sort();
  /** The listers, and what imports one: through helpers, never through the code under test. */
  const reading = new Set(listers);
  for (const path of reading) {
    for (const importer of importedBy.get(path) ?? []) {
      if (testSet.has(importer) || !PRODUCT.test(importer))
        reading.add(importer);
    }
  }
  return {
    folderReaders: testsOf(reading),
    testsReaching: (path) => testsOf(upstream(path, false)),
    testsReachingByImports: (path) => testsOf(upstream(path, true)),
    reachesEntry: (path) =>
      [...upstream(path, false)].some((file) => entrySet.has(file)),
  };
}
