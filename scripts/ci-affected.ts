/**
 * Which test files a change can affect, by the module graph: the pull request's fast path in
 * scripts/ci-changes.ts (narrowPullRequest).
 *
 * The same selection `bun test --changed`, Vitest's `--changed` and Playwright's `--only-changed`
 * make: every test file's transitive imports are read, and a changed file selects each test that
 * reaches it. Two things are added for this repository:
 *
 * - A module a file names in a string literal, such as the fixture a browser test bundles with
 *   `Bun.build({ entrypoints: [join(import.meta.dir, "x.fixture.tsx")] })`, is an import of that
 *   file: the real-browser tests reach the app's components that way, not by `import`.
 * - A workspace package (`@openbot/shared/...`) resolves to its directory by its package.json's
 *   `exports`, as it does once installed: `changes` runs before any install, and `bun test
 *   --changed` leaves packages out of its graph altogether.
 *
 * Read from the checkout only: no install, no network. A file that cannot be read or parsed is left
 * out of the graph, so the changes that reach only through it select nothing, and the caller then
 * runs everything (a change that reaches no test is never narrowed).
 */

import { readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/** The extensions a module specifier may leave off, in the order Bun tries them. */
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"];

const MODULE = /\.(?:[cm]?[jt]sx?)$/;

/** A quoted path to a module, as a fixture's name is passed to Bun.build or a harness. */
const LITERAL =
  /["'`]((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:[cm]?[jt]sx?))["'`]/g;

type Workspace = { name: string; dir: string; exports?: unknown };

/** The module graph of every test file, read from `root`. Paths are repository-relative. */
export type TestGraph = {
  /** The test files that import `path`, directly or through other modules, or name it. */
  testsReaching: (path: string) => string[];
  /** Whether an app's own entry (a page's module script) imports `path`, directly or not. */
  reachesEntry: (path: string) => boolean;
};

/**
 * The module scripts the pages load (`<script type="module" src>`): the app's, OpenBot Desktop's
 * window and the Recorder's pages, as their builds start from them. A path beginning with `/` is from
 * the page's Vite root, the page's own directory or the nearest one above it that has the file.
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

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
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
    const config = readJson(join(root, dir, "tsconfig.json"));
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
  return (specifier: string, from: string): string | undefined => {
    const dir = dirname(from);
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      return first(join(dir, specifier));
    }
    for (const [key, target] of aliases(dir)) {
      if (key.endsWith("*") && specifier.startsWith(key.slice(0, -1))) {
        return first(target.replace("*", specifier.slice(key.length - 1)));
      }
      if (key === specifier) return first(target);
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
        if (key === sub) return first(join(workspace.dir, value));
        if (key.endsWith("*") && sub.startsWith(key.slice(0, -1))) {
          return first(
            join(workspace.dir, value.replace("*", sub.slice(key.length - 1))),
          );
        }
      }
    }
    return first(join(workspace.dir, sub === "." ? "index" : sub));
  };
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
  js: new Bun.Transpiler({ loader: "js" }),
  jsx: new Bun.Transpiler({ loader: "jsx" }),
};

/** What a module imports or names, as repository paths. */
export function dependenciesOf(
  path: string,
  text: string,
  resolve: (specifier: string, from: string) => string | undefined,
  root: string,
): string[] {
  const loader = path.endsWith(".tsx")
    ? "tsx"
    : path.endsWith(".jsx")
      ? "jsx"
      : /\.[cm]?js$/.test(path)
        ? "js"
        : "ts";
  const found = new Set<string>();
  try {
    for (const { path: specifier } of transpilers[loader].scanImports(text)) {
      const resolved = resolve(specifier, path);
      if (resolved) found.add(resolved);
    }
  } catch {
    // Not parseable as its kind: its string literals below still count.
  }
  for (const [, literal] of text.matchAll(LITERAL)) {
    if (!literal) continue;
    // Beside the file (a fixture), or from the root (a path a test names in full).
    for (const candidate of [
      join(dirname(path), literal),
      normalize(literal),
    ]) {
      if (!candidate.startsWith("..") && isFile(join(root, candidate))) {
        found.add(candidate);
        break;
      }
    }
  }
  found.delete(path);
  return [...found];
}

/**
 * The graph of every test in `tests`, walking each one's imports and named modules through the
 * repository. `read` is the file's text, or undefined when it cannot be read.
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
  const importers = new Map<string, Set<string>>();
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
    for (const dependency of dependenciesOf(path, text, resolve, root)) {
      let set = importers.get(dependency);
      if (!set) {
        set = new Set();
        importers.set(dependency, set);
      }
      set.add(path);
      if (!visited.has(dependency)) queue.push(dependency);
    }
  }
  const testSet = new Set(tests);
  const entrySet = new Set(entries);
  /** Every module that imports `path`, directly or not, and `path` itself. */
  const upstream = (path: string) => {
    const seen = new Set<string>([path]);
    const stack = [path];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      for (const importer of importers.get(current) ?? []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        stack.push(importer);
      }
    }
    return seen;
  };
  return {
    testsReaching: (path) =>
      [...upstream(path)].filter((file) => testSet.has(file)).sort(),
    reachesEntry: (path) =>
      [...upstream(path)].some((file) => entrySet.has(file)),
  };
}
