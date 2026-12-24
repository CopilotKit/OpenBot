/**
 * Assertions in a browser test that read the page once, while it may still be changing.
 *
 * `expect(await page.getByText("x").count()).toBe(0)` reads the page at one moment and judges that
 * moment. Right after a press, a dialog closing or a stylesheet landing, the page is still on its
 * way: a closing dialog stays in the page through its exit, a passage is measured and cut a frame
 * after its styles arrive. Under a full CI run the read sometimes comes first, and the test fails
 * on a screen that was about to be right: sign-in-take-over-layout read "The Bot's own page" in a
 * sign-in dialog still leaving (issues #3620, #3641, #3652, #3678), one-press-connect-layout read a
 * key form still closing (#3511), settings-tool-cards-docs read a passage before it was cut (#3480).
 *
 * Playwright's answer is the web-first assertion: `await expect(locator).toHaveCount(0)` reads
 * again until it holds, and its docs say to prefer it, since a read that does not retry "can make a
 * test flaky" (https://playwright.dev/docs/test-assertions). Our browser tests run under bun:test
 * with playwright-core, which has no `expect`, so tests/support/settled-read.ts gives the same:
 * `await expectSettled(() => locator.count()).toBe(0)` reads again until the matcher holds, bounded
 * by the test's own time.
 *
 * A read once stays only where one moment is the point, and says so on an `// at once:` comment
 * above it. scripts/browser-settle.test.ts fails on any other.
 */
import ts from "typescript";

/**
 * Playwright's reads that answer at once, without waiting for the answer to hold: a locator's
 * count, state and words (https://playwright.dev/docs/api/class-locator: `isVisible` "does not
 * wait", `count` returns "the number of elements" now).
 */
export const READS_ONCE = new Set([
  "count",
  "isVisible",
  "isHidden",
  "isEnabled",
  "isDisabled",
  "isChecked",
  "isEditable",
  "textContent",
  "innerText",
  "innerHTML",
  "inputValue",
  "getAttribute",
  "allTextContents",
  "allInnerTexts",
]);

export type ReadOnce = {
  line: number;
  /** The read, as `count`. */
  method: string;
  /** Says why one moment is the point, on an `// at once:` comment. */
  explained: boolean;
  /** The `expect(...)` call. */
  expectCall: ts.CallExpression;
  /** What `expect` was given. */
  argument: ts.Expression;
};

/** The `await x.read()` calls in `node`, outside any function of its own. */
function readsIn(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (at: ts.Node) => {
    if (ts.isFunctionLike(at)) return;
    if (
      ts.isAwaitExpression(at) &&
      ts.isCallExpression(at.expression) &&
      ts.isPropertyAccessExpression(at.expression.expression) &&
      READS_ONCE.has(at.expression.expression.name.text)
    )
      found.push(at.expression.expression.name.text);
    ts.forEachChild(at, visit);
  };
  visit(node);
  return found;
}

/** The statement `node` belongs to, for the comment above it. */
function statementOf(node: ts.Node): ts.Node {
  let at = node;
  while (at.parent && !ts.isBlock(at.parent) && !ts.isSourceFile(at.parent))
    at = at.parent;
  return at;
}

/** Every `expect(...)` in `text` whose value is a read of the page taken once. */
export function readsOnce(file: string, text: string): ReadOnce[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: ReadOnce[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "expect" &&
      node.arguments[0]
    ) {
      const argument = node.arguments[0];
      const reads = readsIn(argument);
      if (reads.length > 0) {
        const statement = statementOf(node);
        found.push({
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          method: reads[0] ?? "",
          explained: /\/\/ at once: \S/.test(
            text.slice(statement.getFullStart(), node.getEnd()),
          ),
          expectCall: node,
          argument,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
