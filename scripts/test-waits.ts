/**
 * No single wait in a test is as long as the limit the test runs under.
 *
 * Such a wait can never give up on its own. On a loaded runner bun ends the test first, its message
 * says only that the test timed out, and the wait, which bun cannot stop, gives up during the test's
 * retry or a later test and fails that instead. On 2 January 2027 that failed `tests (shard 1 of 3)`
 * twice in 40 minutes on pull requests that had not touched the test: waits of 5 s in a test with
 * bun's default limit, 5 s.
 *
 * The limit is the test's own, else its file's `setDefaultTimeout`, else the run's: the `--timeout`
 * in package.json's `test` script, the one place it is set, which the shards (scripts/test-ci.ts), `tests
 * (changed files)` (scripts/ci-run-tests.ts) and `bun run test` on a laptop all go through. The
 * real-browser jobs give the same (scripts/browser-test-timeout.ts).
 *
 * A wait is a call whose name says so (`waitFor…`, `find…By…`) and that is given `{ timeout }`, in
 * the test or hook itself or in a function of this repository's it calls by name. One whose length
 * can't be read without running the file is let be. `waitUntil` (tests/support/wait-until.ts) is not
 * held to this: it ends with its test, whichever clock comes first.
 *
 * Neither bun's linter (https://bun.com/docs/lint/rules/bun-test/require-test-timeout is the nearest
 * rule) nor eslint-plugin-testing-library compares the two.
 *
 *   bun scripts/test-waits.ts   lists the waits that break the rule, and fails when any does
 *
 * ci-reads: ** (every bun test file, and the modules each imports)
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  line,
  numberOf,
  ownTimeout,
  parse,
  resolveLocal,
  testCall,
  testFiles,
} from "./test-timeouts";

const ROOT = join(import.meta.dir, "..");
/** bun's own default, when the run gives none (https://bun.com/docs/test/runtime-behavior). */
const BUNS_DEFAULT_MS = 5_000;
const WAIT = /^(waitFor([A-Z]\w*)?|find(All)?By[A-Z]\w*)$/;
const HOOK = /^(beforeAll|beforeEach|afterEach|afterAll)$/;

/** The limit a run gives a test that has none of its own, from package.json's `test` script. */
export function runLimit(
  script: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
    .scripts.test,
): number {
  const given = /--timeout[= ](\d+)/.exec(script)?.[1];
  return given ? Number(given) : BUNS_DEFAULT_MS;
}

type Body = { node: ts.Node; path: string };

/** The function `name` stands for in the module at `path`: its own, or one it imports from here. */
function functionNamed(name: string, path: string, depth = 0): Body | null {
  if (depth > 5) return null;
  for (const statement of parse(path).statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      return { node: statement, path };
    if (ts.isVariableStatement(statement))
      for (const { name: bound, initializer } of statement.declarationList
        .declarations)
        if (
          ts.isIdentifier(bound) &&
          bound.text === name &&
          initializer &&
          (ts.isArrowFunction(initializer) ||
            ts.isFunctionExpression(initializer))
        )
          return { node: initializer, path };
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause?.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings)
    )
      for (const element of statement.importClause.namedBindings.elements)
        if (element.name.text === name) {
          const from = resolveLocal(path, statement.moduleSpecifier.text);
          return from
            ? functionNamed(
                (element.propertyName ?? element.name).text,
                from,
                depth + 1,
              )
            : null;
        }
  }
  return null;
}

type Wait = { ms: number; at: string };

/** Every wait of a readable length in `body`, and in the functions it calls by name. */
function waitsIn(body: Body, seen = new Set<ts.Node>()): Wait[] {
  if (seen.has(body.node)) return [];
  seen.add(body.node);
  const source = parse(body.path);
  const found: Wait[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : "";
      if (WAIT.test(name))
        for (const arg of node.arguments)
          if (ts.isObjectLiteralExpression(arg))
            for (const property of arg.properties)
              if (
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === "timeout"
              ) {
                const ms = numberOf(property.initializer, source);
                if (ms !== undefined)
                  found.push({
                    ms,
                    at: `${relative(ROOT, body.path)}:${line(source, property)}`,
                  });
              }
      if (ts.isIdentifier(callee)) {
        const called = functionNamed(callee.text, body.path);
        if (called) found.push(...waitsIn(called, seen));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body.node);
  return found;
}

/** The waits in a test file as long as the limit they run under, each by its file and line. */
export function waitProblems(path: string, limit = runLimit()): string[] {
  const source = parse(path);
  const otherRunner = source.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      /^(vitest|node:test|@playwright\/test)$/.test(s.moduleSpecifier.text),
  );
  if (otherRunner) return [];
  let fileLimit = limit;
  for (const statement of source.statements)
    if (
      ts.isExpressionStatement(statement) &&
      ts.isCallExpression(statement.expression) &&
      ts.isIdentifier(statement.expression.expression) &&
      statement.expression.expression.text === "setDefaultTimeout"
    ) {
      const [arg] = statement.expression.arguments;
      fileLimit = (arg && numberOf(arg, source)) ?? Number.NaN;
    }
  const problems = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const hook =
        ts.isIdentifier(node.expression) && HOOK.test(node.expression.text);
      if (hook || testCall(node)) {
        const own = ownTimeout(node, source) ?? fileLimit;
        // 0 is no limit, and one that can't be read (NaN) is let be.
        if (own > 0)
          for (const arg of node.arguments) {
            const body = ts.isIdentifier(arg)
              ? functionNamed(arg.text, path)
              : ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)
                ? { node: arg, path }
                : null;
            if (!body) continue;
            for (const { ms, at } of waitsIn(body))
              if (ms >= own)
                problems.add(
                  `${at}: a wait of ${ms} ms in the ${hook ? "hook" : "test"} at ${relative(ROOT, path)}:${line(source, node)}, whose limit is ${own} ms. bun ends it before the wait can give up, and the wait then fails its retry or a later test. Make the wait shorter than the limit.`,
                );
          }
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...problems];
}

if (import.meta.main) {
  const limit = runLimit();
  const problems = testFiles().flatMap((file) => waitProblems(file, limit));
  for (const problem of problems) console.log(problem);
  if (problems.length) {
    console.log(
      `::error title=Waits as long as their test::${problems.length} wait(s) are as long as the limit of the test they are in (scripts/test-waits.ts).`,
    );
    process.exit(1);
  }
}
