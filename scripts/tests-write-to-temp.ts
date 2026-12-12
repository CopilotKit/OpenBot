/**
 * A test writes its files under a temporary folder of its own, never into the checkout.
 *
 * WHY. CI runs test files side by side on one checkout (scripts/test-ci.ts), and dozens of guards
 * read the checkout's trees: app/tests/ui-look-guard.test.ts lists every file under app/src and
 * reads each one. On 12 December 2026 scripts/key-read-lint.test.ts wrote a probe file into
 * app/src/lib/hotkeys and removed it after; the look guard, in another lane, listed the probe and
 * then failed with ENOENT reading it, and main went red (run 49011400833). A file one test leaves in
 * the tree for a moment is a file every scanner may meet half-made, or meet gone.
 *
 * The rule, as the test runners themselves put it (read 2026-12-12):
 * - Vitest's and Jest's watch modes re-run on any change to the project's files, and both document
 *   keeping a test's own writes out of the watched tree (`server.watch.ignored`,
 *   https://vitest.dev/config/#server-watch; `watchPathIgnorePatterns`,
 *   https://jestjs.io/docs/configuration#watchpathignorepatterns-arraystring): "files written by
 *   tests" are the example Jest gives.
 * - Node's own test runner and Bun leave a test to make its own folder with `fs.mkdtemp` under
 *   `os.tmpdir()` (https://nodejs.org/api/fs.html#fsmkdtempsyncprefix-options,
 *   https://bun.com/reference/node/fs/mkdtempSync), unique per test, removed after.
 *
 * This reads every test file and test helper with TypeScript's parser and finds each call that
 * creates or changes a file (writeFile, mkdir, mkdtemp, cp, rename, Bun.write and the like). A call
 * whose target is built from the checkout's own location (`import.meta.dir`, `__dirname`,
 * `process.cwd()`), directly or through a `const` it can follow, and not from `os.tmpdir()`,
 * `mkdtemp` or an environment variable, writes into the tree. Each such call is either moved to a
 * temporary folder or named in ALLOWED below with why it is safe.
 *
 *   bun scripts/tests-write-to-temp.ts   lists every write into the checkout, and fails on any
 *
 * ci-reads: ** (every test file and test helper, and the local modules they import)
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

export const ROOT = join(import.meta.dir, "..");

/** The calls that create or change a file, and which of their arguments is the target. */
const WRITES: Record<string, number> = {
  writeFileSync: 0,
  writeFile: 0,
  appendFileSync: 0,
  appendFile: 0,
  mkdirSync: 0,
  mkdir: 0,
  mkdtempSync: 0,
  mkdtemp: 0,
  cpSync: 1,
  cp: 1,
  copyFileSync: 1,
  copyFile: 1,
  renameSync: 1,
  rename: 1,
  symlinkSync: 1,
  symlink: 1,
  linkSync: 1,
  link: 1,
  createWriteStream: 0,
};

/**
 * Writes into the checkout that are safe, each with its reason. Keyed `<file>:<call>:<text of the
 * target>`, so a new write in the same file is not covered by an old entry.
 */
export const ALLOWED: Record<string, string> = {
  "app/tests/ui-look-guard.test.ts:writeFileSync:ALLOWLIST":
    "Only under OPENBOT_UPDATE_UI_LOOK_ALLOWLIST=1, run by hand to rewrite the guard's own allowlist; never in CI.",
};

/** A test file, or a helper that lives beside tests. */
export const isTestCode = (file: string) =>
  /\.(test|spec)\.tsx?$/.test(file) ||
  file
    .split("/")
    .slice(0, -1)
    .some((part) => ["tests", "test", "e2e", "__tests__"].includes(part));

/** Every test file and test helper git tracks, relative to ROOT. */
export function testCode(): string[] {
  const run = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.ts", "*.tsx"], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (run.exitCode !== 0)
    throw new Error(`git ls-files failed: ${run.stderr.toString()}`);
  return run.stdout
    .toString()
    .split("\0")
    .filter(
      (file) =>
        file &&
        !file.includes("node_modules/") &&
        isTestCode(file) &&
        existsSync(join(ROOT, file)),
    );
}

const parsed = new Map<string, ts.SourceFile>();
function parse(path: string): ts.SourceFile {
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
}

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

/** Where a path is built from. */
type Anchor = "checkout" | "temporary";

/** The name a call is made by: `writeFileSync(...)`, `fs.writeFileSync(...)`, `Bun.write(...)`. */
function callName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) {
    const owner = callee.expression;
    if (
      ts.isIdentifier(owner) &&
      owner.text === "Bun" &&
      callee.name.text === "write"
    )
      return "Bun.write";
    return callee.name.text;
  }
  return undefined;
}

/** Every node in `source` that gives `name` a value: its declarations and assignments. */
function valuesOf(name: string, source: ts.SourceFile): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    )
      found.push(node.initializer);
    else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      node.left.text === name
    )
      found.push(node.right);
    else if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      // A function: what it returns.
      const body = ts.isFunctionDeclaration(node)
        ? node.body
        : node.initializer &&
            (ts.isArrowFunction(node.initializer) ||
              ts.isFunctionExpression(node.initializer))
          ? node.initializer.body
          : undefined;
      if (body && !ts.isBlock(body)) found.push(body);
      else if (body) {
        const returns = (inner: ts.Node) => {
          if (ts.isReturnStatement(inner) && inner.expression)
            found.push(inner.expression);
          if (!ts.isFunctionLike(inner)) ts.forEachChild(inner, returns);
        };
        ts.forEachChild(body, returns);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The local module and exported name an identifier is imported as, if it is imported. */
function importOf(
  name: string,
  source: ts.SourceFile,
): { file: string; name: string } | undefined {
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== name) continue;
      const file = resolveLocal(
        source.fileName,
        statement.moduleSpecifier.text,
      );
      if (file)
        return { file, name: element.propertyName?.text ?? element.name.text };
    }
  }
  return undefined;
}

/** Where the path an expression builds comes from, followed through consts, functions and imports. */
function anchors(
  node: ts.Node,
  source: ts.SourceFile,
  seen = new Set<string>(),
): Set<Anchor> {
  const out = new Set<Anchor>();
  const add = (more: Set<Anchor>) => {
    for (const anchor of more) out.add(anchor);
  };
  if (ts.isMetaProperty(node.parent ?? node) || ts.isMetaProperty(node)) {
    // `import.meta`; the property read off it is handled below.
  }
  if (
    ts.isPropertyAccessExpression(node) &&
    ts.isMetaProperty(node.expression) &&
    ["dir", "dirname", "url", "path", "filename"].includes(node.name.text)
  ) {
    out.add("checkout");
    return out;
  }
  if (
    ts.isIdentifier(node) &&
    (node.text === "__dirname" || node.text === "__filename")
  ) {
    out.add("checkout");
    return out;
  }
  if (ts.isCallExpression(node)) {
    const name = callName(node);
    if (
      name === "tmpdir" ||
      name === "mkdtempSync" ||
      name === "mkdtemp" ||
      name === "realpathSync" ||
      name === "realpath"
    ) {
      // realpath of a temporary folder stays one; of anything else it is followed below.
      if (name.startsWith("realpath")) {
        const arg = node.arguments[0];
        if (arg) add(anchors(arg, source, seen));
        return out;
      }
      out.add("temporary");
      return out;
    }
    if (
      name === "cwd" &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "process"
    ) {
      out.add("checkout");
      return out;
    }
  }
  // An environment variable names a place the person running the test chose.
  if (
    ts.isPropertyAccessExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "env"
  ) {
    out.add("temporary");
    return out;
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "env"
  ) {
    out.add("temporary");
    return out;
  }
  if (ts.isIdentifier(node)) {
    const key = `${source.fileName}#${node.text}`;
    if (seen.has(key)) return out;
    seen.add(key);
    const imported = importOf(node.text, source);
    if (imported) {
      const module = parse(imported.file);
      for (const value of valuesOf(imported.name, module))
        add(anchors(value, module, seen));
      return out;
    }
    for (const value of valuesOf(node.text, source))
      add(anchors(value, source, seen));
    return out;
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    // A local function's result, as well as its arguments.
    add(anchors(node.expression, source, seen));
  }
  ts.forEachChild(node, (child) => {
    // A property name (`a.dir`) is not a variable.
    if (ts.isPropertyAccessExpression(node) && child === node.name) return;
    add(anchors(child, source, seen));
  });
  return out;
}

export interface Write {
  /** The test file, relative to ROOT. */
  file: string;
  line: number;
  call: string;
  /** The target argument's text. */
  target: string;
}

/** The ALLOWED key of a write. */
export const keyOf = (write: Write) =>
  `${write.file}:${write.call}:${write.target}`;

/** Every call in one file that writes into the checkout. */
export function writesInto(file: string): Write[] {
  const path = join(ROOT, file);
  const source = parse(path);
  const found: Write[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      const index =
        name === "Bun.write" ? 0 : name ? WRITES[name] : undefined;
      const target =
        index === undefined ? undefined : node.arguments[index];
      if (name && target) {
        const from = anchors(target, source);
        if (from.has("checkout") && !from.has("temporary"))
          found.push({
            file,
            line:
              source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            call: name,
            target: target.getText(source).replace(/\s+/g, " "),
          });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Every write into the checkout in the repository's tests that ALLOWED does not name. */
export function treeWrites(files = testCode()): Write[] {
  return files.flatMap(writesInto).filter((write) => !ALLOWED[keyOf(write)]);
}

if (import.meta.main) {
  const writes = treeWrites();
  for (const write of writes)
    console.error(
      `${write.file}:${write.line}: ${write.call}(${write.target}) writes into the checkout. Write under a folder from mkdtempSync(join(tmpdir(), ...)) instead.`,
    );
  if (writes.length) process.exit(1);
  console.log(
    `No test writes into the checkout (${relative(process.cwd(), ROOT) || "."}).`,
  );
}
