/**
 * A test file that starts real processes (the CLI, git, docker, a server, a browser) says how long its tests
 * may take: bun's default of 5 seconds a test (https://bun.com/docs/test, `--timeout`) is sized for
 * work in one process, and a busy runner tipped such a test over it
 * (scripts/ci-fast-path.test.ts, 5,003 ms, December 2026).
 *
 * `missingTimeouts` names each test file that starts a process, itself or through a module of this
 * repository it imports, and neither calls `setDefaultTimeout` at its top level nor gives every one
 * of its tests a timeout of its own (a number after the test's function, or `{ timeout }`). The
 * files are read with TypeScript's own parser, so a `.exec()` of a regular expression or a
 * `setTimeout(..., 100)` is never mistaken for a process or a timeout.
 *
 *   bun scripts/test-timeouts.ts   lists them, and fails when there are any
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..");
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
/** A browser a test launches is a process too, and a cold one is slow to start. */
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
/** The identifier an expression like `a.b.c` starts from. */
const rootName = (node: ts.Expression): string | undefined =>
  ts.isIdentifier(node)
    ? node.text
    : ts.isPropertyAccessExpression(node)
      ? rootName(node.expression)
      : undefined;

const parse = (path: string) =>
  ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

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

const starts = new Map<string, boolean>();

/** Whether a module starts a process, itself or through a module of this repository it imports. */
export function startsProcess(path: string, seen = new Set<string>()): boolean {
  const known = starts.get(path);
  if (known !== undefined) return known;
  if (seen.has(path)) return false;
  seen.add(path);
  const source = parse(path);
  const named = new Set<string>();
  const namespaces = new Set<string>();
  const shells = new Set<string>();
  const launchers = new Set<string>();
  const locals: string[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (CHILD_PROCESS.has(from)) {
      const bindings = clause?.namedBindings;
      if (clause?.name) namespaces.add(clause.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (STARTS.has((element.propertyName ?? element.name).text))
            named.add(element.name.text);
    } else if (BROWSERS.has(from)) {
      const bindings = clause?.namedBindings;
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
    } else if (from === "bun") {
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === "$")
            shells.add(element.name.text);
    } else if (!statement.importClause?.isTypeOnly) {
      const local = resolveLocal(path, from);
      if (local) locals.push(local);
    }
  }
  let found = false;
  const isBun = (node: ts.Expression, member: RegExp) =>
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Bun" &&
    member.test(node.name.text);
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        isBun(callee, /^spawn(Sync)?$/) ||
        (ts.isIdentifier(callee) && named.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          namespaces.has(callee.expression.text) &&
          STARTS.has(callee.name.text)) ||
        // chromium.launch(), playwright.webkit.launch(), puppeteer.launch()
        (ts.isPropertyAccessExpression(callee) &&
          LAUNCHES.has(callee.name.text) &&
          rootName(callee.expression) !== undefined &&
          launchers.has(rootName(callee.expression) as string))
      ) {
        found = true;
        return;
      }
    }
    if (ts.isTaggedTemplateExpression(node)) {
      const tag = node.tag;
      if (
        isBun(tag, /^\$$/) ||
        (ts.isIdentifier(tag) && shells.has(tag.text))
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const result = found || locals.some((local) => startsProcess(local, seen));
  starts.set(path, result);
  return result;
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

/** A test's own timeout: an argument after its function that is a number, or `{ timeout }`. */
function hasOwnTimeout(node: ts.CallExpression): boolean {
  const fn = node.arguments.findIndex(
    (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a),
  );
  return node.arguments.some((arg, index) => {
    if (
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some(
        (p) => p.name && ts.isIdentifier(p.name) && p.name.text === "timeout",
      )
    )
      return true;
    return (
      fn >= 0 &&
      index > fn &&
      !ts.isArrowFunction(arg) &&
      !ts.isFunctionExpression(arg)
    );
  });
}

/** Undefined when the file's tests have their time set, else why not. */
export function missingTimeout(path: string): string | undefined {
  const source = parse(path);
  // bun's tests only: another runner's (vitest in a harness) has its own timeouts.
  const bunTest = source.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      s.moduleSpecifier.text === "bun:test",
  );
  if (!bunTest || !startsProcess(path)) return undefined;
  const setsDefault = source.statements.some(
    (statement) =>
      ts.isExpressionStatement(statement) &&
      ts.isCallExpression(statement.expression) &&
      ts.isIdentifier(statement.expression.expression) &&
      statement.expression.expression.text === "setDefaultTimeout",
  );
  if (setsDefault) return undefined;
  const bare: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && testCall(node)) {
      if (!hasOwnTimeout(node))
        bare.push(
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        );
      // `test.each(table)` inside `test.each(table)(name, fn, ms)` is the same test, not another.
      for (const arg of node.arguments) visit(arg);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (bare.length === 0) return undefined;
  return `${relative(ROOT, path)}: starts a process, and ${bare.length} test(s) (line ${bare.slice(0, 5).join(", ")}${bare.length > 5 ? ", ..." : ""}) run on bun's default of 5 seconds. Call setDefaultTimeout(<ms>) at its top, sized to its work, or give each test its own.`;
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

export function missingTimeouts(files = testFiles()): string[] {
  return files.flatMap((file) => missingTimeout(file) ?? []);
}

if (import.meta.main) {
  const missing = missingTimeouts();
  for (const line of missing) console.log(line);
  if (missing.length) {
    console.log(
      `::error title=Tests without a timeout::${missing.length} test file(s) start processes on bun's default 5-second timeout (scripts/test-timeouts.ts).`,
    );
    process.exit(1);
  }
}
