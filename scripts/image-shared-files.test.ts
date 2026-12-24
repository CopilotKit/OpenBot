import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// It reads every engine's source tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY SHARED FILE AN ENGINE LOADS IS IN ITS IMAGE. An engine's image copies the files it needs
 * from shared/ one by one, so a new import of a shared module works in every test (they run from
 * the repository, where shared/ is whole) and the built image dies on start with "No module named
 * ...". It happened twice in a week: the LangGraph engine's image left out shared/server-tool-pairs.ts,
 * and the ADK and Agno images left out shared/context_room.py, which the model lock's replayed check
 * caught only because the same change touched their Dockerfiles ("the harness never became healthy",
 * on every model).
 *
 * So, for every engine whose Dockerfile copies files from shared/: every shared file its source
 * loads, and every shared file those load in turn (Python imports and the JSON a module reads beside
 * itself; TypeScript imports that are not type-only), is copied into the image.
 */

const ROOT = join(import.meta.dir, "..");
const SHARED = join(ROOT, "shared");

/** The shared/ files a Dockerfile copies (an entry ending in "/" copies the whole folder). */
function copiedShared(dockerfile: string): {
  all: boolean;
  files: Set<string>;
} {
  const files = new Set<string>();
  let all = false;
  const text = readFileSync(dockerfile, "utf8").replace(/\\\n/g, " ");
  for (const line of text.split("\n")) {
    const match = /^\s*COPY\s+(.+)$/i.exec(line);
    if (!match?.[1] || /--from=/.test(match[1])) continue;
    const parts = match[1]
      .split(/\s+/)
      .filter((part) => part && !part.startsWith("--"));
    for (const source of parts.slice(0, -1)) {
      if (source === "shared" || source === "shared/" || source === "shared/.")
        all = true;
      else if (source.startsWith("shared/")) files.add(source);
    }
  }
  return { all, files };
}

function walk(dir: string, keep: (path: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__pycache__") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...walk(path, keep));
    else if (keep(path)) found.push(path);
  }
  return found;
}

/** The shared/ files a Python file loads: modules it imports, and JSON read beside a shared module. */
function pythonLoads(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const loads: string[] = [];
  for (const line of text.split("\n")) {
    const from = /^\s*from\s+([A-Za-z_]\w*)[\w.]*\s+import\b/.exec(line);
    const plain = /^\s*import\s+([A-Za-z_][\w.,\s]*?)\s*(?:#.*)?$/.exec(line);
    const modules = from?.[1]
      ? [from[1]]
      : plain?.[1]
        ? plain[1].split(",").map((part) => part.trim().split(/[\s.]/)[0] ?? "")
        : [];
    for (const module of modules) {
      if (module && existsSync(join(SHARED, `${module}.py`)))
        loads.push(`shared/${module}.py`);
    }
  }
  if (path.startsWith(SHARED)) {
    for (const match of text.matchAll(
      /with_name\(\s*["']([\w.-]+\.json)["']\s*\)/g,
    ))
      loads.push(`shared/${match[1]}`);
  }
  return loads;
}

/** The shared/ files a TypeScript file loads at run time (type-only imports load nothing). */
function typescriptLoads(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const loads: string[] = [];
  const pattern =
    /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(pattern)) {
    if (match[2]) continue;
    const specifier = match[3] ?? match[4];
    if (!specifier?.startsWith(".")) continue;
    const target = resolve(dirname(path), specifier);
    if (!target.startsWith(`${SHARED}/`)) continue;
    const file = [
      target,
      `${target}.ts`,
      `${target}.tsx`,
      `${target}.json`,
      join(target, "index.ts"),
    ].find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    );
    if (file) loads.push(relative(ROOT, file));
  }
  return loads;
}

/** Every shared/ file an engine's source loads, followed through shared/ itself. */
function sharedClosure(engine: string): Set<string> {
  const loadsOf = (path: string) =>
    path.endsWith(".py")
      ? pythonLoads(path)
      : /\.(ts|tsx|mts)$/.test(path)
        ? typescriptLoads(path)
        : [];
  const needed = new Set<string>();
  const queue = walk(
    join(ROOT, engine, "src"),
    (path) =>
      /\.(py|ts|tsx|mts)$/.test(path) && !/\.test\.|\/tests?\//.test(path),
  ).flatMap(loadsOf);
  while (queue.length) {
    const next = queue.pop() as string;
    if (needed.has(next)) continue;
    needed.add(next);
    queue.push(...loadsOf(join(ROOT, next)));
  }
  return needed;
}

const engines = readdirSync(ROOT)
  .filter((name) => name.startsWith("agent-"))
  .filter((name) => {
    const dockerfile = join(ROOT, name, "Dockerfile");
    if (!existsSync(dockerfile)) return false;
    const copied = copiedShared(dockerfile);
    return copied.all || copied.files.size > 0;
  })
  .sort();

test("the check finds the engines whose images copy shared files", () => {
  expect(engines).toContain("agent-adk");
  expect(engines).toContain("agent-agno");
  expect(engines).toContain("agent-langgraph-ts");
});

test.each(engines)(
  "%s's image copies every shared file its source loads",
  (engine) => {
    const copied = copiedShared(join(ROOT, engine, "Dockerfile"));
    const missing = copied.all
      ? []
      : [...sharedClosure(engine)]
          .filter((file) => !copied.files.has(file))
          .sort();
    expect(missing).toEqual([]);
  },
);

test("a shared import the image leaves out is found", () => {
  // The rule on the real ADK engine: its source imports shared/context_room.py, which imports
  // shared/context_window.py and shared/model_call_policy.py, which reads its JSON.
  const closure = sharedClosure("agent-adk");
  expect(closure).toContain("shared/context_room.py");
  expect(closure).toContain("shared/context_window.py");
  expect(closure).toContain("shared/model-call-policy.json");
});
