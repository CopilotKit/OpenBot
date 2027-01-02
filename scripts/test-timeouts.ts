/**
 * A test file that starts real processes (a CLI, git, docker, a server) or launches a browser says
 * how long its tests may take. bun's default of 5 seconds a test (https://bun.com/docs/test,
 * `--timeout`) is sized for work in one process, and a busy runner tips a test that starts
 * processes over it. Another repository uses this file at its pinned commit of OpenBot (a git
 * submodule), never a copy: it hands `allTimeoutProblems` its own test files by path. So a change
 * here reaches it only when it moves its pin, where its own checks run the new rule on its own tests,
 * and the rule cannot drift between them. A copy kept byte for byte against this repository's main
 * turned that repository's checks red the moment a change here merged (11 December 2026).
 *
 * The rule, after what the test runners themselves ship (read 2026-12-10):
 * - A file that starts a process sets `setDefaultTimeout(<ms>)` at its top level, or gives every
 *   one of its tests a timeout of its own (a number after the test's function, or `{ timeout }`),
 *   as bun's own lint rule asks (https://bun.com/docs/lint/rules/bun-test/require-test-timeout)
 *   and as Jest's `jest.setTimeout` does per file (https://jestjs.io/docs/jest-object).
 * - A file that launches a browser gives its tests at least 30 seconds: Playwright's own test
 *   default (https://playwright.dev/docs/test-timeouts), and Vitest's for hooks in browser mode
 *   (https://vitest.dev/config/hooktimeout). A cold runner starts a browser slowly.
 * - No launch passes a `timeout` below Playwright's own default for a browser to start, 180
 *   seconds (https://playwright.dev/docs/api/class-browsertype).
 * - A file that reads a directory tree (`readdirSync`, `readdir`, `opendir`, `glob` from node:fs,
 *   or `Bun.Glob`) sets its time the same way. A guard that reads every file in the repository
 *   grows with the repository, and work that took one second on the day it was written takes five
 *   a year later. On 11 December 2026 two such guards in another repository, each reading all of
 *   its ~1,850 server test files, went past bun's 5 seconds once its CI ran test files side by
 *   side, and failed every pull request's shard that held them. Only test code counts here: a
 *   module under a `src` folder is the product, and a test that imports product code which lists
 *   a folder at run time is not reading the repository.
 * - A `beforeAll` or `beforeEach` that does a database's heavy work sets its time the same way, or
 *   takes one of its own after its function (`beforeAll(fn, 60_000)`, as
 *   https://bun.com/docs/test/lifecycle gives hooks one). bun times a setup hook as it times a test,
 *   on the same 5 seconds, and `setDefaultTimeout` lifts both (bun 1.4.4, checked by running a
 *   hook that sleeps past it); Jest does the same, and Vitest gives hooks their own 10 seconds
 *   (https://vitest.dev/config/hooktimeout). The heavy work, in the hook or in a function of the
 *   test's own it calls (a shared seed helper; the product's code under `src` is not the setup's):
 *   SQL that makes or drops a whole database; a call that runs migrations (`migrate`,
 *   `migrateDatabase`, `runMigrations`); or rows by the many, one after another: a loop or an async
 *   `.map` that awaits on each of MANY_ROWS or more, or a setup that builds that many
 *   (`Array.from({ length })`) and awaits on each of a list whose count the file doesn't say. One
 *   statement that writes many rows at once is light, and is left alone. A test's seeding of a
 *   whole organization, person by person, went past the 5 seconds on a busy runner, and bun ended
 *   the hook while its writes ran on.
 * - A test file that takes `test` and the hooks from a module of the repository that re-exports
 *   them from `bun:test` (a wrapper, such as one that runs them outside a scope) is bun's too, and
 *   held to all of the above.
 *
 * Where several tests share one browser, server or other process, start it once at the test file's
 * top level and stop it in `afterAll`, not in `beforeAll` (read 2026-12-11). Playwright's
 * worker-scoped `browser` fixture (https://playwright.dev/docs/test-fixtures) and Jest's
 * `globalSetup` (https://jestjs.io/docs/puppeteer) both start a shared browser apart from the
 * tests, so one test's timeout can't take it down. In bun 1.4.3 a timeout kills every process the
 * file's tests and hooks started that is still running, `beforeAll`'s included, not only the
 * timed-out test's own (https://bun.com/docs/test/writing-tests#zombie-process-killer,
 * https://github.com/oven-sh/bun/issues/46373, still open). One slow test then stops the shared
 * browser, and every later test in the file fails on it. A process started at the file's top level
 * is left alone, unless the run uses `--parallel` or `--isolate`.
 *
 * A process or a browser started, or a tree read, in a module of this repository the test imports
 * counts as the test's own. Files are read with TypeScript's parser, so a regular expression's `.exec()` or a
 * `setTimeout(..., 100)` is never mistaken for a process or a timeout. Tests of other runners, and
 * `.skip` and `.todo` tests, are left alone.
 *
 *   bun scripts/test-timeouts.ts   lists what breaks the rule, and fails when anything does
 *
 * ci-reads: ** (every bun test file, and the modules each imports)
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..");
/** The least a test that launches a browser may be given, in ms. */
export const BROWSER_TEST_MS = 30_000;
/** The least a browser launch may be given to start, in ms: Playwright's own default. */
export const BROWSER_LAUNCH_MS = 180_000;

const CHILD_PROCESS = new Set(["child_process", "node:child_process"]);
const STARTS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);
const TEST = /^(test|it)$/;
const BROWSERS = new Set([
  "playwright",
  "playwright-core",
  "@playwright/test",
  "puppeteer",
  "puppeteer-core",
]);
const LAUNCHES = new Set([
  "launch",
  "launchPersistentContext",
  "launchServer",
  "connect",
  "connectOverCDP",
]);
const FS = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises"]);
/** The node:fs calls that list a directory, the first step of reading a tree. */
const LISTS = new Set([
  "readdirSync",
  "readdir",
  "opendirSync",
  "opendir",
  "globSync",
  "glob",
]);

/** The setup hooks bun times as it times a test: on the same 5-second default. */
const HOOK = /^(beforeAll|beforeEach)$/;
/** Rows a setup builds before it counts as seeding at size: a list of them, or a loop over them. */
export const MANY_ROWS = 50;
/** SQL that makes or drops a whole database. */
const WHOLE_DATABASE = /\b(create|drop)\s+database\b/i;
/** A call that runs a schema's migrations: `migrate`, `migrateDatabase`, `runMigrations`, and the like. */
const MIGRATES = /^(migrate\w*|run\w*Migrations?|apply\w*Migrations?)$/;

/** A module of the product, under a `src` folder: what it lists at run time is not a test's read. */
const productSource = (path: string) =>
  relative(ROOT, path).split(/[\\/]/).includes("src");

/** The identifier an expression like `a.b.c` starts from. */
const rootName = (node: ts.Expression): string | undefined =>
  ts.isIdentifier(node)
    ? node.text
    : ts.isPropertyAccessExpression(node)
      ? rootName(node.expression)
      : undefined;

/** `x.chromium`, `chromium`, `engines.webkit`: an expression that names a browser type. */
const namesABrowser = (node: ts.Expression): boolean =>
  ts.isIdentifier(node)
    ? /^(chromium|webkit|firefox|puppeteer)$/.test(node.text)
    : ts.isPropertyAccessExpression(node)
      ? /^(chromium|webkit|firefox)$/.test(node.name.text) ||
        namesABrowser(node.expression)
      : false;

const parsed = new Map<string, ts.SourceFile>();
const parse = (path: string) => {
  let source = parsed.get(path);
  if (!source) {
    source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    parsed.set(path, source);
  }
  return source;
};
const line = (source: ts.SourceFile, node: ts.Node) =>
  source.getLineAndCharacterOfPosition(node.getStart()).line + 1;

/** The module a relative import names, as a file of this repository, if it is one. */
function resolveLocal(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
  ])
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  return undefined;
}

/**
 * A number the file writes down: a literal (`30_000`), arithmetic on literals (`3 * 60_000`), or
 * a `const` of the file's own holding one. Undefined when it can't be read without running it.
 */
function numberOf(
  node: ts.Expression,
  source: ts.SourceFile,
  depth = 0,
): number | undefined {
  if (depth > 8) return undefined;
  if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll("_", ""));
  if (ts.isParenthesizedExpression(node))
    return numberOf(node.expression, source, depth + 1);
  if (ts.isBinaryExpression(node)) {
    const a = numberOf(node.left, source, depth + 1);
    const b = numberOf(node.right, source, depth + 1);
    if (a === undefined || b === undefined) return undefined;
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.AsteriskToken:
        return a * b;
      case ts.SyntaxKind.PlusToken:
        return a + b;
      case ts.SyntaxKind.MinusToken:
        return a - b;
      default:
        return undefined;
    }
  }
  if (ts.isIdentifier(node)) {
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === node.text &&
          declaration.initializer
        )
          return numberOf(declaration.initializer, source, depth + 1);
    }
  }
  return undefined;
}

interface Module {
  /** It starts a process or launches a browser, itself or through a module it imports. */
  process: boolean;
  /** It launches a browser, itself or through a module it imports. */
  browser: boolean;
  /** Launches of its own, or of a module it imports, given less than BROWSER_LAUNCH_MS to start. */
  shortLaunches: string[];
  /** It reads a directory tree, itself or through a module it imports; product code never counts. */
  scans: boolean;
}

const modules = new Map<string, Module>();

/** What a module starts, itself or through the modules of this repository it imports. */
export function startsOf(path: string, seen = new Set<string>()): Module {
  const known = modules.get(path);
  if (known) return known;
  if (seen.has(path))
    return { process: false, browser: false, shortLaunches: [], scans: false };
  seen.add(path);
  const source = parse(path);
  const named = new Set<string>();
  const namespaces = new Set<string>();
  const shells = new Set<string>();
  const launchers = new Set<string>();
  /** node:fs's listing calls imported by name, and the names node:fs itself is imported as. */
  const listers = new Set<string>();
  const fsNames = new Set<string>();
  /** Bun's Glob, imported by name from "bun". */
  const globs = new Set<string>();
  const locals: string[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (CHILD_PROCESS.has(from)) {
      if (clause?.name) namespaces.add(clause.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (STARTS.has((element.propertyName ?? element.name).text))
            named.add(element.name.text);
    } else if (BROWSERS.has(from)) {
      if (clause?.name) launchers.add(clause.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        launchers.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (
            /^(chromium|webkit|firefox)$/.test(
              (element.propertyName ?? element.name).text,
            )
          )
            launchers.add(element.name.text);
    } else if (FS.has(from)) {
      if (clause?.name) fsNames.add(clause.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        fsNames.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (LISTS.has(imported)) listers.add(element.name.text);
          // import { promises } from "node:fs": promises.readdir(...)
          if (imported === "promises") fsNames.add(element.name.text);
        }
    } else if (from === "bun") {
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (imported === "$") shells.add(element.name.text);
          if (imported === "Glob") globs.add(element.name.text);
        }
    } else if (!clause?.isTypeOnly) {
      const local = resolveLocal(path, from);
      if (local) locals.push(local);
    }
  }
  const own: Module = {
    process: false,
    browser: false,
    shortLaunches: [],
    scans: false,
  };
  const isBun = (node: ts.Expression, member: RegExp) =>
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Bun" &&
    member.test(node.name.text);
  const product = productSource(path);
  const visit = (node: ts.Node): void => {
    // new Bun.Glob("**/*.ts"), or new Glob(...) with Glob from "bun".
    if (
      !product &&
      ts.isNewExpression(node) &&
      (isBun(node.expression, /^Glob$/) ||
        (ts.isIdentifier(node.expression) && globs.has(node.expression.text)))
    )
      own.scans = true;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      // readdirSync(dir), fs.readdirSync(dir), fs.promises.readdir(dir), and the like.
      if (
        !product &&
        ((ts.isIdentifier(callee) && listers.has(callee.text)) ||
          (ts.isPropertyAccessExpression(callee) &&
            LISTS.has(callee.name.text) &&
            fsNames.has(rootName(callee.expression) ?? "")))
      )
        own.scans = true;
      if (
        isBun(callee, /^spawn(Sync)?$/) ||
        (ts.isIdentifier(callee) && named.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          namespaces.has(callee.expression.text) &&
          STARTS.has(callee.name.text))
      )
        own.process = true;
      // chromium.launch(), playwright.webkit.launch(), puppeteer.launch(), and a browser handed
      // to a helper: factories.chromium.launch(), engines[name].launch() on a browser type.
      if (
        ts.isPropertyAccessExpression(callee) &&
        LAUNCHES.has(callee.name.text) &&
        (launchers.has(rootName(callee.expression) ?? "") ||
          namesABrowser(callee.expression))
      ) {
        own.process = true;
        own.browser = true;
        for (const arg of node.arguments) {
          if (!ts.isObjectLiteralExpression(arg)) continue;
          for (const property of arg.properties) {
            if (
              !ts.isPropertyAssignment(property) ||
              !ts.isIdentifier(property.name) ||
              property.name.text !== "timeout"
            )
              continue;
            const ms = numberOf(property.initializer, source);
            // 0 is no limit at all.
            if (ms !== undefined && ms !== 0 && ms < BROWSER_LAUNCH_MS)
              own.shortLaunches.push(
                `${relative(ROOT, path)}:${line(source, property)}: a browser launch given ${ms} ms to start, under ${BROWSER_LAUNCH_MS} ms (Playwright's default). Leave the launch's timeout at its default. A browser several tests share is launched once at the file's top level, not in beforeAll, where a bun timeout kills it.`,
              );
          }
        }
      }
    }
    if (ts.isTaggedTemplateExpression(node)) {
      const tag = node.tag;
      if (isBun(tag, /^\$$/) || (ts.isIdentifier(tag) && shells.has(tag.text)))
        own.process = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const local of locals) {
    const imported = startsOf(local, seen);
    own.process ||= imported.process;
    own.browser ||= imported.browser;
    own.scans ||= imported.scans;
    for (const short of imported.shortLaunches)
      if (!own.shortLaunches.includes(short)) own.shortLaunches.push(short);
  }
  modules.set(path, own);
  return own;
}

/** `test`, `it`, `test.each(...)`, `it.serial` and the like; not `.skip` or `.todo`. */
function testCall(node: ts.CallExpression): boolean {
  let callee: ts.Expression = node.expression;
  const members: string[] = [];
  for (;;) {
    if (ts.isCallExpression(callee)) callee = callee.expression;
    else if (ts.isPropertyAccessExpression(callee)) {
      members.push(callee.name.text);
      callee = callee.expression;
    } else break;
  }
  return (
    ts.isIdentifier(callee) &&
    TEST.test(callee.text) &&
    !members.some((m) => m === "skip" || m === "todo")
  );
}

/**
 * A test's own timeout: the number after its function, or `{ timeout }`. Null when it has none;
 * NaN when it has one this can't read without running the file.
 */
function ownTimeout(
  node: ts.CallExpression,
  source: ts.SourceFile,
): number | null {
  const fn = node.arguments.findIndex(
    (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a),
  );
  for (const [index, arg] of node.arguments.entries()) {
    if (ts.isObjectLiteralExpression(arg)) {
      for (const property of arg.properties)
        if (
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "timeout"
        )
          return numberOf(property.initializer, source) ?? Number.NaN;
    } else if (
      fn >= 0 &&
      index > fn &&
      !ts.isArrowFunction(arg) &&
      !ts.isFunctionExpression(arg)
    )
      return numberOf(arg, source) ?? Number.NaN;
  }
  return null;
}

/**
 * A test file of bun's: it imports `bun:test`, or takes `test` and the hooks from a module of this
 * repository that does (a wrapper that re-exports them, such as one that runs them outside a scope).
 */
function bunTestFile(path: string, seen = new Set<string>()): boolean {
  if (seen.has(path)) return false;
  seen.add(path);
  for (const statement of parse(path).statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const from = statement.moduleSpecifier.text;
    if (from === "bun:test") return true;
    // Only a wrapper imported as the test's own API counts, never every module the file imports.
    const bindings = statement.importClause?.namedBindings;
    const takesHooksOrTests =
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some((e) =>
        /^(test|it|describe|beforeAll|beforeEach)$/.test(
          (e.propertyName ?? e.name).text,
        ),
      );
    const local = takesHooksOrTests ? resolveLocal(path, from) : undefined;
    if (local && !productSource(local) && bunTestFile(local, seen)) return true;
  }
  return false;
}

/** A function the module declares at its top level, by name: its declaration or its `const`'s value. */
function declaredFunction(
  source: ts.SourceFile,
  name: string,
): ts.Node | undefined {
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      return statement;
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === name &&
          declaration.initializer &&
          (ts.isArrowFunction(declaration.initializer) ||
            ts.isFunctionExpression(declaration.initializer))
        )
          return declaration.initializer;
  }
  return undefined;
}

/** Where a name a module uses comes from: its own declaration, or a local module's it imports. */
function functionNamed(
  path: string,
  name: string,
  depth = 0,
): { path: string; node: ts.Node } | undefined {
  if (depth > 6) return undefined;
  const source = parse(path);
  const own = declaredFunction(source, name);
  if (own) return { path, node: own };
  for (const statement of source.statements) {
    const from =
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined;
    if (!from) continue;
    let imported: string | undefined;
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (element.name.text === name)
            imported = (element.propertyName ?? element.name).text;
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause)
        imported = name; // export * from "./x"
      else if (ts.isNamedExports(clause))
        for (const element of clause.elements)
          if (element.name.text === name)
            imported = (element.propertyName ?? element.name).text;
    }
    if (!imported) continue;
    const local = resolveLocal(path, from);
    // The product's own functions are what is under test, as with a tree read: not the setup's.
    if (!local || productSource(local)) continue;
    const found = functionNamed(local, imported, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** What a setup does, gathered over the hook and the functions of the test's own it calls. */
interface Setup {
  /** SQL that makes or drops a whole database. */
  wholeDatabase: boolean;
  /** A call that runs the migrations. */
  migrates: boolean;
  /** The most items it builds: `Array.from({ length })`, or a counted loop's bound. */
  items: number;
  /** The most turns of a loop of a known count (`i < 150`, `of [a, b]`) that awaits on each. */
  awaitedTurns: number;
  /**
   * A loop of a count it can't read (`of people`, `while`), or an async callback of `.map` and the
   * like over such a list, that awaits on each: as many round trips as whatever it is given.
   */
  awaitsOnEach: boolean;
}

/** How many turns a loop takes, where the file says: `i < 150`, or a list written out. */
function turnsOf(loop: ts.Node, source: ts.SourceFile): number | undefined {
  if (
    ts.isForStatement(loop) &&
    loop.condition &&
    ts.isBinaryExpression(loop.condition) &&
    (loop.condition.operatorToken.kind === ts.SyntaxKind.LessThanToken ||
      loop.condition.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken)
  )
    return numberOf(loop.condition.right, source);
  if (ts.isForOfStatement(loop) && ts.isArrayLiteralExpression(loop.expression))
    return loop.expression.elements.length;
  return undefined;
}

/** The count `Array.from({ length: n })` builds, where the file says it. */
function lengthOf(
  node: ts.Expression,
  source: ts.SourceFile,
): number | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    !ts.isIdentifier(node.expression.expression) ||
    node.expression.expression.text !== "Array" ||
    node.expression.name.text !== "from"
  )
    return undefined;
  const [shape] = node.arguments;
  const length =
    shape && ts.isObjectLiteralExpression(shape)
      ? shape.properties.find(
          (p): p is ts.PropertyAssignment =>
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            p.name.text === "length",
        )
      : undefined;
  return length && numberOf(length.initializer, source);
}

/** A loop's or an item callback's body awaits something. */
const awaitsIn = (body: ts.Node): boolean => {
  let awaits = false;
  const visit = (at: ts.Node): void => {
    if (awaits) return;
    if (
      ts.isAwaitExpression(at) ||
      (ts.isForOfStatement(at) && at.awaitModifier)
    )
      awaits = true;
    else ts.forEachChild(at, visit);
  };
  visit(body);
  return awaits;
};

const isLoop = (at: ts.Node) =>
  ts.isForStatement(at) ||
  ts.isForOfStatement(at) ||
  ts.isForInStatement(at) ||
  ts.isWhileStatement(at) ||
  ts.isDoStatement(at);

function setupOf(
  path: string,
  node: ts.Node,
  seen = new Set<ts.Node>(),
): Setup {
  const setup: Setup = {
    wholeDatabase: false,
    migrates: false,
    items: 0,
    awaitedTurns: 0,
    awaitsOnEach: false,
  };
  if (seen.has(node) || seen.size > 200) return setup;
  seen.add(node);
  const source = parse(path);
  /** A loop or an item callback that awaits: that many round trips, one after another. */
  const awaitsTurns = (turns: number | undefined) => {
    if (turns === undefined) setup.awaitsOnEach = true;
    else setup.awaitedTurns = Math.max(setup.awaitedTurns, turns);
  };
  const visit = (at: ts.Node): void => {
    if (
      (ts.isStringLiteral(at) ||
        ts.isNoSubstitutionTemplateLiteral(at) ||
        ts.isTemplateHead(at) ||
        ts.isTemplateMiddle(at) ||
        ts.isTemplateTail(at)) &&
      WHOLE_DATABASE.test(at.text)
    )
      setup.wholeDatabase = true;
    if (isLoop(at)) {
      const turns = turnsOf(at, source);
      setup.items = Math.max(setup.items, turns ?? 0);
      if (
        awaitsIn((at as ts.IterationStatement).statement) ||
        (ts.isForOfStatement(at) && at.awaitModifier)
      )
        awaitsTurns(turns);
    }
    if (ts.isCallExpression(at)) {
      const callee = at.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (name && MIGRATES.test(name)) setup.migrates = true;
      // Array.from({ length: 150 }, ...): a list of that many.
      const built = lengthOf(at, source);
      setup.items = Math.max(setup.items, built ?? 0);
      // list.map(async (one) => { await ... }): a round trip for each, on a pool of a few.
      if (name && /^(map|forEach|flatMap|from)$/.test(name))
        for (const arg of at.arguments)
          if (
            (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) &&
            arg.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
            awaitsIn(arg.body)
          )
            awaitsTurns(
              name === "from"
                ? built
                : ts.isPropertyAccessExpression(callee) &&
                    ts.isArrayLiteralExpression(callee.expression)
                  ? callee.expression.elements.length
                  : ts.isPropertyAccessExpression(callee)
                    ? lengthOf(callee.expression, source)
                    : undefined,
            );
      // A function of this file's, or of a test helper it imports: its work is the hook's.
      if (ts.isIdentifier(callee)) {
        const called = functionNamed(path, callee.text);
        if (called) {
          const theirs = setupOf(called.path, called.node, seen);
          setup.wholeDatabase ||= theirs.wholeDatabase;
          setup.migrates ||= theirs.migrates;
          setup.items = Math.max(setup.items, theirs.items);
          setup.awaitedTurns = Math.max(
            setup.awaitedTurns,
            theirs.awaitedTurns,
          );
          setup.awaitsOnEach ||= theirs.awaitsOnEach;
        }
      }
    }
    ts.forEachChild(at, visit);
  };
  visit(node);
  return setup;
}

/**
 * What in a setup hook, or in the functions of the test's own it calls, does the database's heavy
 * work, said as the rule's message says it: makes or drops a whole database, runs the migrations,
 * or waits on many rows one at a time. Undefined when it does none of it. One statement that writes
 * many rows at once is light, and is left alone.
 */
function heavySetup(path: string, node: ts.Node): string | undefined {
  const setup = setupOf(path, node);
  if (setup.wholeDatabase) return "makes or drops a whole database";
  if (setup.migrates) return "runs the migrations";
  if (setup.awaitedTurns >= MANY_ROWS)
    return `waits on ${setup.awaitedTurns} writes one after another`;
  // It builds many, and waits on a list of a count it can't read: the many, one after another.
  if (setup.awaitsOnEach && setup.items >= MANY_ROWS)
    return `builds ${setup.items} rows and waits on them one after another`;
  return undefined;
}

/** Too short for a browser: a number under the floor. One that can't be read is let be. */
const short = (ms: number) => !Number.isNaN(ms) && ms < BROWSER_TEST_MS;

/** What in a test file breaks the rule; empty when nothing does. */
export function timeoutProblems(path: string): string[] {
  const source = parse(path);
  // bun's tests only: another runner's (vitest in a harness) has its own timeouts.
  if (!bunTestFile(path)) return [];
  const starts = startsOf(path);
  // Setup hooks that do the database's heavy work, with no time of their own.
  const heavyHooks: { line: number; hook: string; does: string }[] = [];
  const findHooks = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      HOOK.test(node.expression.text)
    ) {
      const [fn, limit] = node.arguments;
      const body =
        fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
          ? { path, node: fn as ts.Node }
          : fn && ts.isIdentifier(fn)
            ? functionNamed(path, fn.text)
            : undefined;
      const does = body && heavySetup(body.path, body.node);
      // Its own time: a number after its function, or `{ timeout }`.
      const own =
        limit &&
        (ts.isObjectLiteralExpression(limit) ||
          numberOf(limit, source) !== undefined ||
          ts.isIdentifier(limit));
      if (does && !own)
        heavyHooks.push({
          line: line(source, node),
          hook: node.expression.text,
          does,
        });
      return;
    }
    ts.forEachChild(node, findHooks);
  };
  findHooks(source);
  if (!starts.process && !starts.scans && !heavyHooks.length) return [];
  const problems = [...starts.shortLaunches];
  const file = relative(ROOT, path);
  let fileDefault: number | null = null;
  for (const statement of source.statements)
    if (
      ts.isExpressionStatement(statement) &&
      ts.isCallExpression(statement.expression) &&
      ts.isIdentifier(statement.expression.expression) &&
      statement.expression.expression.text === "setDefaultTimeout"
    ) {
      const [arg] = statement.expression.arguments;
      fileDefault = arg ? (numberOf(arg, source) ?? Number.NaN) : Number.NaN;
    }
  if (fileDefault !== null && starts.browser && short(fileDefault))
    problems.push(
      `${file}: launches a browser on setDefaultTimeout(${fileDefault}). Change it to setDefaultTimeout(30_000); or more: ${BROWSER_TEST_MS} ms is Playwright's own test default.`,
    );
  const bare: number[] = [];
  const tooShort: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && testCall(node)) {
      const ms = ownTimeout(node, source);
      if (ms === null) {
        if (fileDefault === null) bare.push(line(source, node));
      } else if (starts.browser && short(ms)) tooShort.push(line(source, node));
      // `test.each(table)` inside `test.each(table)(name, fn, ms)` is the same test, not another.
      for (const arg of node.arguments) visit(arg);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const lines = (at: number[]) =>
    `line ${at.slice(0, 5).join(", ")}${at.length > 5 ? ", ..." : ""}`;
  if (bare.length && (starts.process || starts.scans)) {
    const ms = starts.browser ? "30_000" : "15_000";
    const does = starts.browser
      ? "starts a browser"
      : starts.process
        ? "starts a process"
        : "reads a directory tree";
    // A browser file takes it from the browser test harness, which keeps the limit itself
    // (tests/support/browser-test.ts; scripts/browser-files.test.ts holds every browser file to it).
    const from = starts.browser
      ? 'the browser test harness ("./renderer-crash" in app/tests, tests/support/browser-test.ts elsewhere)'
      : '"bun:test"';
    problems.push(
      `${file}: ${does}, and ${bare.length} test(s) (${lines(bare)}) run on bun's default of 5 seconds. Add setDefaultTimeout to its import from ${from}, and this line after its imports: setDefaultTimeout(${ms}); (raise it to 5x its slowest test${starts.browser ? "; never under 30_000 for a browser" : ""}). Or give every test its own: test(name, fn, ${ms}).`,
    );
  }
  if (tooShort.length)
    problems.push(
      `${file}: launches a browser, and ${tooShort.length} test(s) (${lines(tooShort)}) are given less than ${BROWSER_TEST_MS} ms, Playwright's own test default. Give each at least 30_000.`,
    );
  if (fileDefault === null)
    for (const { line: at, hook, does } of heavyHooks)
      problems.push(
        `${file}:${at}: its ${hook} ${does}, on bun's default of 5 seconds, which bun gives a hook as it gives a test. Import setDefaultTimeout from "bun:test", and add this line after the imports: setDefaultTimeout(60_000); (raise it to 5x its slowest setup). Or give the hook its own: ${hook}(fn, 60_000).`,
      );
  return problems;
}

/** Every test file of this repository's that git tracks. */
export function testFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "*.test.ts", "*.test.tsx"], {
    cwd: ROOT,
  });
  return listed.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((file) => join(ROOT, file));
}

export function allTimeoutProblems(files = testFiles()): string[] {
  return [...new Set(files.flatMap((file) => timeoutProblems(file)))];
}

if (import.meta.main) {
  const problems = allTimeoutProblems();
  for (const problem of problems) console.log(problem);
  if (problems.length) {
    console.log(
      `::error title=Test timeouts::${problems.length} test file(s) or launches start processes or browsers on too short a timeout (scripts/test-timeouts.ts).`,
    );
    process.exit(1);
  }
}
