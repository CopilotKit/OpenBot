/**
 * The two lanes a shard of the suite runs in, side by side (scripts/test-ci.ts).
 *
 * The parallel lane runs a shard's files a worker per core. The serial lane runs, one after another
 * in a plain `bun test`, the files that start a child process (a browser, a server, an app) that more
 * than one of their tests use. sharedChildren() below finds them from each file's own code, not from
 * a list: what it starts while it loads (at its top level or in a describe block), and what a hook or
 * a helper starts and keeps for later tests.
 *
 * Why: when a test times out, Bun kills the child processes the file started ("killed 1 dangling
 * process"; bun.com/docs/test/writing-tests). Bun 1.4.3 kills every one started from a test or a
 * hook, beforeAll's included, and under `--parallel` (which implies `--isolate`) the ones started at
 * the file's top level too (oven-sh/bun#46373). One slow test then takes the browser or the server
 * every later test of the file needs, and they fail with "Target page, context or browser has been
 * closed" or a refused connection. A plain `bun test` spares a top-level child, so the serial lane
 * keeps a child the file starts while it loads; one a hook starts, Bun 1.4.3 kills on a timeout in
 * either lane. tests/test-ci-lanes.test.ts fails if such a file would run in the parallel lane.
 *
 * DROP THE SERIAL LANE when Bun's fix, oven-sh/bun#49569, ships in a stable release and CI's Bun is
 * on it: every file can then run in the parallel lane.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { processesAtOnce } from "./processes-at-once";

export type Finding = { file: string; line: number; problem: string };

/** Playwright's launches: each starts a browser process. */
const BROWSER_LAUNCH = new Set([
  "launch",
  "launchPersistentContext",
  "launchServer",
]);
const BROWSER_TYPE = /(^|\.)(chromium|firefox|webkit)$/;

/**
 * Test helpers that start long-lived child processes and leave them for the caller to stop
 * (app/tests/browser-engines.ts launches each selected browser into the caller's list). Called
 * anywhere but inside one test, what they start is shared. A new one belongs here;
 * tests/test-ci-lanes.test.ts fails while a test helper that launches a browser exports none.
 */
export const SHARED_STARTERS = new Set<string>(["launchBrowserEngines"]);

type Started = { what: string };

/** What a call starts, if it starts a child process. */
function starts(
  call: ts.CallExpression,
  source: ts.SourceFile,
): Started | undefined {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    const owner = callee.expression.getText(source);
    const method = callee.name.text;
    if (BROWSER_LAUNCH.has(method) && BROWSER_TYPE.test(owner))
      return { what: `${owner}.${method}` };
    if (owner === "Bun" && method === "spawn") return { what: "Bun.spawn" };
    if (
      (method === "spawn" || method === "fork") &&
      /(^|\.)child_process$|^childProcess$|^cp$/.test(owner)
    )
      return { what: `${owner}.${method}` };
    if (SHARED_STARTERS.has(method)) return { what: method };
  }
  if (ts.isIdentifier(callee)) {
    if (callee.text === "spawn" || callee.text === "fork")
      return { what: callee.text };
    if (SHARED_STARTERS.has(callee.text)) return { what: callee.text };
  }
  return undefined;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function nearestFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionLike(at)) return at;
  }
  return undefined;
}

/** Whether `name` is declared inside `fn` (a local, not a binding later tests read). */
function declaredIn(fn: ts.Node, name: string): boolean {
  let found = false;
  const look = (node: ts.Node): void => {
    if (found) return;
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      found = true;
      return;
    }
    node.forEachChild(look);
  };
  fn.forEachChild(look);
  return found;
}

/** The call whose callback `fn` is (`test(name, fn)`, `beforeAll(fn)`), if it is one. */
function callbackOf(fn: ts.Node): ts.CallExpression | undefined {
  let at: ts.Node = fn;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const call = at.parent;
  return call &&
    ts.isCallExpression(call) &&
    call.arguments.includes(at as ts.Expression)
    ? call
    : undefined;
}

/** `test` / `it` / `beforeEach` …, through any modifier chain: `test.skipIf(x)(...)`. */
function runnerName(call: ts.CallExpression, source: ts.SourceFile): string {
  return /^(\w+)/.exec(call.expression.getText(source))?.[1] ?? "";
}

/** Names a file gives the runner's own: `const live = test.skipIf(!KEYS)` makes `live` a test. */
function runnerAliases(source: ts.SourceFile): Map<string, string> {
  const aliases = new Map<string, string>();
  const look = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const root = /^(test|it|describe)\b/.exec(
        unwrap(node.initializer).getText(source),
      )?.[1];
      if (root) aliases.set(node.name.text, root);
    }
    node.forEachChild(look);
  };
  look(source);
  return aliases;
}

/** A promise's own methods: what they settle to is still the child they were called on. */
const PROMISE_CHAIN = new Set(["catch", "then", "finally"]);

/**
 * The expression a started child is carried in: through `await`, parentheses and casts, a branch of
 * a ternary, an object or array it is a member of, and a promise chain on it
 * (`chromium.launch({ channel: "chrome" }).catch(() => chromium.launch())`).
 */
function carrier(node: ts.Expression): ts.Expression {
  let at: ts.Node = node;
  for (;;) {
    const up = at.parent;
    if (
      ts.isPropertyAccessExpression(up) &&
      up.expression === at &&
      PROMISE_CHAIN.has(up.name.text) &&
      ts.isCallExpression(up.parent) &&
      up.parent.expression === up
    ) {
      at = up.parent;
      continue;
    }
    if (
      ts.isAwaitExpression(up) ||
      ts.isParenthesizedExpression(up) ||
      ts.isAsExpression(up) ||
      ts.isSatisfiesExpression(up) ||
      ts.isNonNullExpression(up) ||
      (ts.isConditionalExpression(up) && up.condition !== at) ||
      (ts.isPropertyAssignment(up) && up.initializer === at) ||
      ts.isObjectLiteralExpression(up) ||
      ts.isArrayLiteralExpression(up)
    ) {
      at = up;
      continue;
    }
    return at as ts.Expression;
  }
}

/**
 * Whether `expression` hands on the local `name` itself (`{ child }`, `[child]`), not something read
 * from it (`child.pid`, `await child.exited`).
 */
function mentions(expression: ts.Node, name: string): boolean {
  let found = false;
  const look = (node: ts.Node): void => {
    if (found) return;
    if (
      (ts.isIdentifier(node) &&
        node.text === name &&
        !(
          (ts.isPropertyAccessExpression(node.parent) ||
            ts.isElementAccessExpression(node.parent)) &&
          node.parent.expression === node
        ) &&
        !(
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.name === node
        ) &&
        !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) ||
      (ts.isShorthandPropertyAssignment(node) && node.name.text === name)
    ) {
      found = true;
      return;
    }
    node.forEachChild(look);
  };
  look(expression);
  return found;
}

/**
 * A child stored from inside a test or a per-test hook is that test's own: a timeout kills it with
 * the test, as Bun means it to. From beforeAll, or a helper anything may call, it outlives the test.
 */
const PER_TEST = new Set(["test", "it", "beforeEach", "afterEach"]);

const ASSIGNING = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
]);

/**
 * What a test file starts that more than one of its tests use, each with where: a child started at
 * the file's top level or in a describe block (both run while the file loads), and one a hook or a
 * helper stores for later tests. Empty for a file whose children are each one test's own.
 */
export function sharedChildren(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const findings: Finding[] = [];
  const found = (node: ts.Node, problem: string) => {
    const { line } = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    );
    findings.push({ file, line: line + 1, problem });
  };
  const aliases = runnerAliases(source);
  const nameOf = (call: ts.CallExpression) => {
    const name = runnerName(call, source);
    return aliases.get(name) ?? name;
  };
  /** Assigned to a binding from outside `fn`: shared with whatever runs after `fn` returns. */
  const outer = (fn: ts.Node, target: ts.Expression) =>
    !(ts.isIdentifier(target) && declaredIn(fn, target.text));
  /** Each assignment in `fn` to an outer binding whose value reads the local `name`. */
  const storedThrough = (fn: ts.Node, name: string): ts.Expression[] => {
    const targets: ts.Expression[] = [];
    const look = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        ASSIGNING.has(node.operatorToken.kind) &&
        outer(fn, node.left) &&
        mentions(node.right, name)
      )
        targets.push(node.left);
      node.forEachChild(look);
    };
    fn.forEachChild(look);
    return targets;
  };
  /** Run while the file loads: at its top level, or inside describe blocks only. */
  const atLoad = (node: ts.Node) => {
    for (let fn = nearestFunction(node); fn; fn = nearestFunction(fn)) {
      const owner = callbackOf(fn);
      if (!owner || nameOf(owner) !== "describe") return false;
    }
    return true;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const started = starts(node, source);
      const fn = nearestFunction(node);
      const owner = fn ? callbackOf(fn) : undefined;
      const perTest = owner !== undefined && PER_TEST.has(nameOf(owner));
      if (started && atLoad(node)) {
        found(
          node,
          `${started.what} while the file loads: a child the file's tests share`,
        );
      } else if (started && !perTest && SHARED_STARTERS.has(started.what)) {
        found(node, `${started.what}: children the file's tests share`);
      } else if (started && fn && !perTest) {
        // What the started child is stored in: an assignment to a name from outside the function
        // is shared with later tests; so is a local the function then stores in one.
        const held = carrier(node);
        const parent = held.parent;
        const stored: ts.Expression[] = [];
        if (
          ts.isBinaryExpression(parent) &&
          ASSIGNING.has(parent.operatorToken.kind) &&
          parent.right === held &&
          outer(fn, parent.left)
        )
          stored.push(parent.left);
        if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
          stored.push(...storedThrough(fn, parent.name.text));
        if (stored[0])
          found(
            node,
            `${started.what} stored in ${stored[0].getText(source)} for later tests`,
          );
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return findings;
}

/** The names `bun test` takes for a test file (bun.com/docs/test/discovery). */
const TEST_FILE = /(\.|_)(test|spec)\.[cm]?[jt]sx?$/;

/** What the text of a file that starts a shared child always holds: cheaper than parsing every file. */
const MAY_START = /spawn|fork|launch/;

/** Whether the file's own code shares a child process across its tests (see above). */
export function runsSerially(file: string, text: string): boolean {
  return MAY_START.test(text) && sharedChildren(file, text).length > 0;
}

/** The `pathIgnorePatterns` of the bunfig.toml in `root`. */
export function bunfigIgnores(root: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(root, "bunfig.toml"), "utf8");
  } catch {
    return [];
  }
  const config = Bun.TOML.parse(text) as {
    test?: { pathIgnorePatterns?: string | string[] };
  };
  const patterns = config.test?.pathIgnorePatterns ?? [];
  return Array.isArray(patterns) ? patterns : [patterns];
}

/**
 * What the suite's run leaves out: the separate Node LangGraph engine (bunfig's own pattern, which a
 * pattern on the command line replaces), Workbench, a manual dev tool, and the fake native modules.
 */
/**
 * How the two lanes run. Side by side, the parallel lane one worker per core; but in a Date bomb
 * time-of-day leg (DATE_BOMB_AT, scripts/date-bomb-time-of-day.ts) each test file moves the leg's one
 * clock on to its next moment, so two test processes at once move it under each other's running
 * tests (a one-second wait measured as a few milliseconds, run 48934694308). There, one test process
 * at a time: the lanes one after the other, the parallel lane in a single worker, where each file
 * loads in a fresh global and so starts at the leg's moment, a day after the file before. The serial
 * lane stays one plain `bun test` (--isolate would kill a file's shared child at a test's timeout, as
 * --parallel does): it starts at the moment once, and its clock runs forward through its files.
 *
 * The parallel lane's workers, outside such a leg, are scripts/processes-at-once.ts's: TEST_WORKERS
 * when given, a worker per core in CI (Bun's own count), and one on a machine a run shares. One
 * worker still runs each file in a fresh global, as CI's lane does.
 */
export function laneSchedule(env: Record<string, string | undefined>): {
  together: boolean;
  parallel: string;
} {
  if (env.DATE_BOMB_AT) return { together: false, parallel: "--parallel=1" };
  const workers = processesAtOnce(env, ["TEST_WORKERS"], "per core");
  return {
    together: true,
    parallel: workers === "per core" ? "--parallel" : `--parallel=${workers}`,
  };
}

export function suiteIgnores(root: string): string[] {
  return [
    ...new Set([
      ...bunfigIgnores(root),
      "agent-langgraph-ts/**",
      "**/workbench/**",
      "**/fakeNative/**",
    ]),
  ];
}

/**
 * Every file under `root`: from git (tracked or new, not ignored by it) in a checkout, which skips
 * node_modules without walking it; by walking the folder in one that is not (a test's scratch project).
 */
function filesUnder(root: string): string[] {
  const inside = Bun.spawnSync(["git", "rev-parse", "--show-prefix"], {
    cwd: root,
  });
  if (inside.exitCode !== 0 || inside.stdout.toString().trim() !== "")
    return [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: false })];
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root },
  );
  if (listed.exitCode !== 0)
    throw new Error(
      `git ls-files failed, so the serial lane's files cannot be found: ${listed.stderr.toString()}`,
    );
  return listed.stdout.toString().split("\0").filter(Boolean);
}

/** The test files `bun test` finds in `root` with `ignores`. */
export function discoverTestFiles(root: string, ignores: string[]): string[] {
  const ignored = ignores.map((pattern) => new Bun.Glob(pattern));
  return filesUnder(root).filter(
    (file) =>
      TEST_FILE.test(file) &&
      !/(^|\/)node_modules\//.test(file) &&
      !ignored.some((glob) => glob.match(file)),
  );
}

const GLOB_SPECIAL = /[*?[\]{}!\\]/;

export type Lanes = {
  /** The files the serial lane runs, as paths (`./…`). */
  serial: string[];
  /** The parallel lane's ignore patterns: `ignores`, and each of the serial lane's files. */
  parallel: string[];
};

/**
 * Splits the suite into its lanes. `ignores` are the patterns the run leaves out (a pattern on the
 * command line replaces bunfig's, so bunfig's are among them): the parallel lane is Bun's own
 * discovery with the serial lane's files left out too.
 */
export function planLanes(
  root: string,
  ignores: string[],
  read: (file: string) => string = (file) =>
    readFileSync(join(root, file), "utf8"),
): Lanes {
  const serial = discoverTestFiles(root, ignores).filter((file) =>
    runsSerially(file, read(file)),
  );
  for (const file of serial)
    if (GLOB_SPECIAL.test(file))
      throw new Error(
        `${file}: a test file whose path holds a glob character cannot be kept out of the parallel lane by pattern. Rename it.`,
      );
  return {
    serial: serial.map((file) => `./${file}`),
    parallel: [...ignores, ...serial].map(
      (pattern) => `--path-ignore-patterns=${pattern}`,
    ),
  };
}
