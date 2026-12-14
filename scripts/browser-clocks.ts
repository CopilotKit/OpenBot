/**
 * Playwright waits in a browser test that carry a clock of their own, shorter than the test's.
 *
 * A wait for something to happen (a locator to show, a URL, an event, a click's target to be ready)
 * given `{ timeout: 5_000 }` fails when CI is busy and the thing takes six seconds, though the test
 * still had most of its own time left. On 12 December artifact-page-fullscreen-browser failed both
 * its attempts that way: Chromium had not settled the page's `requestFullscreen` within its 5 s
 * `waitFor` (job 150441431780). Playwright gives actions and navigations no timeout of their own, so
 * the test's timeout bounds them (https://playwright.dev/docs/test-timeouts). So a wait here waits on
 * what it waits for, with playwright-core's 30-second default for a wait and the test's own limit
 * (15 s in CI, `TEST_TIMEOUT_MS`, or the test's own) around it.
 *
 * A short clock stays only where it is the point: a named bar a test holds the screen to
 * (`AT_ONCE_MS`), or a look for something that may never come (caught and let go, or raced). Such a
 * wait says why on a `// clock:` comment above it. A clock behind a server the test holds with a
 * deferred promise is not the point: the screen answers before the server whatever the clock.
 * scripts/browser-clocks.test.ts fails on any other.
 */
import ts from "typescript";

/** The suite's own limit for a browser test in CI (ci.yml, TEST_TIMEOUT_MS). Shorter is a clock. */
export const TEST_BUDGET_MS = 15_000;

/** Playwright's calls that wait, and take `{ timeout }`. */
const WAITS = new Set([
  "waitFor",
  "waitForURL",
  "waitForSelector",
  "waitForFunction",
  "waitForEvent",
  "waitForLoadState",
  "waitForResponse",
  "waitForRequest",
  "click",
  "dblclick",
  "fill",
  "press",
  "pressSequentially",
  "type",
  "check",
  "uncheck",
  "setChecked",
  "hover",
  "focus",
  "tap",
  "selectOption",
  "setInputFiles",
  "dragTo",
  "dispatchEvent",
  "scrollIntoViewIfNeeded",
  "textContent",
  "innerText",
  "innerHTML",
  "inputValue",
  "getAttribute",
  "isDisabled",
  "isEnabled",
  "isChecked",
  "isEditable",
  "boundingBox",
  "screenshot",
  "goto",
  "reload",
]);

export type Clock = {
  line: number;
  method: string;
  ms: number;
  /** Says why on a `// clock:` comment. */
  explained: boolean;
  /** Looks for something that may not come: caught, in a `try`, or raced. */
  probing: boolean;
  /** The `timeout` property, to take out. */
  property: ts.PropertyAssignment;
  options: ts.ObjectLiteralExpression;
  call: ts.CallExpression;
};

/** Whether `node` throws again, outside any function of its own: a catch that only says more. */
function rethrows(node: ts.Node | undefined): boolean {
  if (!node) return false;
  let found = false;
  const visit = (at: ts.Node) => {
    if (found) return;
    if (ts.isThrowStatement(at)) found = true;
    else if (at === node || !ts.isFunctionLike(at)) ts.forEachChild(at, visit);
  };
  visit(node);
  return found;
}

/** The function body a `.catch(handler)` or `.then(_, handler)` runs on a timeout. */
function handler(call: ts.CallExpression, index: number): ts.Node | undefined {
  const fn = call.arguments[index];
  return fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
    ? fn.body
    : fn;
}

/**
 * Whether `node` sits where its timeout is caught and let go, or raced, inside its own function: a
 * look for something that may not come. A catch that throws again is a wait with a better message.
 */
function probing(node: ts.Node): boolean {
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const parent = at.parent;
    if (ts.isFunctionLike(parent)) return false;
    if (
      ts.isTryStatement(parent) &&
      parent.tryBlock === at &&
      parent.catchClause &&
      !rethrows(parent.catchClause.block)
    )
      return true;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === at &&
      ts.isCallExpression(parent.parent) &&
      ((parent.name.text === "catch" && !rethrows(handler(parent.parent, 0))) ||
        (parent.name.text === "then" &&
          parent.parent.arguments.length > 1 &&
          !rethrows(handler(parent.parent, 1))))
    )
      return true;
    if (
      ts.isCallExpression(parent) &&
      ts.isPropertyAccessExpression(parent.expression) &&
      ts.isIdentifier(parent.expression.expression) &&
      parent.expression.expression.text === "Promise" &&
      ["race", "any", "allSettled"].includes(parent.expression.name.text)
    )
      return true;
  }
  return false;
}

/** The statement `node` belongs to, for the comment above it. */
export function statementOf(node: ts.Node): ts.Node {
  let at = node;
  while (at.parent && !ts.isBlock(at.parent) && !ts.isSourceFile(at.parent))
    at = at.parent;
  return at;
}

/** Every Playwright wait in `text` with a timeout shorter than the test's. */
export function shortClocks(file: string, text: string): Clock[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  // The file's own named numbers (`const AT_ONCE_MS = 1_000`), so a clock behind a name counts too.
  const named = new Map<string, number>();
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclarationList(node) && node.flags & ts.NodeFlags.Const)
      for (const declaration of node.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer &&
          ts.isNumericLiteral(declaration.initializer)
        )
          named.set(
            declaration.name.text,
            Number(declaration.initializer.text),
          );
    ts.forEachChild(node, collect);
  };
  collect(source);
  const number = (node: ts.Expression): number | undefined =>
    ts.isNumericLiteral(node)
      ? Number(node.text)
      : ts.isIdentifier(node)
        ? named.get(node.text)
        : undefined;
  const clocks: Clock[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      WAITS.has(node.expression.name.text)
    )
      for (const options of node.arguments) {
        if (!ts.isObjectLiteralExpression(options)) continue;
        for (const property of options.properties) {
          if (
            !ts.isPropertyAssignment(property) ||
            property.name.getText(source) !== "timeout"
          )
            continue;
          const ms = number(property.initializer);
          if (ms === undefined || ms >= TEST_BUDGET_MS || ms === 0) continue;
          const statement = statementOf(node);
          const said = text.slice(statement.getFullStart(), property.getEnd());
          clocks.push({
            line:
              source.getLineAndCharacterOfPosition(property.getStart()).line +
              1,
            method: node.expression.name.text,
            ms,
            explained: /\/\/ clock: \S/.test(said),
            probing: probing(node),
            property,
            options,
            call: node,
          });
        }
      }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return clocks;
}

/**
 * A WAIT WITH NO DEADLINE AT ALL. On 14 Dec 2026 a browser test's wait for a replay to end never
 * held, and with nothing to end it but the test's own 300 s limit it took all of it, and its retry
 * took 300 s more (main run 49401299049). The shared waits (`waitUntil`, `expectSettled`) give up
 * well inside a long test's limit, saying what they never saw, and Playwright's own waits keep their
 * 30 s default; so does every other wait in a browser test. Flagged:
 *   - a Playwright wait given `timeout: 0`, or a page or context given `setDefaultTimeout(0)`;
 *   - a hand-made poll: a loop (`while`, `do`, `for`) that sleeps between its checks (`Bun.sleep`,
 *     `setTimeout`, `setImmediate`, a `sleep(…)` of the file's own) with no deadline it compares
 *     the clock to. Use `waitUntil`, which has one.
 * One that must run on (a fake clock moved by hand, a count of tries the loop is bounded by) says so
 * on an `// unbounded: <why>` comment above it.
 */
export type Unbounded = { line: number; what: string; explained: boolean };

const SLEEPS = /\b(?:Bun\.sleep|setTimeout|setImmediate|sleep)\s*\(/;
const CLOCK_READ = /\b(?:Date\.now|performance\.now|realNow)\s*\(/;

export function unboundedWaits(file: string, text: string): Unbounded[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Unbounded[] = [];
  const flag = (node: ts.Node, what: string) => {
    const statement = statementOf(node);
    const said = text.slice(statement.getFullStart(), node.getStart());
    found.push({
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      what,
      explained: /\/\/ unbounded: \S/.test(said),
    });
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const method = node.expression.name.text;
      if (
        (method === "setDefaultTimeout" ||
          method === "setDefaultNavigationTimeout") &&
        // Playwright's (a page's or a context's), not bun:test's bare `setDefaultTimeout(…)`.
        node.arguments[0] &&
        ts.isNumericLiteral(node.arguments[0]) &&
        Number(node.arguments[0].text) === 0
      )
        flag(node, `${method}(0)`);
      if (WAITS.has(method))
        for (const options of node.arguments) {
          if (!ts.isObjectLiteralExpression(options)) continue;
          for (const property of options.properties)
            if (
              ts.isPropertyAssignment(property) &&
              property.name.getText(source) === "timeout" &&
              ts.isNumericLiteral(property.initializer) &&
              Number(property.initializer.text) === 0
            )
              flag(node, `${method} timeout 0`);
        }
    }
    if (
      (ts.isWhileStatement(node) ||
        ts.isDoStatement(node) ||
        ts.isForStatement(node)) &&
      // A loop over a count (`for (let i = 0; i < 100; i++)`) ends by itself.
      !(ts.isForStatement(node) && node.incrementor)
    ) {
      const head = ts.isForStatement(node)
        ? `${node.condition?.getText(source) ?? ""}`
        : node.expression.getText(source);
      // A poll: the loop only sleeps, and its condition is what it waits for. A loop that does
      // work between its sleeps (a stand-in writing a reply piece by piece) is not a wait.
      const only = ts.isBlock(node.statement)
        ? node.statement.statements.length === 1
          ? node.statement.statements[0]
          : undefined
        : node.statement;
      if (
        only &&
        ts.isExpressionStatement(only) &&
        ts.isAwaitExpression(only.expression) &&
        SLEEPS.test(only.expression.getText(source)) &&
        !CLOCK_READ.test(head)
      )
        flag(node, "a poll with no deadline");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
