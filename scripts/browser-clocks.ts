/**
 * Playwright waits in a browser test that carry a clock of their own, shorter than the test's.
 *
 * A wait for something to happen (a locator to show, a URL, an event, a click's target to be ready)
 * given `{ timeout: 5_000 }` fails when CI is busy and the thing takes six seconds, though the test
 * still had most of its own time left. On 12 December artifact-page-fullscreen-browser failed both
 * its attempts that way: Chromium had not settled the page's `requestFullscreen` within its 5 s
 * `waitFor` (job 150441431780). Playwright gives actions and navigations no timeout of their own, so
 * the test's timeout bounds them (https://playwright.dev/docs/test-timeouts), and its guidance is to
 * wait on the event, not on a clock. Our tests run under bun, with playwright-core's 30-second default
 * for a wait and the test's own limit (15 s in CI, `TEST_TIMEOUT_MS`, or the test's own) around it.
 *
 * A short clock stays only where it is the point: a test that a press answers within a second, or a
 * look for something that may never come (`.catch`, a `try`, a race). Such a wait says why on a
 * `// clock:` comment above it. scripts/browser-clocks.test.ts fails on any other.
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

function number(node: ts.Expression): number | undefined {
  return ts.isNumericLiteral(node) ? Number(node.text) : undefined;
}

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
