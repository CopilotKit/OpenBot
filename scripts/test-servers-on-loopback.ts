/**
 * Every server a test starts listens on 127.0.0.1, on a port the system hands out.
 *
 * A stand-in server listening on every address (no hostname, or 0.0.0.0) can be handed a port that
 * another process on the machine already holds on 127.0.0.1: macOS lets a wildcard listener and a
 * loopback listener share a port, and a connection to 127.0.0.1 goes to the loopback one. The test
 * then dials 127.0.0.1 and somebody else's server answers (every-guide-tool-reachable.test.ts got a
 * 401 that way on a busy machine). A fixed port is the same failure by another road: whoever holds
 * it first wins. So a server in a test names hostname "127.0.0.1" and asks for port 0, reading the
 * real port back from the server (or a port reserved for it, see tests/support/reserved-port.ts).
 *
 * This reads every test file's syntax tree and lists each server start that does not:
 * `Bun.serve`, `Bun.listen`, and `.listen(...)` on a Node server (`http`, `https`, `net`,
 * `http2`, an Express or Elysia app). A helper that takes the host and port passes when its
 * parameters default to "127.0.0.1" and 0. It also lists `http://localhost:${server.port}`: the
 * name can resolve to ::1 first, where another process may hold the same port number. CI runs it in
 * the static job; tests/test-servers-on-loopback.test.ts pins the rule and fails on any finding.
 *
 * Python tests are read by Python's own parser (scripts/test_servers_on_loopback.py): a socket bound
 * on another host or a fixed port, a socket bound for its port and closed before the server binds
 * it, and uvicorn told a port rather than handed a socket it keeps.
 *
 * A start that must differ (a stock agent in its own container, a test of binding itself) says why
 * within three lines before it: `// test-server-binding: <why>` (`# test-server-binding: <why>` in
 * Python).
 *
 * Usage: bun scripts/test-servers-on-loopback.ts  (prints each finding, exits 1 if there are any)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export type Finding = { file: string; line: number; problem: string };

const LOOPBACK = "127.0.0.1";
const EXEMPT = "test-server-binding:";

/** The files a test runs: test files, and anything under a tests/test/e2e/fixtures folder. */
export function isTestSource(file: string): boolean {
  if (!/\.(ts|tsx|mts|cts|js|mjs)$/.test(file)) return false;
  if (/(^|\/)node_modules\//.test(file)) return false;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return true;
  return /(^|\/)(tests?|e2e|__tests__|fixtures|harness)\//.test(file);
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function property(
  literal: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (const one of literal.properties) {
    if (ts.isPropertyAssignment(one) && one.name.getText() === name)
      return one.initializer;
    if (ts.isShorthandPropertyAssignment(one) && one.name.text === name)
      return one.name;
  }
  return undefined;
}

/** A port written as a number other than 0, anywhere in the expression (`4010`, `x ?? 4010`). */
function fixedPort(node: ts.Node): string | undefined {
  if (ts.isNumericLiteral(node))
    return node.text === "0" ? undefined : node.text;
  if (ts.isStringLiteral(node) && /^\d+$/.test(node.text) && node.text !== "0")
    return node.text;
  // A port read back from something (`server.port`, `reservePort()`) carries no literal of its own.
  if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node))
    return undefined;
  let found: string | undefined;
  node.forEachChild((child) => {
    found ??= fixedPort(child);
  });
  return found;
}

/** The default of the enclosing function's parameter of this name, if it has one. */
function parameterDefault(name: ts.Identifier): ts.Expression | undefined {
  for (let node: ts.Node | undefined = name.parent; node; node = node.parent) {
    if (!ts.isFunctionLike(node)) continue;
    const parameter = node.parameters.find(
      (one) => ts.isIdentifier(one.name) && one.name.text === name.text,
    );
    if (parameter) return parameter.initializer;
  }
  return undefined;
}

function hostProblem(
  host: ts.Expression | undefined,
  key: string,
): string | undefined {
  if (host === undefined) return `no ${key}, so it listens on every address`;
  let written = unwrap(host);
  // A helper's parameter with loopback as its default: `start(port = 0, hostname = "127.0.0.1")`.
  if (ts.isIdentifier(written)) written = parameterDefault(written) ?? written;
  // A helper's own default: `options.hostname ?? "127.0.0.1"`.
  if (
    ts.isBinaryExpression(written) &&
    written.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  )
    written = unwrap(written.right);
  if (!ts.isStringLiteralLike(written))
    return `${key} is not written as "${LOOPBACK}"`;
  const value = written.text;
  return value === LOOPBACK
    ? undefined
    : `${key} is "${value}", not "${LOOPBACK}"`;
}

function portProblem(port: ts.Expression | undefined): string | undefined {
  if (port === undefined) return "no port, so it takes the runtime's default";
  const written = unwrap(port);
  const fixed = fixedPort(
    (ts.isIdentifier(written) && parameterDefault(written)) || written,
  );
  return fixed ? `a fixed port (${fixed}), not port 0` : undefined;
}

/** Problems with `Bun.serve({...})` or `Bun.listen({...})`. */
function bunProblems(call: ts.CallExpression): string[] {
  const [first] = call.arguments;
  if (!first) return ["no options"];
  const options = unwrap(first);
  if (!ts.isObjectLiteralExpression(options))
    return [
      `its options are not written in place, so hostname "${LOOPBACK}" and port 0 cannot be seen`,
    ];
  if (property(options, "unix") !== undefined) return [];
  return [
    hostProblem(property(options, "hostname"), "hostname"),
    portProblem(property(options, "port")),
  ].filter((one): one is string => one !== undefined);
}

/** Problems with a Node-style `server.listen(port, host)` or `server.listen({ port, host })`. */
function listenProblems(call: ts.CallExpression): string[] {
  const args = call.arguments.map(unwrap);
  // A Node server's listen callback takes nothing; one that is handed something is another kind of
  // listen (Postgres LISTEN hands each notification's payload).
  if (args.some((one) => ts.isFunctionLike(one) && one.parameters.length > 0))
    return [];
  const [first, second] = args;
  if (!first || ts.isFunctionLike(first))
    return [`no port or host, so it listens on every address`];
  if (ts.isObjectLiteralExpression(first)) {
    if (property(first, "path") !== undefined) return [];
    return [
      hostProblem(
        property(first, "host") ?? property(first, "hostname"),
        "host",
      ),
      portProblem(property(first, "port")),
    ].filter((one): one is string => one !== undefined);
  }
  // A string first argument that is not a number is a socket path or a named pipe.
  if (ts.isStringLiteralLike(first) && !/^\d+$/.test(first.text)) return [];
  return [
    hostProblem(
      second && !ts.isFunctionLike(second) ? second : undefined,
      "host",
    ),
    portProblem(first),
  ].filter((one): one is string => one !== undefined);
}

function exempt(source: ts.SourceFile, node: ts.Node): boolean {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  const lines = source.text.split("\n");
  for (let index = line; index >= Math.max(0, line - 3); index--) {
    if (lines[index]?.includes(EXEMPT)) return true;
  }
  return false;
}

/** Each server start in one file's text that is not on 127.0.0.1 with port 0. */
export function findInSource(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const findings: Finding[] = [];
  // MSW's `setupServer()` intercepts requests in this process and opens no port: its `listen` is not
  // a server's.
  const intercepting = new Set<string>();
  const collect = (node: ts.Node): void => {
    const [name, value] = ts.isVariableDeclaration(node)
      ? [node.name, node.initializer]
      : ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? [node.left, node.right]
        : [undefined, undefined];
    if (
      name &&
      value &&
      ts.isCallExpression(unwrap(value)) &&
      (unwrap(value) as ts.CallExpression).expression.getText(source) ===
        "setupServer"
    )
      intercepting.add(name.getText(source));
    node.forEachChild(collect);
  };
  collect(source);
  const visit = (node: ts.Node): void => {
    // `http://localhost:${server.port}`: the name can resolve to ::1 first, where another process
    // may hold the same port number, so a test dials its own server at 127.0.0.1.
    if (ts.isTemplateExpression(node) && !exempt(source, node)) {
      const parts = [
        node.head,
        ...node.templateSpans.map((one) => one.literal),
      ];
      node.templateSpans.forEach((span, index) => {
        if (
          /\/\/localhost:$/.test(parts[index]?.text ?? "") &&
          // A server's own port, read back: `${server.port}`. A bare `${PORT}` is as often an
          // address handed to someone else (a redirect, a refused value) as one dialled.
          /\.port$/.test(span.expression.getText(source))
        ) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          );
          findings.push({
            file,
            line: line + 1,
            problem: `dials localhost:\${${span.expression.getText(source)}}, not ${LOOPBACK}`,
          });
        }
      });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const callee = node.expression;
      const method = callee.name.text;
      const owner = callee.expression.getText(source);
      let problems: string[] = [];
      let what = "";
      if (owner === "Bun" && (method === "serve" || method === "listen")) {
        problems = bunProblems(node);
        what = `Bun.${method}`;
      } else if (
        method === "listen" &&
        owner !== "Bun" &&
        !intercepting.has(owner)
      ) {
        problems = listenProblems(node);
        what = `${owner.length > 40 ? "…" : owner}.listen`;
      }
      if (problems.length > 0 && !exempt(source, node)) {
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        findings.push({
          file,
          line: line + 1,
          problem: `${what}: ${problems.join("; ")}`,
        });
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return findings;
}

/**
 * Not read: openbot/ (the backend's checkout of the public repository, which runs this check on
 * its own) and extension/ (the Recorder extension, which nothing more is done with).
 */
const NOT_READ = ["openbot/", "extension/"];

/**
 * The Python a test runs: test files, anything under a tests folder, and the shared test contracts
 * the harnesses' tests import (shared/*_contract.py).
 */
export function isPythonTestSource(file: string): boolean {
  if (!file.endsWith(".py")) return false;
  if (/(^|\/)(node_modules|\.venv|venv)\//.test(file)) return false;
  const name = path.basename(file);
  return (
    /^test_.+\.py$|_test\.py$|^conftest\.py$|_contract\.py$/.test(name) ||
    /(^|\/)tests?\//.test(file)
  );
}

const PYTHON_CHECK = path.join(import.meta.dir, "test_servers_on_loopback.py");

/** Python's own parser, run on the files (or on `text`, read as `files[0]`). */
function runPythonCheck(
  cwd: string,
  files: string[],
  text?: string,
): Finding[] {
  if (files.length === 0) return [];
  const run = Bun.spawnSync(
    [
      "python3",
      "-I",
      PYTHON_CHECK,
      ...(text === undefined ? files : ["--stdin", files[0] as string]),
    ],
    { cwd, stdin: text === undefined ? "ignore" : Buffer.from(text) },
  );
  if (run.exitCode !== 0)
    throw new Error(
      `the Python check failed (python3 -I ${PYTHON_CHECK}): ${run.stderr.toString()}`,
    );
  return JSON.parse(run.stdout.toString()) as Finding[];
}

/** Each server start in one Python file's text that is not on 127.0.0.1 with a port it kept. */
export function findInPythonSource(file: string, text: string): Finding[] {
  return runPythonCheck(process.cwd(), [file], text);
}

function tracked(root: string): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout
    .toString()
    .split("\0")
    .filter(
      (file) => file && !NOT_READ.some((prefix) => file.startsWith(prefix)),
    );
}

/** The repository's tracked test sources. */
export function testSources(root: string): string[] {
  return tracked(root).filter(isTestSource);
}

export function findInRepository(root: string): Finding[] {
  const files = tracked(root);
  return [
    ...files
      .filter(isTestSource)
      .flatMap((file) =>
        findInSource(file, readFileSync(path.join(root, file), "utf8")),
      ),
    ...runPythonCheck(root, files.filter(isPythonTestSource)),
  ];
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "..");
  const findings = findInRepository(root);
  for (const one of findings)
    console.log(
      process.env.GITHUB_ACTIONS
        ? `::error file=${one.file},line=${one.line}::${one.problem}. A test's server listens on hostname "${LOOPBACK}", port 0 (scripts/test-servers-on-loopback.ts).`
        : `${one.file}:${one.line}  ${one.problem}`,
    );
  console.log(
    findings.length === 0
      ? `Every server a test starts listens on ${LOOPBACK}, port 0.`
      : `${findings.length} place(s) in the tests not on ${LOOPBACK} with port 0. Fix each, or say why on the line before it: // ${EXEMPT} <why>`,
  );
  process.exit(findings.length > 0 ? 1 : 0);
}
